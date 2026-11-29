import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KeyedMutex } from '@ply/shared/concurrency';
import { log, redactSecrets } from '@ply/shared/logger';
import { z } from 'zod';
import { submitRequirementSchema, type SubmitRequirement } from '../api/contract';
import {
  requirementIntakeJobSchema,
  projectRequirementSchema,
  type AgentExecution,
  type ProjectRequirement,
  type RequirementIntakeJob,
} from '../api/model';
import { notifyRequirementsChanged } from '../api/node/requirement-events';
import {
  parseRequirementNaming,
  requirementDatePrefix,
  requirementNamingPrompt,
} from './requirement-naming';
import { resolveRequirementSource } from './requirement-source';

const recordSchema = z.object({
  job: requirementIntakeJobSchema,
  draft: z
    .object({
      request: submitRequirementSchema,
      plan: projectRequirementSchema,
      templateName: z.string(),
      branchPrefix: z
        .string()
        .max(20)
        .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
      datePrefix: z.string().regex(/^\d{6}$/),
    })
    .optional(),
});
const recordsSchema = z.array(recordSchema);
type IntakeRecord = z.infer<typeof recordSchema>;
type Draft = NonNullable<IntakeRecord['draft']>;
type NamingResult = NonNullable<RequirementIntakeJob['result']>;

export type RequirementIntakeOperations = {
  directory: string;
  resolveSource?: (requirement: string) => Promise<string>;
  refreshAnalysisExecution?: (projectId: string) => Promise<AgentExecution>;
  analyze(input: { execution: AgentExecution; prompt: string }): Promise<string>;
  prepare(request: SubmitRequirement): Promise<{
    plan: Draft['plan'];
    templateName: string;
    branchPrefix: string;
    execution: AgentExecution;
  }>;
  provision(draft: Draft, result: NamingResult): Promise<{ planId: string; branch: string }>;
};

export function createRequirementIntakes(ops: RequirementIntakeOperations) {
  // Jobs are recoverable analysis operations. The formal requirement lives in the application database.
  const mutex = new KeyedMutex();
  const running = new Set<string>();
  const runKey = (projectId: string, intakeId: string) => JSON.stringify([projectId, intakeId]);
  const file = (projectId: string) =>
    join(
      ops.directory,
      'requirements-' + createHash('sha256').update(projectId).digest('hex') + '.json'
    );

  async function read(projectId: string): Promise<IntakeRecord[]> {
    const raw = await readFile(file(projectId), 'utf8').catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return '[]';
      throw error;
    });
    return recordsSchema.parse(JSON.parse(raw));
  }

  async function write(projectId: string, records: IntakeRecord[]) {
    await mkdir(ops.directory, { recursive: true, mode: 0o700 });
    const path = file(projectId);
    const tmp = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(tmp, JSON.stringify(records), { mode: 0o600, flag: 'wx' });
      await rename(tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
  }

  const isRunning = (projectId: string, job: RequirementIntakeJob) =>
    running.has(runKey(projectId, job.id));

  async function updateJob(request: SubmitRequirement, mutate: (record: IntakeRecord) => void) {
    await mutex.runExclusive(request.projectId, async () => {
      const records = await read(request.projectId);
      const record = records.find(({ job }) => job.id === request.intakeId);
      if (!record?.draft) throw new Error('需求分析任务已失效。');
      mutate(record);
      await write(request.projectId, records);
      notifyRequirementsChanged(request.projectId);
    });
  }

  function dispatch(record: IntakeRecord) {
    const { draft, job } = record;
    if (!draft) throw new Error('缺少需求分析任务的提交信息。');
    const { request, templateName, branchPrefix, datePrefix } = draft;
    const key = runKey(request.projectId, job.id);
    running.add(key);
    void (async () => {
      try {
        let result = job.result;
        if (!result) {
          const requirement = await (ops.resolveSource ?? resolveRequirementSource)(
            request.requirement
          );
          const answer = await ops.analyze({
            execution: job.execution,
            prompt: requirementNamingPrompt({
              template: templateName,
              branchPrefix,
              requirement,
            }),
          });
          result = parseRequirementNaming(answer, { datePrefix, branchPrefix });
          const naming = result;
          await updateJob(request, (current) => {
            current.job.result = naming;
            current.job.phase = 'provision';
          });
        }
        const { planId, branch } = await ops.provision(draft, result);
        const finalResult = { ...result, branch };
        await updateJob(request, (current) => {
          current.job.status = 'completed';
          delete current.job.phase;
          current.job.planId = planId;
          current.job.result = finalResult;
          delete current.draft;
        });
      } catch (error) {
        try {
          await updateJob(request, ({ job }) => {
            job.status = 'failed';
            job.error = redactSecrets(
              error instanceof Error ? error.message : '需求分析失败。'
            ).slice(0, 2048);
          });
        } catch {
          log.warn('Failed to persist requirement intake outcome', { intakeId: job.id });
        }
      } finally {
        running.delete(key);
        notifyRequirementsChanged(request.projectId);
      }
    })();
  }

  return {
    async list(
      projectId: string,
      plans: readonly ProjectRequirement[]
    ): Promise<RequirementIntakeJob[]> {
      const current = new Map(
        plans.flatMap((plan) => (plan.intakeId ? [[plan.intakeId, plan] as const] : []))
      );
      return mutex.runExclusive(projectId, async () =>
        (await read(projectId)).flatMap(({ job }) => {
          const plan = current.get(job.id);
          if (plan) {
            // The saved plan is authoritative even if its acknowledgement was lost.
            return [
              {
                ...job,
                status: 'completed' as const,
                planId: plan.id,
                phase: undefined,
                error: undefined,
              },
            ];
          }
          if (job.status === 'completed') return []; // The associated plan was deleted.
          if (job.status !== 'running' || isRunning(projectId, job)) return [job];
          return [{ ...job, status: 'failed' as const, error: '应用退出或分析中断，请重试。' }];
        })
      );
    },

    async submit(request: SubmitRequirement) {
      await mutex.runExclusive(request.projectId, async () => {
        const records = await read(request.projectId);
        if (records.some(({ job }) => job.id === request.intakeId)) return;
        const { execution, ...snapshot } = await ops.prepare(request);
        const record: IntakeRecord = {
          job: {
            id: request.intakeId,
            title: snapshot.plan.title,
            requirement: request.requirement,
            templateId: request.templateId,
            execution,
            status: 'running',
            phase: 'analysis',
          },
          draft: { ...snapshot, request, datePrefix: requirementDatePrefix(new Date()) },
        };
        await write(request.projectId, [...records, record]);
        dispatch(record);
        notifyRequirementsChanged(request.projectId);
      });
    },

    async retry(projectId: string, intakeId: string) {
      await mutex.runExclusive(projectId, async () => {
        const records = await read(projectId);
        const record = records.find(({ job }) => job.id === intakeId);
        if (!record?.draft || record.job.status === 'completed')
          throw new Error('找不到可重试的分析任务。');
        if (isRunning(projectId, record.job)) return;
        if (!record.job.result && ops.refreshAnalysisExecution)
          record.job.execution = await ops.refreshAnalysisExecution(projectId);
        record.job.status = 'running';
        record.job.phase = record.job.result ? 'provision' : 'analysis';
        delete record.job.error;
        await write(projectId, records);
        dispatch(record);
        notifyRequirementsChanged(projectId);
      });
    },
  };
}
