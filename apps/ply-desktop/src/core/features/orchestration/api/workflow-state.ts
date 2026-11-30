import { REQUIREMENT_QUALITY_VERSION } from '../plugins/builtin/requirements/manifest';
import type { LockedTemplate, TemplateNode } from './plugins/graph';
import type {
  AttemptContext,
  Bindings,
  Json,
  Ref,
  RequestSpec,
  ResumeEvent,
  SchemaRef,
} from './plugins/protocol';

export type WorkflowAttemptStatus =
  | 'running'
  | 'waiting'
  | 'paused'
  | 'delivered'
  | 'failed'
  | 'cancelling'
  | 'cancelled';

export interface WorkflowFailure {
  code: string;
  message: string;
  evidence: Ref[];
}

export interface WorkflowAttempt {
  id: string;
  nodeId: string;
  status: WorkflowAttemptStatus;
  inputs: Bindings;
  /** Older in-flight work keeps its original publication identity until the next user action. */
  publicationIdentity?: 'operation-key';
  /** Frozen at start, never recomputed from the latest delivery on recovery. */
  revision?: AttemptContext['revision'];
  startedAt: string;
  finishedAt?: string;
  waiting?: { reason: string; checkpoint: Ref; request: RequestSpec };
  /** Staged before invoking resume, consumed atomically with its next outcome. */
  pendingEvent?: ResumeEvent;
  consumedEvents: ResumeEvent[];
  /** Persist the stop before touching the authoring host, so recovery cannot apply a late draft. */
  requirementAnalysisStop?: { requestId: string; intent: 'interrupt' | 'finish' };
  retireOnCancel?: boolean;
  restoreAttemptId?: string;
  failure?: WorkflowFailure;
  deliveryId?: string;
}

export interface StoredArtifact {
  ref: Ref;
  attemptId?: string;
  /** UUID-backed publications are replayed by this exact key within the attempt. */
  operationKey?: string;
  value: Json;
}

export interface WorkflowDelivery {
  id: string;
  attemptId: string;
  nodeId: string;
  inputs: Bindings;
  outputs: Bindings;
  report: Ref;
  candidate?: Ref;
  check: 'pass' | 'needs-work';
  createdAt: string;
}

export interface OwnerDecision {
  deliveryId: string;
  nodeId: string;
  ownerId: string;
  kind: 'accepted' | 'returned';
  candidate?: Ref;
  note: string;
  createdAt: string;
}

export interface InputReview {
  nodeId: string;
  changed: Ref[];
  reason: string;
  createdAt: string;
}

export interface WorkflowRevision {
  nodeId: string;
  kind: 'revise' | 'rollback';
  reason: string;
  createdAt: string;
  fromDeliveryId?: string;
  toDeliveryId?: string;
  affected: string[];
  attemptIds?: string[];
}

export interface WorkflowOperation {
  attemptId: string;
  key: string;
  service: string;
  /** Legacy protocol-v1 operations did not persist a capability major and used 1. */
  serviceMajor?: number;
  /** Missing on pre-upgrade and non-quality jobs. */
  jobIdentity?: 'quality-ordinal';
  request: Json;
  result?: { id: string };
}

export interface WorkflowState {
  /** Original intake key; identical acknowledgement retries never allocate a second workflow. */
  intakeDigest?: string;
  /** A matching creation replay may start the initial analysis if no attempt was persisted. */
  initialAnalysisRequested?: true;
  protocol: 1;
  template: LockedTemplate;
  baseTemplate: LockedTemplate;
  repositoryIds: string[];
  dispatchEnabled?: boolean;
  /** Rollback and revision never restart affected nodes on their own. */
  manualHolds?: Record<string, string[]>;
  /** Current execution and adopted delivery are separate: revision does not overwrite history. */
  active: Record<string, string>;
  selected: Record<string, string>;
  attempts: WorkflowAttempt[];
  artifacts: StoredArtifact[];
  deliveries: WorkflowDelivery[];
  decisions: OwnerDecision[];
  reviews: InputReview[];
  revisions: WorkflowRevision[];
  operations: WorkflowOperation[];
}

export interface WorkflowRollbackPreview {
  revision: number;
  nodeId: string;
  attemptId?: string;
  targetDeliveryId?: string;
  affected: {
    nodeId: string;
    attemptId?: string;
    status: WorkflowAttemptStatus | 'idle';
    reasonRefs: Ref[];
  }[];
  attemptIds: string[];
}

export function refKey(ref: Ref): string {
  return JSON.stringify([ref.kind, ref.schemaVersion, ref.id, ref.revision]);
}

export function activeWorkflowAttempt(state: WorkflowState, nodeId: string) {
  return state.attempts.find((attempt) => attempt.id === state.active[nodeId]);
}

export function selectedWorkflowDelivery(state: WorkflowState, nodeId: string) {
  return state.deliveries.find((delivery) => delivery.id === state.selected[nodeId]);
}

function passed(state: WorkflowState, nodeId: string, gate: 'checked' | 'accepted') {
  const delivery = selectedWorkflowDelivery(state, nodeId);
  const decision = state.decisions.find((item) => item.deliveryId === delivery?.id);
  return (
    delivery?.check === 'pass' &&
    !state.reviews.some((item) => item.nodeId === nodeId) &&
    decision?.kind !== 'returned' &&
    (gate === 'checked' || decision?.kind === 'accepted')
  );
}

/** Resolves exactly the adopted revisions; control-only dependencies are not inputs. */
export function resolveWorkflowInputs(state: WorkflowState, node: TemplateNode): Bindings | null {
  if (state.reviews.some((item) => item.nodeId === node.id)) return null;
  if (node.deps.some((dep) => !passed(state, dep.nodeId, dep.gate))) return null;
  const inputs: Bindings = Object.create(null) as Bindings;
  for (const [port, sources] of Object.entries(node.inputs)) {
    const refs: Ref[] = [];
    for (const source of sources) {
      if (source.kind === 'artifact') {
        if (!state.artifacts.some((item) => refKey(item.ref) === refKey(source.ref))) return null;
        refs.push(source.ref);
      } else if (source.kind === 'output') {
        if (!passed(state, source.nodeId, 'checked')) return null;
        const output = selectedWorkflowDelivery(state, source.nodeId)?.outputs[source.port];
        if (!output) return null;
        refs.push(...output);
      } else {
        return null;
      }
    }
    inputs[port] = refs;
  }
  return inputs;
}

/** An old archive remains in history, but only the current, valid delivery closes the requirement. */
export function currentWorkflowArchive(state: WorkflowState) {
  const node = state.template.nodes.find((item) => item.type === 'ply.archive');
  if (!node || !passed(state, node.id, 'checked') || !resolveWorkflowInputs(state, node))
    return null;
  const delivery = selectedWorkflowDelivery(state, node.id);
  const attempt = activeWorkflowAttempt(state, node.id);
  if (!delivery || attempt?.status !== 'delivered' || delivery.id !== attempt.deliveryId)
    return null;
  const archiveRef = Object.values(delivery.outputs)
    .flat()
    .find((ref) => ref.kind === 'delivery.archive');
  return archiveRef ? { delivery, archiveRef } : null;
}

export function workflowAvailability(
  state: WorkflowState,
  nodeId: string,
  ownerDecision?: boolean,
  pluginEnabled = true
) {
  const node = state.template.nodes.find((item) => item.id === nodeId);
  const attempt = activeWorkflowAttempt(state, nodeId);
  const delivery = selectedWorkflowDelivery(state, nodeId);
  const review = state.reviews.find((item) => item.nodeId === nodeId);
  const decision = state.decisions.find((item) => item.deliveryId === delivery?.id);
  const qualityGated =
    node?.type === 'ply.requirements' && node.version === REQUIREMENT_QUALITY_VERSION;
  const canDecide = !qualityGated && !!delivery && !decision && !review;
  const owner =
    ownerDecision ??
    (!!node &&
      [
        'ply.development-plan',
        'ply.repo-task',
        'ply.milestone-gate',
        'ply.manual-acceptance',
      ].includes(node.type));
  const active =
    !!attempt && ['running', 'waiting', 'paused', 'cancelling'].includes(attempt.status);
  return {
    pluginEnabled,
    start: pluginEnabled && !!node && !attempt && resolveWorkflowInputs(state, node) !== null,
    cancel: !!attempt && ['running', 'waiting', 'paused'].includes(attempt.status),
    resume:
      pluginEnabled && attempt?.status === 'waiting' && attempt.waiting?.request.kind === 'form',
    decide: canDecide,
    accept: canDecide && owner && delivery?.check === 'pass',
    return: canDecide,
    reuse:
      !!review &&
      !qualityGated &&
      !active &&
      delivery?.check === 'pass' &&
      decision?.kind !== 'returned' &&
      !!node &&
      ['ply.repo-task', 'ply.requirements', 'ply.technical-design', 'ply.test-design'].includes(
        node.type
      ),
    revise: !!attempt || !!delivery || !!review,
    rollback: !!attempt || !!delivery,
  };
}

export function isArtifactSchema(ref: SchemaRef, schema: SchemaRef) {
  return ref.kind === schema.kind && ref.schemaVersion === schema.schemaVersion;
}

export type WorkflowActions = Record<string, ReturnType<typeof workflowAvailability>>;

export function workflowActionsFor(
  state: WorkflowState,
  isOwnerPlugin?: (node: TemplateNode) => boolean,
  isPluginEnabled?: (id: string) => boolean
): WorkflowActions {
  return Object.fromEntries(
    state.template.nodes.map((node) => [
      node.id,
      workflowAvailability(state, node.id, isOwnerPlugin?.(node), isPluginEnabled?.(node.type)),
    ])
  );
}
