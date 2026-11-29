import type { z } from 'zod';
import {
  type AttemptContext,
  type Bindings,
  type GrantedHost,
  type Json,
  type Outcome,
  type Ref,
  type ResumeEvent,
  type Terminal,
  PluginError,
  jsonSchema,
  schemaRef,
} from './protocol';
import {
  type Commit,
  type JobCapabilityId,
  type JobRequest,
  type ScenarioResult,
  type TestScenario,
  commitSchema,
  type runnerErrorSchema,
  testPlanSchema,
  verificationResultSchema,
} from './schemas';

const missing = (name: string): never => {
  throw new PluginError('MISSING_SERVICE', '节点没有获得操作能力：' + name);
};

export function read<T>(host: GrantedHost, ref: Ref, schema: z.ZodType<T>): Promise<T> {
  if (!host.artifact?.read) return missing('artifact.read');
  return host.artifact.read(ref).then((value) => schema.parse(value));
}

export function publish(host: GrantedHost, key: string, kind: string, data: unknown): Promise<Ref> {
  if (!host.artifact?.publish) return missing('artifact.publish');
  return host.artifact.publish(key, schemaRef(kind), jsonSchema.parse(data));
}

export function binding(ctx: AttemptContext, name: string): Ref {
  const [ref] = ctx.inputs[name] ?? [];
  if (!ref) throw new PluginError('INVALID_BINDING', '输入未绑定：' + name);
  return ref;
}

export async function waitForm(
  host: GrantedHost,
  key: string,
  kind: string,
  reason: string,
  checkpoint: Record<string, Json> = {},
  id = kind
): Promise<Outcome> {
  const ref = await publish(host, key, 'workbench.checkpoint', { ...checkpoint, formId: id });
  return {
    kind: 'waiting',
    reason,
    checkpoint: ref,
    request: { kind: 'form', id, schema: schemaRef(kind) },
  };
}

export async function waitJob<T extends JobCapabilityId>(
  host: GrantedHost,
  key: string,
  service: { readonly id: T; readonly major: 1 },
  reason: string,
  request: JobRequest<NoInfer<T>>,
  checkpoint: Record<string, Json>
): Promise<Outcome> {
  if (!host.jobs?.has(service)) return missing(service.id);
  const job = await host.jobs.startOrGet(key, service, jsonSchema.parse(request));
  const ref = await publish(host, key + '-checkpoint', 'workbench.checkpoint', {
    ...checkpoint,
    jobId: job.id,
  });
  return { kind: 'waiting', reason, checkpoint: ref, request: { kind: 'job', id: job.id } };
}

export function assertEvent(event: ResumeEvent, kind: ResumeEvent['kind'], id: string): void {
  if (event.kind !== kind || event.id !== id) {
    throw new PluginError('STALE_ATTEMPT', '事件与本轮的等待项不匹配');
  }
}

export async function deliver(
  ctx: AttemptContext,
  host: GrantedHost,
  summary: string,
  details: {
    outputs?: Bindings;
    check?: 'pass' | 'needs-work';
    verification?: ScenarioResult[];
    questions?: string[];
    candidate?: Ref;
    taskId?: string;
  } = {}
): Promise<Terminal> {
  const {
    outputs = {},
    check = 'pass',
    verification = [],
    questions = [],
    candidate,
    taskId,
  } = details;
  const report = await publish(host, 'delivery', 'delivery.report', {
    summary,
    inputs: ctx.inputs,
    outputs,
    verification,
    questions,
    ...(candidate ? { candidate } : {}),
    ...(taskId ? { taskId } : {}),
  });
  return { kind: 'delivered', check, outputs, report };
}

export function fail(
  error: z.infer<typeof runnerErrorSchema>,
  code = error.code ?? 'RUNNER_ERROR'
): Terminal {
  return { kind: 'failed', code, message: error.message, evidence: error.evidence ?? [] };
}

export async function readCandidates(ctx: AttemptContext, host: GrantedHost, port: string) {
  return Promise.all((ctx.inputs[port] ?? []).map((ref) => read(host, ref, commitSchema)));
}

export function exactRepositories(candidates: Commit[], ids: string[]): void {
  const actual = new Set(candidates.map((item) => item.repositoryId));
  if (
    candidates.length !== actual.size ||
    actual.size !== ids.length ||
    ids.some((id) => !actual.has(id))
  ) {
    throw new PluginError('SCOPE_DENIED', '候选必须恰好覆盖指定仓库，每仓只有一个固定提交');
  }
}

export async function candidateBaseline(
  ctx: AttemptContext,
  host: GrantedHost
): Promise<string | undefined> {
  const [ref] = ctx.inputs.base ?? [];
  if (!ref) return;
  const candidate = await read(host, ref, commitSchema);
  if (candidate.repositoryId !== ctx.repositoryId) {
    throw new PluginError('SCOPE_DENIED', '开发基线必须来自任务的仓库');
  }
  return candidate.commit;
}

export async function scenariosFor(
  ctx: AttemptContext,
  host: GrantedHost,
  scope: 'repository' | 'bundle',
  ids: string[]
): Promise<TestScenario[]> {
  const { scenarios } = await read(host, binding(ctx, 'scenarios'), testPlanSchema);
  return scenarios.filter(
    (item) =>
      item.scope === scope &&
      item.method === 'automatic' &&
      item.repositoryIds.every((id) => ids.includes(id))
  );
}

/** A completed runner is not proof of passing every requested scenario. */
export function reconcileResults(
  expected: TestScenario[],
  results: ScenarioResult[]
): ScenarioResult[] {
  const byId = new Map(results.map((result) => [result.scenarioId, result]));
  const expectedIds = new Set(expected.map((scenario) => scenario.id));
  if (
    byId.size !== results.length ||
    results.some((result) => !expectedIds.has(result.scenarioId))
  ) {
    throw new PluginError('INVALID_RESULT', '验证结果包含重复或不属于本轮的场景');
  }
  return expected.map(
    (scenario) =>
      byId.get(scenario.id) ?? {
        scenarioId: scenario.id,
        status: 'blocked',
        detail: '缺少该场景的验证结果',
      }
  );
}

export const allPass = (results: ScenarioResult[]): boolean =>
  results.length > 0 && results.every(({ status }) => status === 'pass');

export function parseVerification(event: ResumeEvent, expected: TestScenario[]) {
  const result = verificationResultSchema.parse(event.value);
  if (result.kind === 'runner-error') return result;
  return { kind: 'verified' as const, results: reconcileResults(expected, result.results) };
}

export function assertScope(ctx: AttemptContext, ids: readonly string[]): void {
  if (ids.some((id) => !ctx.repositoryIds.includes(id))) {
    throw new PluginError('SCOPE_DENIED', '结果使用了未绑定仓库');
  }
}
