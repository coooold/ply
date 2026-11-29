import { userInfo } from 'node:os';
import type { AppDb } from '@core/services/app-db/node/db';
import type { NodeRegistry } from '../../api/plugins/registry';
import type { WorkbenchAction } from '../../api/workbench-contract';
import type { WorkflowState } from '../../api/workflow-state';
import { createWorkbenchRepository, type WorkbenchRequirement } from '../workbench-repository';
import {
  createWorkflowEngine,
  previewWorkflowRollbackSnapshot,
  WorkflowError,
  type EngineHost,
} from './engine';

export interface WorkflowActionOptions {
  afterAcceptance?(requirementId: string): Promise<void>;
  ownerId?(): string;
  isPluginEnabled?(id: string): boolean;
}

function workflowRecord(record: WorkbenchRequirement<WorkflowState>) {
  if (record.kind !== 'workflow') {
    throw new WorkflowError('LEGACY_REQUIREMENT', '旧需求请继续使用原有工作流操作');
  }
  return record;
}

export function createWorkflowActions(
  db: AppDb,
  registry: NodeRegistry,
  host: EngineHost,
  options: WorkflowActionOptions = {}
) {
  const repository = createWorkbenchRepository<WorkflowState>(db);
  const engine = createWorkflowEngine({
    registry,
    host,
    isPluginEnabled: options.isPluginEnabled,
    persistence: {
      async load(id) {
        const record = repository.get(id);
        return record?.kind === 'workflow'
          ? { revision: record.revision, state: record.state }
          : null;
      },
      async save(id, revision, state) {
        return repository.updateState(id, revision, state);
      },
    },
  });
  const recoveries = new Map<
    string,
    { again: boolean; retryPaused: boolean; promise: Promise<void> }
  >();
  function recover(id: string, request: { retryPaused?: boolean } = {}) {
    const running = recoveries.get(id);
    if (running) {
      running.again = true;
      running.retryPaused ||= request.retryPaused === true;
      return running.promise;
    }
    const slot = {
      again: true,
      retryPaused: request.retryPaused === true,
      promise: Promise.resolve(),
    };
    const task = async () => {
      try {
        while (slot.again) {
          slot.again = false;
          const retryPaused = slot.retryPaused;
          slot.retryPaused = false;
          await engine.recover(id, retryPaused);
          await options.afterAcceptance?.(id);
          await engine.dispatchReady(id);
        }
      } finally {
        recoveries.delete(id);
      }
    };
    recoveries.set(id, slot);
    slot.promise = task();
    return slot.promise;
  }
  return {
    recover,
    dispose: engine.dispose,
    preview(
      record: WorkbenchRequirement<WorkflowState>,
      nodeId: string,
      toDeliveryId: string | null
    ) {
      const { revision, state } = workflowRecord(record);
      return previewWorkflowRollbackSnapshot({ revision, state }, nodeId, toDeliveryId);
    },
    async run(record: WorkbenchRequirement<WorkflowState>, action: WorkbenchAction) {
      const { id, state } = workflowRecord(record);
      switch (action.kind) {
        case 'start':
          engine.assertNodePluginEnabled(state, action.nodeId);
          await options.afterAcceptance?.(id);
          await engine.start(id, action.nodeId);
          await recover(id);
          break;
        case 'cancel':
          await engine.cancel(id, action.nodeId, action.attemptId);
          break;
        case 'interrupt-requirement-analysis':
        case 'finish-requirement-analysis':
          await engine.stopRequirementAnalysis(
            id,
            action.nodeId,
            action.attemptId,
            action.requestId,
            action.kind === 'interrupt-requirement-analysis' ? 'interrupt' : 'finish'
          );
          break;
        case 'recover':
          await recover(id, { retryPaused: true });
          break;
        case 'resume':
          await engine.resumeForm(
            id,
            action.nodeId,
            action.attemptId,
            action.requestId,
            action.eventId,
            action.value
          );
          await recover(id);
          break;
        case 'decide':
          await engine.decide(
            id,
            options.ownerId?.() ?? userInfo().username,
            action.items,
            action.decision,
            action.note
          );
          if (action.decision === 'accept') await recover(id);
          break;
        case 'revise':
          await engine.revise(id, action.nodeId, action.reason);
          break;
        case 'reuse':
          await engine.reuse(id, action.nodeId, action.reason);
          await recover(id);
          break;
        case 'rollback':
          await engine.rollback(id, action.nodeId, action.toDeliveryId, action.revision);
          break;
      }
      const updated = repository.get(id);
      if (!updated) throw new WorkflowError('REQUIREMENT_NOT_FOUND', '找不到需求工作流');
      return updated;
    },
  };
}
