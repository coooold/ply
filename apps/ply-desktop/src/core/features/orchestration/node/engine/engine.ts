import { createHash, randomUUID } from 'node:crypto';
import { deepFreeze } from '@core/primitives/json/api';
import { ARTIFACT_PUBLISH, ARTIFACT_READ, AUTHORING_DRAFT } from '../../api/plugins/capabilities';
import { buildPlanGraph, type LockedTemplate } from '../../api/plugins/graph';
import {
  refSchema,
  schemaRefSchema,
  type AttemptContext,
  type Bindings,
  type CapabilityRef,
  type GrantedHost,
  type Json,
  type Outcome,
  type Ref,
  type ResumeEvent,
  type SchemaRef,
} from '../../api/plugins/protocol';
import { validateBindings, type NodeRegistry } from '../../api/plugins/registry';
import {
  requirementQualityRules,
  validateRequirementQualityReview,
} from '../../api/plugins/requirement-quality';
import {
  requirementAnalysisConfigSchema,
  REQUIREMENT_ANALYSIS_FINISHED,
  REQUIREMENT_ANALYSIS_FORM_KIND,
  REQUIREMENT_ANALYSIS_INTERRUPTED,
  REQUIREMENT_QUALITY_PROOF_KIND,
  requirementQualityProofSchema,
} from '../../api/plugins/schemas';
import {
  activeWorkflowAttempt,
  isArtifactSchema,
  refKey,
  resolveWorkflowInputs,
  selectedWorkflowDelivery,
  workflowAvailability,
  type WorkflowAttempt,
  type StoredArtifact,
  type WorkflowDelivery,
  type WorkflowOperation,
  type WorkflowRollbackPreview,
  type WorkflowState,
} from '../../api/workflow-state';
import {
  isModernRequirementAnalysisVersion,
  REQUIREMENT_QUALITY_VERSION,
  requirementAnalysisManifest,
} from '../../plugins/builtin/requirements/manifest';

export interface WorkflowSnapshot {
  revision: number;
  state: WorkflowState;
}

export interface EnginePersistence {
  load(requirementId: string): Promise<WorkflowSnapshot | null>;
  save(requirementId: string, expectedRevision: number, state: WorkflowState): Promise<boolean>;
}

export interface HostRequest {
  context: AttemptContext;
  key: string;
  service: string;
  /** Engine calls always populate this. Direct legacy v1 adapter callers may omit it. */
  serviceMajor?: number;
  jobIdentity?: WorkflowOperation['jobIdentity'];
  request: Json;
  /** Authenticated read of the exact operation already saved by the engine. */
  readOperation?(): Promise<
    Pick<WorkflowOperation, 'service' | 'serviceMajor' | 'jobIdentity' | 'request'> | undefined
  >;
  read(ref: Ref): Promise<Json>;
}

export interface EngineHost {
  services: ReadonlyMap<string, number>;
  start(request: HostRequest): Promise<{ id: string }>;
  recover(request: HostRequest): Promise<{ id: string } | null>;
  readJob(
    context: AttemptContext,
    id: string,
    capability: CapabilityRef
  ): Promise<ResumeEvent | null | undefined>;
  cancel(
    context: AttemptContext,
    ids: string[],
    pending?: Pick<HostRequest, 'key' | 'service' | 'serviceMajor' | 'jobIdentity' | 'request'>[]
  ): Promise<void>;
  release?(context: AttemptContext): void | Promise<void>;
}

export interface WorkflowEngineDependencies {
  persistence: EnginePersistence;
  registry: NodeRegistry;
  host: EngineHost;
  isPluginEnabled?: (id: string) => boolean;
  ownerId?: () => string;
  id?: () => string;
  now?: () => string;
}

export class WorkflowError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

function fail(code: string, message: string): never {
  throw new WorkflowError(code, message);
}

function stableJson(value: Json): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + stableJson(value[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

function sameRefs(a: Ref | undefined, b: Ref | undefined) {
  return !!a && !!b ? refKey(a) === refKey(b) : a === b;
}

function sameBindings(a: Bindings, b: Bindings) {
  const entries = (bindings: Bindings) =>
    JSON.stringify(
      Object.entries(bindings)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([port, refs]) => [port, refs.map(refKey)])
    );
  return entries(a) === entries(b);
}

const REPORT: SchemaRef = { kind: 'delivery.report', schemaVersion: 1 };
const CHECKPOINT: SchemaRef = { kind: 'workbench.checkpoint', schemaVersion: 1 };
const artifactIdFor = (...parts: string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

function isQualityRequirement(node: { type: string; version: string }) {
  return (
    node.type === requirementAnalysisManifest.type && node.version === REQUIREMENT_QUALITY_VERSION
  );
}

export function createWorkflowState(
  template: LockedTemplate,
  repositoryIds: string[],
  artifacts: StoredArtifact[] = []
): WorkflowState {
  return {
    protocol: 1,
    template: structuredClone(template),
    baseTemplate: structuredClone(template),
    repositoryIds: [...repositoryIds],
    active: {},
    selected: {},
    attempts: [],
    artifacts: structuredClone(artifacts),
    deliveries: [],
    decisions: [],
    reviews: [],
    revisions: [],
    operations: [],
  };
}

function lookupArtifact(state: WorkflowState, ref: Ref) {
  return state.artifacts.find((item) => sameRefs(item.ref, ref));
}

function lookupNode(state: WorkflowState, nodeId: string) {
  return (
    state.template.nodes.find((item) => item.id === nodeId) ??
    fail('NODE_NOT_FOUND', '找不到工作流节点')
  );
}

function checkRevision(
  state: WorkflowState,
  attemptId: string,
  statuses: WorkflowAttempt['status'][]
) {
  const attempt = state.attempts.find((item) => item.id === attemptId);
  if (
    !attempt ||
    state.active[attempt.nodeId] !== attemptId ||
    !statuses.includes(attempt.status)
  ) {
    fail('STALE_ATTEMPT', '本轮执行已不再接受此操作');
  }
  return attempt;
}

function scopedArtifact(state: WorkflowState, attempt: WorkflowAttempt, ref: Ref) {
  const record = lookupArtifact(state, ref);
  if (
    !record ||
    (record.attemptId !== attempt.id &&
      !Object.values(attempt.inputs)
        .flat()
        .some((input) => sameRefs(input, ref)))
  ) {
    fail('SCOPE_DENIED', '本轮无权读取该制品版本');
  }
  return record;
}

// A prior delivery may be read as evidence for an explicit revision, but cannot
// be returned as a fresh publication or claimed as a checkpoint of this attempt.
function readableArtifact(state: WorkflowState, attempt: WorkflowAttempt, ref: Ref) {
  if (attempt.revision && sameRefs(attempt.revision.previous, ref)) {
    return lookupArtifact(state, ref) ?? fail('SCOPE_DENIED', '找不到已锁定的修订基线');
  }
  return scopedArtifact(state, attempt, ref);
}

function record(value: Json): Record<string, Json> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID_OUTCOME', '交付报告不是有效的数据结构');
  }
  return value;
}

function impact(state: WorkflowState, roots: Ref[], excluded: string) {
  const depths = new Map<string, WorkflowRollbackPreview['affected'][number]>();
  const reachable = new Set(roots.map(refKey));
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of state.template.nodes) {
      if (node.id === excluded || depths.has(node.id)) continue;
      const attempt = activeWorkflowAttempt(state, node.id);
      const delivery = selectedWorkflowDelivery(state, node.id);
      // Running and previously delivered attempts can coexist during revision.
      const inputs = [
        ...Object.values(attempt?.inputs ?? {}).flat(),
        ...Object.values(delivery?.inputs ?? {}).flat(),
      ];
      const hits = inputs.filter((ref) => reachable.has(refKey(ref)));
      if (!hits.length) continue;
      depths.set(node.id, {
        nodeId: node.id,
        attemptId: attempt?.id,
        status: attempt?.status ?? 'idle',
        reasonRefs: [...new Map(hits.map((ref) => [refKey(ref), ref])).values()],
      });
      Object.values(delivery?.outputs ?? {})
        .flat()
        .forEach((ref) => reachable.add(refKey(ref)));
      changed = true;
    }
  }
  // Follow actual consumption edges, not discovery or template order. A node
  // can consume both a root and its sibling, so reversing discovery is unsafe.
  const visited = new Set<string>();
  const sorted: WorkflowRollbackPreview['affected'] = [];
  function visit(nodeId: string) {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const outgoing = new Set(
      Object.values(selectedWorkflowDelivery(state, nodeId)?.outputs ?? {})
        .flat()
        .map(refKey)
    );
    for (const consumer of depths.values()) {
      const attempt = activeWorkflowAttempt(state, consumer.nodeId);
      const delivery = selectedWorkflowDelivery(state, consumer.nodeId);
      const inputs = [
        ...Object.values(attempt?.inputs ?? {}).flat(),
        ...Object.values(delivery?.inputs ?? {}).flat(),
      ];
      if (inputs.some((input) => outgoing.has(refKey(input)))) visit(consumer.nodeId);
    }
    const row = depths.get(nodeId);
    if (row) sorted.push(row);
  }
  depths.forEach((_, nodeId) => visit(nodeId));
  return sorted;
}

export function previewWorkflowRollbackSnapshot(
  { revision, state }: WorkflowSnapshot,
  nodeId: string,
  toDeliveryId: string | null
): WorkflowRollbackPreview {
  lookupNode(state, nodeId);
  const attempt = activeWorkflowAttempt(state, nodeId);
  const current = selectedWorkflowDelivery(state, nodeId);
  const target = toDeliveryId
    ? state.deliveries.find((item) => item.id === toDeliveryId && item.nodeId === nodeId)
    : undefined;
  if (toDeliveryId && !target) fail('SCOPE_DENIED', '目标交付不属于此节点');
  if (
    target &&
    state.decisions.some((item) => item.deliveryId === target.id && item.kind === 'returned')
  ) {
    fail('INVALID_DECISION', '不能恢复已退回的交付');
  }
  const retained = new Set(
    Object.values(target?.outputs ?? {})
      .flat()
      .map(refKey)
  );
  const roots = Object.values(current?.outputs ?? {})
    .flat()
    .filter((ref) => !retained.has(refKey(ref)));
  const affected = impact(state, roots, nodeId);
  const attemptIds = affected.flatMap((row) => (row.attemptId ? [row.attemptId] : []));
  if (attempt && attempt.id !== target?.attemptId) attemptIds.push(attempt.id);
  return {
    revision,
    nodeId,
    attemptId: attempt?.id,
    targetDeliveryId: target?.id,
    affected,
    attemptIds,
  };
}

export function createWorkflowEngine({
  persistence,
  registry,
  host,
  isPluginEnabled = () => true,
  ownerId,
  id = randomUUID,
  now = () => new Date().toISOString(),
}: WorkflowEngineDependencies) {
  const inFlight = new Map<string, { abort: AbortController; done: Promise<void> }>();
  const cancellations = new Map<string, Promise<void>>();
  const services = new Map(host.services);
  services.set(ARTIFACT_READ.id, ARTIFACT_READ.major);
  services.set(ARTIFACT_PUBLISH.id, ARTIFACT_PUBLISH.major);

  function assertNodePluginEnabled(state: WorkflowState, nodeId: string) {
    const node = lookupNode(state, nodeId);
    if (isPluginEnabled(node.type)) return;
    const { title } = registry.require(node.type, node.version).manifest;
    fail('PLUGIN_DISABLED', `流程节点插件「${title}」已禁用，请在设置中启用后继续`);
  }

  async function getState(requirementId: string) {
    return (
      (await persistence.load(requirementId)) ?? fail('REQUIREMENT_NOT_FOUND', '找不到需求工作流')
    );
  }

  async function mutate<T>(
    requirementId: string,
    edit: (state: WorkflowState) => T,
    expected?: number
  ): Promise<T> {
    for (let retry = 0; retry < 24; retry++) {
      const snapshot = await getState(requirementId);
      if (expected !== undefined && snapshot.revision !== expected) {
        fail('REVISION_CONFLICT', '工作流已变化，请刷新后重试');
      }
      const state = structuredClone(snapshot.state);
      const result = edit(state);
      const encoded = JSON.stringify(state);
      if (encoded === JSON.stringify(snapshot.state)) return result;
      // The repository owns the versioned JSON envelope, never process-only values.
      const serializable: WorkflowState = JSON.parse(encoded);
      if (await persistence.save(requirementId, snapshot.revision, serializable)) return result;
    }
    return fail('REVISION_CONFLICT', '工作流正在更新，请稍后重试');
  }

  function context(
    requirementId: string,
    state: WorkflowState,
    attempt: WorkflowAttempt,
    signal: AbortSignal
  ): AttemptContext {
    const node = lookupNode(state, attempt.nodeId);
    const repositoryIds = node.scope.repositoryId
      ? [node.scope.repositoryId]
      : (node.scope.repositoryIds ?? state.repositoryIds);
    if (repositoryIds.some((key) => !state.repositoryIds.includes(key))) {
      fail('SCOPE_DENIED', '节点涉及未绑定的仓库');
    }
    return {
      requirementId,
      nodeId: node.id,
      attemptId: attempt.id,
      milestoneId: node.scope.milestoneId,
      repositoryId: node.scope.repositoryId,
      repositoryIds: [...repositoryIds],
      config: structuredClone(node.config),
      inputs: structuredClone(attempt.inputs),
      ...(attempt.revision && { revision: structuredClone(attempt.revision) }),
      signal,
    };
  }

  function granted(
    ctx: AttemptContext,
    manifest: ReturnType<NodeRegistry['require']>['manifest']
  ): { sdk: GrantedHost; close(): void } {
    let open = true;
    const allows = ({ id, major }: CapabilityRef) =>
      services.get(id) === major &&
      registry.hasService(id, major) &&
      manifest.capabilities.some((need) => need.id === id && need.major === major);
    const allowsJob = (ref: CapabilityRef) =>
      ref.id !== ARTIFACT_READ.id && ref.id !== ARTIFACT_PUBLISH.id && allows(ref);
    const canRead = allows(ARTIFACT_READ);
    const canPublish = allows(ARTIFACT_PUBLISH);
    const qualityNode = isQualityRequirement(manifest);
    const checked = (state: WorkflowState) => {
      if (!open) fail('CAPABILITY_REVOKED', '本次处理的能力授权已结束');
      if (ctx.signal.aborted) fail('STALE_ATTEMPT', '本轮执行已停止');
      return checkRevision(state, ctx.attemptId, ['running']);
    };
    const read = async (input: Ref) => {
      const ref = refSchema.parse(input);
      const { state } = await getState(ctx.requirementId);
      return structuredClone(readableArtifact(state, checked(state), ref).value);
    };
    const publish = async (key: string, input: SchemaRef, value: Json) => {
      const schema = schemaRefSchema.parse(input);
      if (
        typeof key !== 'string' ||
        !key ||
        (!manifest.outputs.some((port) => isArtifactSchema(port, schema)) &&
          !isArtifactSchema(REPORT, schema) &&
          !isArtifactSchema(CHECKPOINT, schema))
      ) {
        fail('SCOPE_DENIED', '本轮未获准发布该类制品');
      }
      const canonical = registry.parse(schema, value);
      return mutate(ctx.requirementId, (state) => {
        const attempt = checked(state);
        // Prevent a repo-scoped plugin from registering another repository's commit.
        if (schema.kind === 'repo.commit' || schema.kind === 'candidate.set') {
          const data = record(canonical);
          const repositories =
            schema.kind === 'repo.commit'
              ? [data.repositoryId]
              : Array.isArray(data.candidates)
                ? data.candidates.map((item) => record(item).repositoryId)
                : [];
          if (
            repositories.some(
              (repo) => typeof repo !== 'string' || !ctx.repositoryIds.includes(repo)
            )
          ) {
            fail('SCOPE_DENIED', '制品包含超出本轮范围的仓库');
          }
        }
        // The review is about the supplied document; publication identity is a
        // recorded operation, not a fingerprint. Existing refs remain unchanged.
        const keyed = qualityNode && attempt.publicationIdentity === 'operation-key';
        const legacyId = keyed ? undefined : artifactIdFor(ctx.requirementId, ctx.attemptId, key);
        const prior = state.artifacts.find((item) =>
          keyed
            ? item.attemptId === ctx.attemptId && item.operationKey === key
            : item.ref.id === legacyId
        );
        if (prior) {
          if (
            !isArtifactSchema(prior.ref, schema) ||
            stableJson(prior.value) !== stableJson(canonical)
          ) {
            fail('OPERATION_CONFLICT', '该操作键已用于另一份制品');
          }
          return prior.ref;
        }
        const ref: Ref = { ...schema, id: legacyId ?? id(), revision: '1' };
        state.artifacts.push({
          ref,
          attemptId: ctx.attemptId,
          ...(keyed && { operationKey: key }),
          value: canonical,
        });
        return ref;
      });
    };
    const startOrGet = async (
      key: string,
      { id: service, major }: CapabilityRef,
      request: Json
    ) => {
      if (typeof key !== 'string' || !key || !allowsJob({ id: service, major })) {
        fail('SCOPE_DENIED', '本轮未获准启动该作业');
      }
      const parsed = registry.parseServiceRequest(service, request, major);
      const entry = await mutate(ctx.requirementId, (state) => {
        const attempt = checked(state);
        const prior = state.operations.find(
          (item) => item.attemptId === ctx.attemptId && item.key === key
        );
        if (prior) {
          if (
            prior.service !== service ||
            (prior.serviceMajor ?? 1) !== major ||
            stableJson(prior.request) !== stableJson(parsed)
          ) {
            fail('OPERATION_CONFLICT', '该操作键已发起不同请求');
          }
          return { existing: true, result: prior.result, jobIdentity: prior.jobIdentity };
        }
        const jobIdentity =
          qualityNode &&
          attempt.publicationIdentity === 'operation-key' &&
          service === AUTHORING_DRAFT.id &&
          record(parsed).requirementQualityReview
            ? ('quality-ordinal' as const)
            : undefined;
        state.operations.push({
          attemptId: ctx.attemptId,
          key,
          service,
          serviceMajor: major,
          ...(jobIdentity && { jobIdentity }),
          request: parsed,
        });
        return { existing: false, result: undefined, jobIdentity };
      });
      if (entry.result) return { id: entry.result.id };
      const input: HostRequest = {
        context: ctx,
        key,
        service,
        serviceMajor: major,
        ...(entry.jobIdentity && {
          jobIdentity: entry.jobIdentity,
          async readOperation() {
            const { state } = await getState(ctx.requirementId);
            checked(state);
            const stored = state.operations.find(
              (item) => item.attemptId === ctx.attemptId && item.key === key
            );
            return stored && structuredClone(stored);
          },
        }),
        request: parsed,
        async read(ref: Ref) {
          if (!canRead) fail('SCOPE_DENIED', '本轮未获准读取制品');
          const { state } = await getState(ctx.requirementId);
          const attempt = checkRevision(state, ctx.attemptId, ['running', 'waiting', 'paused']);
          return structuredClone(readableArtifact(state, attempt, ref).value);
        },
      };
      const started = entry.existing ? await host.recover(input) : await host.start(input);
      if (!started)
        fail('RECONCILIATION_REQUIRED', '无法确认作业是否投递，已暂停核对，不会自动重发');
      if (typeof started.id !== 'string' || !started.id) {
        fail('INVALID_JOB', '宿主未返回有效作业 ID');
      }
      const result = { id: started.id };
      try {
        return await mutate(ctx.requirementId, (state) => {
          checked(state);
          const op = state.operations.find(
            (item) => item.attemptId === ctx.attemptId && item.key === key
          );
          if (!op) return fail('STALE_ATTEMPT', '找不到本轮作业');
          op.result = result;
          return result;
        });
      } catch (error) {
        if (
          error instanceof WorkflowError &&
          ['STALE_ATTEMPT', 'CAPABILITY_REVOKED'].includes(error.code)
        ) {
          await host.cancel(ctx, [result.id]);
        }
        throw error;
      }
    };

    const sdk = Object.freeze({
      ...((canRead || canPublish) && {
        artifact: Object.freeze({
          ...(canRead && { read }),
          ...(canPublish && { publish }),
        }),
      }),
      ...(manifest.capabilities.some(allowsJob) && {
        jobs: Object.freeze({ has: (ref: CapabilityRef) => open && allowsJob(ref), startOrGet }),
      }),
    });
    return {
      sdk,
      close() {
        open = false;
      },
    };
  }

  function markImpact(
    state: WorkflowState,
    nodeId: string,
    replaced: WorkflowDelivery | undefined,
    replacement: WorkflowDelivery | undefined,
    reason: string
  ) {
    const retained = new Set(
      Object.values(replacement?.outputs ?? {})
        .flat()
        .map(refKey)
    );
    const roots = Object.values(replaced?.outputs ?? {})
      .flat()
      .filter((ref) => !retained.has(refKey(ref)));
    const affected = impact(state, roots, nodeId);
    for (const item of affected) {
      const prior = state.reviews.find((review) => review.nodeId === item.nodeId);
      const refs = [...(prior?.changed ?? []), ...item.reasonRefs];
      state.reviews = state.reviews.filter((review) => review.nodeId !== item.nodeId);
      state.reviews.push({
        nodeId: item.nodeId,
        changed: [...new Map(refs.map((ref) => [refKey(ref), ref])).values()],
        reason,
        createdAt: now(),
      });
    }
    return affected.map((item) => item.nodeId);
  }

  function finishDelivery(
    state: WorkflowState,
    attempt: WorkflowAttempt,
    delivery: WorkflowDelivery
  ) {
    const previous = selectedWorkflowDelivery(state, attempt.nodeId);
    state.deliveries.push(delivery);
    state.selected = { ...state.selected, [attempt.nodeId]: delivery.id };
    attempt.status = 'delivered';
    attempt.deliveryId = delivery.id;
    const revision = [...state.revisions]
      .reverse()
      .find((item) => item.nodeId === attempt.nodeId && item.kind === 'revise');
    const affected = markImpact(
      state,
      attempt.nodeId,
      previous,
      delivery,
      revision?.reason ?? '采用新交付版本'
    );
    if (revision && revision.fromDeliveryId === previous?.id && !revision.toDeliveryId) {
      revision.toDeliveryId = delivery.id;
      revision.affected = affected;
    }
  }

  function persistOutcome(
    state: WorkflowState,
    ctx: AttemptContext,
    input: Outcome,
    manifest: ReturnType<NodeRegistry['require']>['manifest']
  ) {
    const attempt = checkRevision(state, ctx.attemptId, ['running']);
    const outcome = registry.validateOutcome(manifest, input);
    if (outcome.kind === 'waiting') {
      const checkpoint = scopedArtifact(state, attempt, outcome.checkpoint);
      if (checkpoint.attemptId !== attempt.id || !isArtifactSchema(checkpoint.ref, CHECKPOINT)) {
        fail('INVALID_OUTCOME', '等待检查点必须由本轮发布');
      }
      if (
        outcome.request.kind === 'job' &&
        !state.operations.some(
          (op) => op.attemptId === attempt.id && op.result?.id === outcome.request.id
        )
      ) {
        fail('SCOPE_DENIED', '作业不属于此执行批次');
      }
      attempt.status = 'waiting';
      attempt.waiting = {
        reason: outcome.reason,
        checkpoint: outcome.checkpoint,
        request: outcome.request,
      };
    } else {
      attempt.finishedAt = now();
      delete attempt.waiting;
      if (outcome.kind === 'failed') {
        outcome.evidence.forEach((ref) => scopedArtifact(state, attempt, ref));
        attempt.status = 'failed';
        attempt.failure = {
          code: outcome.code,
          message: outcome.message,
          evidence: outcome.evidence,
        };
      } else {
        Object.values(outcome.outputs)
          .flat()
          .forEach((ref) => scopedArtifact(state, attempt, ref));
        const report = scopedArtifact(state, attempt, outcome.report);
        if (report.attemptId !== attempt.id || !isArtifactSchema(report.ref, REPORT)) {
          fail('INVALID_OUTCOME', '报告必须由本轮发布');
        }
        const payload = record(report.value);
        if (manifest.type === 'ply.development-plan' && outcome.check === 'pass') {
          const planRef = Object.values(outcome.outputs)
            .flat()
            .find((ref) => ref.kind === 'development.plan');
          if (!planRef) fail('INVALID_OUTCOME', '交付缺少开发计划');
          const plan = scopedArtifact(state, attempt, planRef);
          buildPlanGraph(
            registry,
            state.baseTemplate,
            attempt.nodeId,
            plan.value,
            state.repositoryIds
          );
        }
        // The report is independently schema-checked at publish time. Enforce linkage here.
        if (
          stableJson(payload.inputs) !== stableJson(attempt.inputs) ||
          stableJson(payload.outputs) !== stableJson(outcome.outputs)
        ) {
          fail('INVALID_OUTCOME', '报告没有绑定本轮输入和输出');
        }
        const candidate = payload.candidate as Ref | undefined;
        if (candidate) scopedArtifact(state, attempt, candidate);
        if (
          outcome.check === 'pass' &&
          Array.isArray(payload.verification) &&
          payload.verification.some((item) => record(item).status !== 'pass')
        ) {
          fail('INVALID_OUTCOME', '报告包含未通过的验证，不能放行');
        }
        const delivery: WorkflowDelivery = {
          id: attempt.id,
          attemptId: attempt.id,
          nodeId: attempt.nodeId,
          inputs: attempt.inputs,
          outputs: outcome.outputs,
          report: outcome.report,
          check: outcome.check,
          candidate,
          createdAt: attempt.finishedAt,
        };
        finishDelivery(state, attempt, delivery);
        const event = attempt.pendingEvent;
        if (
          isQualityRequirement(manifest) &&
          event?.kind === 'form' &&
          event.value &&
          typeof event.value === 'object' &&
          !Array.isArray(event.value) &&
          event.value.kind === 'sign-quality'
        ) {
          // The exact passed form and the owner decision commit together. Recovery
          // of a staged signature cannot leave a published but unsigned delivery.
          const owner = ownerId?.();
          if (!owner || manifest.decision !== 'owner' || delivery.check !== 'pass')
            fail('INVALID_DECISION', '只有负责人可以签收已通过验收的需求');
          assertRequirementQualityProof(state, lookupNode(state, attempt.nodeId), delivery);
          state.decisions.push({
            deliveryId: delivery.id,
            nodeId: attempt.nodeId,
            ownerId: owner,
            kind: 'accepted',
            note: '',
            createdAt: delivery.createdAt,
          });
        }
      }
    }
    if (outcome.kind !== 'failed') delete attempt.failure;
    if (attempt.pendingEvent) {
      attempt.consumedEvents.push(attempt.pendingEvent);
      delete attempt.pendingEvent;
    }
  }

  async function executeAttempt(
    requirementId: string,
    attemptId: string,
    signal: AbortSignal
  ): Promise<void> {
    let ctx: AttemptContext | undefined;
    try {
      const { state } = await getState(requirementId);
      const attempt = checkRevision(state, attemptId, ['running']);
      const node = lookupNode(state, attempt.nodeId);
      // Do not modify a persisted attempt or consume its pending event when disabled.
      // Once handed to a handler, an invocation can finish normally.
      if (!isPluginEnabled(node.type)) return;
      ctx = context(requirementId, state, attempt, signal);
      const { manifest, handler } = registry.require(node.type, node.version);
      registry.assertAvailable(manifest, services);
      registry.parse(manifest.configSchema, ctx.config);
      if (
        (manifest.scope === 'repository' && !ctx.repositoryId) ||
        (manifest.scope === 'milestone' && (!ctx.milestoneId || ctx.repositoryId)) ||
        (manifest.scope === 'requirement' && (ctx.milestoneId || ctx.repositoryId))
      ) {
        fail('SCOPE_DENIED', '节点与锁定作用域不匹配');
      }
      validateBindings(manifest.inputs, ctx.inputs);
      // Do not give plug-in code the same object (or AbortSignal) captured by host operations.
      const { signal: hostSignal, ...data } = ctx;
      const pluginContext = Object.freeze({
        ...deepFreeze(structuredClone(data)),
        signal: AbortSignal.any([hostSignal]),
      });
      const issues = handler.validate(pluginContext.config, pluginContext.inputs);
      if (issues.length) fail('INVALID_INPUT', JSON.stringify(issues));
      const { sdk, close } = granted(ctx, manifest);
      const event = attempt.pendingEvent;
      let outcome: Outcome;
      try {
        if (event) {
          if (!attempt.waiting || handler.mode !== 'resumable') {
            fail('INVALID_EVENT', '节点不接受恢复事件');
          }
          outcome = await handler.resume(
            pluginContext,
            deepFreeze(structuredClone(attempt.waiting.checkpoint)),
            deepFreeze(structuredClone(event)),
            sdk
          );
        } else {
          outcome = await handler.run(pluginContext, sdk);
        }
      } finally {
        close();
      }
      if (signal.aborted) return;
      const current = ctx;
      await mutate(requirementId, (next) => persistOutcome(next, current, outcome, manifest));
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code
          : 'NODE_ERROR';
      if (signal.aborted || code === 'STALE_ATTEMPT') return;
      try {
        await mutate(requirementId, (state) => {
          const attempt = checkRevision(state, attemptId, ['running']);
          const dispatchedUnknown = state.operations.some(
            (op) => op.attemptId === attemptId && !op.result
          );
          const pause =
            dispatchedUnknown ||
            ['RECONCILIATION_REQUIRED', 'MISSING_SERVICE', 'MISSING_PLUGIN'].includes(code);
          attempt.status = pause ? 'paused' : 'failed';
          attempt.failure = {
            code,
            message: error instanceof Error ? error.message : String(error),
            evidence: [],
          };
          if (!pause) {
            attempt.finishedAt = now();
            if (attempt.pendingEvent) attempt.consumedEvents.push(attempt.pendingEvent);
            delete attempt.pendingEvent;
            delete attempt.waiting;
          }
        });
      } catch (updateError) {
        if (!(updateError instanceof WorkflowError) || updateError.code !== 'STALE_ATTEMPT')
          throw updateError;
      }
    } finally {
      if (ctx) await host.release?.(ctx);
    }
  }

  async function runAttempt(requirementId: string, attemptId: string): Promise<void> {
    const key = JSON.stringify([requirementId, attemptId]);
    const executing = inFlight.get(key);
    if (executing) {
      await executing.done;
      // A completion can have been staged immediately after the previous run
      // persisted waiting, before it released its in-process execution slot.
      const { state } = await getState(requirementId);
      const attempt = state.attempts.find((item) => item.id === attemptId);
      if (
        attempt?.status === 'running' &&
        attempt.pendingEvent &&
        isPluginEnabled(lookupNode(state, attempt.nodeId).type)
      )
        await runAttempt(requirementId, attemptId);
      return;
    }
    const abort = new AbortController();
    const done = executeAttempt(requirementId, attemptId, abort.signal).finally(() =>
      inFlight.delete(key)
    );
    const slot = { abort, done: done.then(() => undefined) };
    inFlight.set(key, slot);
    return slot.done;
  }

  async function start(requirementId: string, nodeId: string, automatic = false) {
    const attemptId = id();
    await mutate(requirementId, (state) => {
      assertNodePluginEnabled(state, nodeId);
      const node = lookupNode(state, nodeId);
      if (automatic && (!state.dispatchEnabled || state.manualHolds?.[nodeId]?.length)) {
        fail('NOT_READY', '该节点等待负责人手动重新开始');
      }
      if (!workflowAvailability(state, nodeId).start) fail('NOT_READY', '当前节点尚未满足开工条件');
      const { manifest } = registry.require(node.type, node.version);
      registry.assertAvailable(manifest, services);
      const inputs = resolveWorkflowInputs(state, node) ?? fail('NOT_READY', '输入尚未就绪');
      validateBindings(manifest.inputs, inputs);
      // Capture only the exact previous output of this node named by the owner's
      // revision request; an unrelated start, rollback or historical ref grants nothing.
      const change =
        manifest.revisionOutput && state.manualHolds?.[nodeId]?.includes(nodeId)
          ? state.revisions
              .slice()
              .reverse()
              .find((item) => item.nodeId === nodeId)
          : undefined;
      const selected =
        change?.kind === 'revise' && change.fromDeliveryId
          ? selectedWorkflowDelivery(state, nodeId)
          : undefined;
      const previous =
        manifest.revisionOutput && selected && selected.id === change?.fromDeliveryId
          ? selected.outputs[manifest.revisionOutput]?.[0]
          : undefined;
      if (!automatic) {
        state.dispatchEnabled = true;
        const holds = Object.entries(state.manualHolds ?? {});
        state.manualHolds = Object.fromEntries(
          holds.flatMap(([key, sources]) => {
            const remaining = sources.filter((source) => source !== nodeId);
            return key === nodeId || remaining.length === 0 ? [] : [[key, remaining]];
          })
        );
      }
      state.active = { ...state.active, [nodeId]: attemptId };
      state.attempts.push({
        id: attemptId,
        nodeId,
        status: 'running',
        inputs,
        ...(isQualityRequirement(node) && { publicationIdentity: 'operation-key' }),
        ...(previous &&
          change && { revision: { previous: { ...previous }, reason: change.reason } }),
        startedAt: now(),
        consumedEvents: [],
      });
    });
    await runAttempt(requirementId, attemptId);
    await recoverWaitingAttempt(requirementId, attemptId);
  }

  async function startReady(requirementId: string, automatic = false) {
    const { state } = await getState(requirementId);
    if (automatic && !state.dispatchEnabled) return [];
    const ids = state.template.nodes
      .filter(
        (node) =>
          isPluginEnabled(node.type) &&
          (!automatic || !state.manualHolds?.[node.id]?.length) &&
          workflowAvailability(state, node.id).start
      )
      .map((node) => node.id);
    return Promise.allSettled(ids.map((node) => start(requirementId, node, automatic)));
  }

  async function dispatchReady(requirementId: string) {
    const attempted = new Set<string>();
    for (;;) {
      const { state } = await getState(requirementId);
      if (!state.dispatchEnabled) return;
      const queue = state.template.nodes.filter(
        (node) =>
          !attempted.has(node.id) &&
          isPluginEnabled(node.type) &&
          !state.manualHolds?.[node.id]?.length &&
          workflowAvailability(state, node.id).start
      );
      if (!queue.length) return;
      queue.forEach((node) => attempted.add(node.id));
      await Promise.allSettled(queue.map((node) => start(requirementId, node.id, true)));
    }
  }

  async function stageEvent(requirementId: string, attemptId: string, event: ResumeEvent) {
    const staged = await mutate(requirementId, (state) => {
      if (event.kind === 'job') {
        const attempt = state.attempts.find((item) => item.id === attemptId);
        // Recoveries can race the job stop or a newer wait. Recheck the exact
        // active job atomically before consuming a result read from the host.
        if (
          !attempt ||
          state.active[attempt.nodeId] !== attemptId ||
          attempt.status !== 'waiting' ||
          attempt.waiting?.request.kind !== 'job' ||
          attempt.waiting.request.id !== event.id
        )
          return false;
      }
      const attempt = checkRevision(state, attemptId, [
        'waiting',
        'running',
        'delivered',
        'failed',
      ]);
      const consumed = [
        ...attempt.consumedEvents,
        ...(attempt.pendingEvent ? [attempt.pendingEvent] : []),
      ].find(
        (item) => item.kind === event.kind && item.id === event.id && item.eventId === event.eventId
      );
      if (consumed) {
        if (stableJson(consumed.value) !== stableJson(event.value)) {
          fail('OPERATION_CONFLICT', '重复回调内容不一致');
        }
        return false;
      }
      if (event.kind === 'form') assertNodePluginEnabled(state, attempt.nodeId);
      if (
        attempt.status !== 'waiting' ||
        !attempt.waiting ||
        attempt.waiting.request.kind !== event.kind ||
        attempt.waiting.request.id !== event.id ||
        !event.eventId
      ) {
        fail('INVALID_EVENT', '事件与本轮等待项不匹配');
      }
      const request = attempt.waiting.request;
      if (request.kind === 'form') {
        registry.parse(request.schema, event.value);
        // Adopt the new identity on a fresh user action, not during recovery of
        // an already-staged form or an already-dispatched legacy job.
        if (isQualityRequirement(lookupNode(state, attempt.nodeId))) {
          attempt.publicationIdentity = 'operation-key';
        }
      } else {
        const op = state.operations.find(
          (item) => item.attemptId === attemptId && item.result?.id === event.id
        );
        if (!op) fail('SCOPE_DENIED', '作业不属于此执行批次');
        registry.parseServiceResult(op.service, event.value, op.serviceMajor ?? 1);
      }
      attempt.pendingEvent = event;
      attempt.status = 'running';
      return true;
    });
    if (staged) await runAttempt(requirementId, attemptId);
  }

  async function resumeForm(
    requirementId: string,
    nodeId: string,
    attemptId: string,
    requestId: string,
    eventId: string,
    value: Json
  ) {
    const { state } = await getState(requirementId);
    if (activeWorkflowAttempt(state, nodeId)?.id !== attemptId)
      fail('STALE_ATTEMPT', '表单不属于当前执行');
    await stageEvent(requirementId, attemptId, { kind: 'form', id: requestId, eventId, value });
    await recoverWaitingAttempt(requirementId, attemptId);
  }

  async function recoverWaitingAttempt(requirementId: string, attemptId: string) {
    // A single handler can wait on successive jobs; collect already-completed jobs in order.
    for (let next = 0; next < 32; next++) {
      const { state } = await getState(requirementId);
      const attempt = state.attempts.find((item) => item.id === attemptId);
      if (
        !attempt ||
        state.active[attempt.nodeId] !== attempt.id ||
        attempt.status !== 'waiting' ||
        attempt.waiting?.request.kind !== 'job' ||
        !isPluginEnabled(lookupNode(state, attempt.nodeId).type)
      )
        return;
      const job = attempt.waiting.request.id;
      const op = state.operations.find(
        (item) => item.attemptId === attemptId && item.result?.id === job
      );
      if (!op) fail('SCOPE_DENIED', '作业不属于此执行批次');
      const ctx = context(requirementId, state, attempt, new AbortController().signal);
      const event = await host.readJob(ctx, job, { id: op.service, major: op.serviceMajor ?? 1 });
      if (event === null) return;
      if (event === undefined) {
        await mutate(requirementId, (current) => {
          const waiting = activeWorkflowAttempt(current, attempt.nodeId);
          if (
            waiting?.id !== attemptId ||
            waiting.status !== 'waiting' ||
            waiting.waiting?.request.kind !== 'job' ||
            waiting.waiting.request.id !== job
          )
            return;
          if (!isPluginEnabled(lookupNode(current, waiting.nodeId).type)) return;
          waiting.status = 'paused';
          waiting.failure = {
            code: 'RECONCILIATION_REQUIRED',
            message: '无法确认作业状态，已暂停核对',
            evidence: [],
          };
        });
        return;
      }
      if (event.kind !== 'job' || event.id !== job) fail('INVALID_EVENT', '宿主返回无关作业结果');
      if (
        attempt.consumedEvents.some(
          (item) => item.kind === event.kind && item.id === job && item.eventId === event.eventId
        )
      ) {
        return;
      }
      await stageEvent(requirementId, attempt.id, event);
    }
  }

  async function stopAttempt(requirementId: string, attemptId: string) {
    const { state } = await getState(requirementId);
    const attempt = checkRevision(state, attemptId, ['cancelling']);
    inFlight.get(JSON.stringify([requirementId, attemptId]))?.abort.abort();
    const ctx = context(requirementId, state, attempt, AbortSignal.abort());
    const authoringStop = attempt.requirementAnalysisStop;
    if (authoringStop) {
      // Do not cancel previously completed jobs or retire the attempt. Keep
      // the original (validated) checkpoint and apply a host-owned stop event.
      await host.cancel(ctx, [authoringStop.requestId]);
      await mutate(requirementId, (current) => {
        const item = checkRevision(current, attemptId, ['cancelling']);
        const request = item.waiting?.request;
        if (
          request?.kind !== 'job' ||
          request.id !== authoringStop.requestId ||
          item.requirementAnalysisStop?.requestId !== request.id ||
          item.requirementAnalysisStop.intent !== authoringStop.intent
        )
          fail('STALE_ATTEMPT', '本轮需求分析已不再等待停止');
        const code =
          authoringStop.intent === 'finish'
            ? REQUIREMENT_ANALYSIS_FINISHED
            : REQUIREMENT_ANALYSIS_INTERRUPTED;
        item.pendingEvent = {
          kind: 'job',
          id: request.id,
          eventId: 'stop-' + request.id,
          value: { kind: 'runner-error', code, message: '已中断本轮生成。' },
        };
        delete item.requirementAnalysisStop;
        item.status = 'running';
      });
      await runAttempt(requirementId, attemptId);
      return;
    }
    const jobs = state.operations.flatMap((op) =>
      op.attemptId === attemptId && op.result ? [op.result.id] : []
    );
    const pending = state.operations
      .filter((entry) => entry.attemptId === attemptId && !entry.result)
      .map(({ key, service, serviceMajor, jobIdentity, request }) => ({
        key,
        service,
        serviceMajor: serviceMajor ?? 1,
        ...(jobIdentity && { jobIdentity }),
        request,
      }));
    await host.cancel(ctx, jobs, pending);
    await mutate(requirementId, (current) => {
      const item = checkRevision(current, attemptId, ['cancelling']);
      item.status = 'cancelled';
      item.finishedAt = now();
      delete item.pendingEvent;
      delete item.waiting;
      if (item.retireOnCancel) {
        if (item.restoreAttemptId)
          current.active = { ...current.active, [item.nodeId]: item.restoreAttemptId };
        else delete current.active[item.nodeId];
      }
    });
  }

  function cancelPending(requirementId: string, attemptId: string) {
    const key = JSON.stringify([requirementId, attemptId]);
    const existing = cancellations.get(key);
    if (existing) return existing;
    const pending = stopAttempt(requirementId, attemptId).finally(() => cancellations.delete(key));
    cancellations.set(key, pending);
    return pending;
  }

  async function cancel(requirementId: string, nodeId: string, attemptId: string) {
    await mutate(requirementId, (state) => {
      const attempt = checkRevision(state, attemptId, [
        'running',
        'waiting',
        'paused',
        'cancelling',
      ]);
      if (attempt.nodeId !== nodeId) fail('SCOPE_DENIED', '批次不属于此节点');
      attempt.status = 'cancelling';
    });
    await cancelPending(requirementId, attemptId);
  }

  async function stopRequirementAnalysis(
    requirementId: string,
    nodeId: string,
    attemptId: string,
    requestId: string,
    intent: 'interrupt' | 'finish'
  ) {
    const target = await mutate(requirementId, (state) => {
      const node = lookupNode(state, nodeId);
      if (
        node.type !== requirementAnalysisManifest.type ||
        !isModernRequirementAnalysisVersion(node.version)
      )
        fail('SCOPE_DENIED', '此操作仅适用于新版需求分析');
      const attempt = checkRevision(state, attemptId, ['waiting', 'paused', 'cancelling']);
      const request = attempt.waiting?.request;
      if (attempt.nodeId !== nodeId || !request || request.id !== requestId || attempt.pendingEvent)
        fail('STALE_ATTEMPT', '本轮需求分析已不再接受此操作');
      if (
        intent === 'finish' &&
        attempt.status === 'waiting' &&
        request.kind === 'form' &&
        request.schema.kind === REQUIREMENT_ANALYSIS_FORM_KIND
      )
        return 'form';
      if (
        request.kind !== 'job' ||
        !state.operations.some(
          (item) =>
            item.attemptId === attemptId &&
            item.result?.id === request.id &&
            item.service === AUTHORING_DRAFT.id &&
            (item.serviceMajor ?? 1) === AUTHORING_DRAFT.major &&
            !(intent === 'finish' && item.key.startsWith('requirements-quality-review-'))
        )
      )
        fail('SCOPE_DENIED', '本轮没有可停止的需求分析作业');
      if (
        attempt.status === 'cancelling' &&
        (attempt.requirementAnalysisStop?.requestId !== requestId ||
          attempt.requirementAnalysisStop.intent !== intent)
      )
        fail('STALE_ATTEMPT', '本轮已提交另一项停止操作');
      attempt.status = 'cancelling';
      attempt.requirementAnalysisStop = { requestId, intent };
      return 'job';
    });
    if (target === 'form') {
      await resumeForm(requirementId, nodeId, attemptId, requestId, 'finish-' + requestId, {
        kind: 'finish',
      });
    } else {
      await cancelPending(requirementId, attemptId);
    }
  }

  async function recover(requirementId: string, retryPaused = true) {
    const { state } = await getState(requirementId);
    await Promise.all(
      Object.values(state.active).map(async (attemptId) => {
        const attempt = state.attempts.find((item) => item.id === attemptId);
        if (!attempt) return;
        if (attempt.status === 'cancelling') return cancelPending(requirementId, attemptId);
        if (!isPluginEnabled(lookupNode(state, attempt.nodeId).type)) return;
        if (attempt.status === 'paused') {
          if (!retryPaused) return;
          await mutate(requirementId, (next) => {
            const item = checkRevision(next, attemptId, ['paused']);
            if (!isPluginEnabled(lookupNode(next, item.nodeId).type)) return;
            item.status = item.waiting && !item.pendingEvent ? 'waiting' : 'running';
            delete item.failure;
          });
        }
        const refreshed = activeWorkflowAttempt(
          (await getState(requirementId)).state,
          attempt.nodeId
        );
        if (refreshed?.id !== attemptId) return;
        if (refreshed.status === 'running') await runAttempt(requirementId, attemptId);
        await recoverWaitingAttempt(requirementId, attemptId);
      })
    );
  }

  function assertRequirementQualityProof(
    state: WorkflowState,
    node: ReturnType<typeof lookupNode>,
    delivery: WorkflowDelivery
  ) {
    const attempt = activeWorkflowAttempt(state, node.id);
    if (
      attempt?.status !== 'delivered' ||
      attempt.id !== delivery.attemptId ||
      attempt.deliveryId !== delivery.id
    ) {
      fail('STALE_DELIVERY', '此需求稿不是当前通过质量门禁的版本');
    }
    const document = delivery.outputs.document?.[0];
    const documentArtifact =
      document?.kind === 'requirement.doc' && lookupArtifact(state, document);
    const proofRef = delivery.outputs.quality?.[0];
    const artifact =
      proofRef &&
      proofRef.kind === REQUIREMENT_QUALITY_PROOF_KIND &&
      lookupArtifact(state, proofRef);
    const proof = requirementQualityProofSchema.safeParse(
      artifact ? artifact.value : undefined
    ).data;
    const { qualityGate } = requirementAnalysisConfigSchema.parse(node.config);
    const rules = requirementQualityRules(qualityGate);
    if (
      !documentArtifact ||
      documentArtifact.attemptId !== attempt.id ||
      !artifact ||
      artifact.attemptId !== attempt.id ||
      !proof ||
      !sameRefs(proof.document, document) ||
      proof.rules.length !== rules.length ||
      proof.rules.some((rule, index) => rule !== rules[index]) ||
      !validateRequirementQualityReview(rules, proof.result) ||
      !proof.result.checks.every(({ passed }) => passed)
    ) {
      fail('INVALID_DECISION', '没有此需求稿通过质量门禁的记录，请重新验收');
    }
  }

  async function decide(
    requirementId: string,
    ownerId: string,
    items: { nodeId: string; deliveryId: string; candidate?: Ref }[],
    decision: 'accept' | 'return',
    note: string
  ) {
    if (
      !ownerId ||
      !items.length ||
      new Set(items.map((item) => item.nodeId)).size !== items.length
    ) {
      fail('INVALID_DECISION', '签收或退回需要负责人和一组不重复的精确交付版本');
    }
    if (decision === 'return' && !note.trim()) fail('INVALID_DECISION', '退回应记录原因');
    await mutate(requirementId, (state) => {
      for (const item of items) {
        const node = lookupNode(state, item.nodeId);
        const delivery = selectedWorkflowDelivery(state, node.id);
        const manifest = registry.require(node.type, node.version).manifest;
        const prior = state.decisions.find((entry) => entry.deliveryId === item.deliveryId);
        if (
          prior &&
          prior.kind === (decision === 'accept' ? 'accepted' : 'returned') &&
          prior.ownerId === ownerId &&
          prior.note === note &&
          sameRefs(prior.candidate, item.candidate)
        )
          continue;
        if (
          !delivery ||
          delivery.id !== item.deliveryId ||
          prior ||
          state.reviews.some((review) => review.nodeId === node.id) ||
          !sameRefs(delivery.candidate, item.candidate)
        ) {
          fail('STALE_DELIVERY', '交付、候选或输入已变化，无法签收或退回');
        }
        if (isQualityRequirement(node)) fail('INVALID_DECISION', '请通过当前需求稿的验收表单签收');
        if (decision === 'accept') {
          if (manifest.decision !== 'owner' || delivery.check !== 'pass') {
            fail('INVALID_DECISION', '只有待负责人签收且验证通过的交付可以签收');
          }
          if (node.type === 'ply.development-plan') {
            const ref = Object.values(delivery.outputs)
              .flat()
              .find((output) => output.kind === 'development.plan');
            const plan = ref && lookupArtifact(state, ref);
            if (!plan) fail('INVALID_DECISION', '缺少待批准的计划版本');
            const original = state.baseTemplate;
            const generated = buildPlanGraph(
              registry,
              original,
              node.id,
              plan.value,
              state.repositoryIds
            );
            const replacement = { ...original, nodes: [...original.nodes, ...generated] };
            for (const current of state.template.nodes) {
              const next = replacement.nodes.find((candidate) => candidate.id === current.id);
              if (
                activeWorkflowAttempt(state, current.id) &&
                JSON.stringify(current) !== JSON.stringify(next)
              ) {
                fail('PLAN_IN_USE', '计划中仍有执行记录挂在当前节点，请先回退受变更节点');
              }
            }
            state.template = replacement;
          }
        }
        state.decisions.push({
          deliveryId: item.deliveryId,
          nodeId: node.id,
          ownerId,
          kind: decision === 'accept' ? 'accepted' : 'returned',
          candidate: item.candidate,
          note,
          createdAt: now(),
        });
        if (decision === 'return') markImpact(state, node.id, delivery, undefined, note);
      }
    });
  }

  function requireReason(reason: string) {
    if (!reason.trim()) fail('INVALID_REVISION', '请填写修订或复核原因');
  }

  async function revise(requirementId: string, nodeId: string, reason: string) {
    requireReason(reason);
    const { state } = await getState(requirementId);
    const attempt = activeWorkflowAttempt(state, nodeId);
    if (attempt && ['running', 'waiting', 'paused', 'cancelling'].includes(attempt.status)) {
      await cancel(requirementId, nodeId, attempt.id);
    }
    await mutate(requirementId, (state) => {
      lookupNode(state, nodeId);
      if (activeWorkflowAttempt(state, nodeId)?.id !== attempt?.id)
        fail('STALE_ATTEMPT', '本轮已变化');
      const selected = selectedWorkflowDelivery(state, nodeId);
      if (!attempt && !selected && !state.reviews.some((item) => item.nodeId === nodeId)) {
        fail('INVALID_REVISION', '节点还没有可修订的内容');
      }
      delete state.active[nodeId];
      state.manualHolds = {
        ...state.manualHolds,
        [nodeId]: [...new Set([...(state.manualHolds?.[nodeId] ?? []), nodeId])],
      };
      state.reviews = state.reviews.filter((item) => item.nodeId !== nodeId);
      state.revisions.push({
        nodeId,
        kind: 'revise',
        reason,
        fromDeliveryId: selected?.id,
        createdAt: now(),
        affected: [],
      });
    });
  }

  async function reuse(requirementId: string, nodeId: string, reason: string) {
    requireReason(reason);
    const attemptId = id();
    await mutate(requirementId, (state) => {
      const node = lookupNode(state, nodeId);
      if (
        node.type === requirementAnalysisManifest.type &&
        node.version === REQUIREMENT_QUALITY_VERSION
      ) {
        fail('INVALID_REVISION', '新版需求文档必须重新通过质量门禁，不能直接沿用');
      }
      if (
        !['ply.repo-task', 'ply.requirements', 'ply.technical-design', 'ply.test-design'].includes(
          node.type
        )
      ) {
        fail('INVALID_REVISION', '该节点必须重新验证，不能原样沿用');
      }
      const prior = selectedWorkflowDelivery(state, nodeId);
      const attempt = activeWorkflowAttempt(state, nodeId);
      const review = state.reviews.find((item) => item.nodeId === nodeId);
      if (
        prior?.check !== 'pass' ||
        !review ||
        (attempt && ['running', 'waiting', 'paused', 'cancelling'].includes(attempt.status)) ||
        state.decisions.some((entry) => entry.deliveryId === prior.id && entry.kind === 'returned')
      ) {
        fail('INVALID_REVISION', '没有可沿用的已验证交付');
      }
      const source =
        lookupArtifact(state, prior.report) ?? fail('INVALID_OUTCOME', '旧交付缺少报告');
      state.reviews = state.reviews.filter((item) => item.nodeId !== nodeId);
      const inputs = resolveWorkflowInputs(state, node) ?? fail('NOT_READY', '新版输入尚未就绪');
      const { manifest } = registry.require(node.type, node.version);
      validateBindings(manifest.inputs, inputs);
      const report: Ref = {
        ...REPORT,
        id: artifactIdFor(requirementId, attemptId, 'reuse'),
        revision: '1',
      };
      const oldReport = record(source.value);
      const value = registry.parse(REPORT, {
        ...oldReport,
        inputs,
        summary:
          '负责人复核：' +
          reason +
          '\n沿用经验证且未修改的交付 ' +
          prior.id +
          '\n' +
          (typeof oldReport.summary === 'string' ? oldReport.summary : ''),
      });
      const time = now();
      const nextAttempt: WorkflowAttempt = {
        id: attemptId,
        nodeId,
        status: 'delivered',
        inputs,
        startedAt: time,
        finishedAt: time,
        consumedEvents: [],
      };
      state.artifacts.push({ ref: report, attemptId, value });
      state.active = { ...state.active, [nodeId]: attemptId };
      state.attempts.push(nextAttempt);
      state.revisions.push({
        nodeId,
        kind: 'revise',
        reason,
        fromDeliveryId: prior.id,
        createdAt: time,
        affected: [],
      });
      finishDelivery(state, nextAttempt, {
        ...prior,
        id: attemptId,
        attemptId,
        report,
        inputs,
        createdAt: time,
      });
    });
  }

  async function rollback(
    requirementId: string,
    nodeId: string,
    toDeliveryId: string | null,
    revision: number
  ) {
    const pending = await mutate(
      requirementId,
      (state) => {
        const preview = previewWorkflowRollbackSnapshot({ revision, state }, nodeId, toDeliveryId);
        const retiring: string[] = [];
        const fromDelivery = selectedWorkflowDelivery(state, nodeId);
        const hold = { ...state.manualHolds };
        for (const affected of [...preview.affected.map((item) => item.nodeId), nodeId]) {
          hold[affected] = [...new Set([...(hold[affected] ?? []), nodeId])];
          const active = activeWorkflowAttempt(state, affected);
          if (active && preview.attemptIds.includes(active.id)) {
            if (['running', 'waiting', 'paused', 'cancelling'].includes(active.status)) {
              active.status = 'cancelling';
              active.retireOnCancel = true;
              retiring.push(active.id);
            } else {
              delete state.active[affected];
            }
          }
          delete state.selected[affected];
          state.reviews = state.reviews.filter((item) => item.nodeId !== affected);
        }
        state.manualHolds = hold;
        const target = state.deliveries.find((entry) => entry.id === preview.targetDeliveryId);
        if (target) {
          if (retiring.includes(preview.attemptId ?? '')) {
            const active = activeWorkflowAttempt(state, nodeId);
            if (active) active.restoreAttemptId = target.attemptId;
          } else {
            state.active = { ...state.active, [nodeId]: target.attemptId };
          }
          state.selected = { ...state.selected, [nodeId]: target.id };
          // Restoring a past result never makes stale consumed revisions current.
          const currentInputs = resolveWorkflowInputs(state, lookupNode(state, nodeId));
          if (!currentInputs || !sameBindings(currentInputs, target.inputs)) {
            state.reviews.push({
              nodeId,
              changed: Object.values(target.inputs).flat(),
              reason: '回退后需复核输入',
              createdAt: now(),
            });
          }
        }
        state.revisions.push({
          nodeId,
          kind: 'rollback',
          reason: '负责人确认回退',
          fromDeliveryId: fromDelivery?.id,
          toDeliveryId: target?.id,
          createdAt: now(),
          affected: preview.affected.map((item) => item.nodeId),
          attemptIds: preview.attemptIds,
        });
        return retiring;
      },
      revision
    );
    for (const attemptId of pending) await cancelPending(requirementId, attemptId);
  }

  return {
    getState,
    assertNodePluginEnabled,
    start,
    startReady,
    dispatchReady,
    recover,
    resumeForm,
    cancel,
    stopRequirementAnalysis,
    decide,
    revise,
    reuse,
    rollback,
    async previewRollback(requirementId: string, nodeId: string, toDeliveryId: string | null) {
      return previewWorkflowRollbackSnapshot(await getState(requirementId), nodeId, toDeliveryId);
    },
    dispose() {
      for (const slot of inFlight.values()) slot.abort.abort();
    },
  };
}
