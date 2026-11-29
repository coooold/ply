import { createHash } from 'node:crypto';
import { redactSecrets } from '@ply/shared/logger';
import type { AgentExecution } from '../api/model';
import type { WorkbenchPreparation, WorkbenchPrepare } from '../api/workbench-contract';
import { assertBranchName } from './host/git';
import {
  chooseRequirementBranch,
  parseWorkbenchPreparation,
  requirementBranchPrefix,
  requirementDatePrefix,
  UnreadableRequirementSourceError,
  workbenchPreparationPrompt,
} from './requirement-naming';
import { resolvePublicRequirementLink, resolveRequirementSource } from './requirement-source';
import {
  listWorkbenchBranches,
  resolveWorkbenchBaselines,
  type LoadWorkbenchProject,
} from './workbench-bindings';

type Dependencies = {
  loadProject: LoadWorkbenchProject;
  occupiedBranches(repositoryId: string): string[];
  analyze?(input: {
    execution: AgentExecution;
    prompt: string;
    signal: AbortSignal;
  }): Promise<string>;
  resolveSource?: typeof resolveRequirementSource;
  resolvePublicLink?: typeof resolvePublicRequirementLink;
  now?: () => Date;
};

/** Read-only preparation. Do not insert a requirement, retain commits, or reserve refs here. */
export function createWorkbenchPreparation(deps: Dependencies) {
  async function analyzeSource(source: string, signal: AbortSignal) {
    if (!deps.analyze) throw new Error('需求分析 Agent 暂不可用。');
    signal.throwIfAborted();
    const answer = await deps.analyze({
      execution: { provider: 'codex' },
      prompt: workbenchPreparationPrompt(redactSecrets(source)),
      signal,
    });
    signal.throwIfAborted();
    return parseWorkbenchPreparation(answer);
  }

  async function analyzeContent(content: string, signal: AbortSignal) {
    if (!deps.analyze) throw new Error('需求分析 Agent 暂不可用。');
    const source = await (deps.resolveSource ?? resolveRequirementSource)(content, signal);
    return { ...(await analyzeSource(source, signal)), content: source };
  }

  async function prepareRequirementV2(content: string, signal: AbortSignal) {
    // Lock the source exactly as submitted for the requirements node that runs after creation.
    // Preview receives only the description or anonymously readable page text.
    const hasLink = /https?:\/\//iu.test(content);
    const description = hasLink ? withoutSourceLinks(content) : content.trim();
    const link = standaloneWebLink(content);
    const page =
      !description && link
        ? await (deps.resolvePublicLink ?? resolvePublicRequirementLink)(link, signal)
        : null;
    signal.throwIfAborted();
    const source =
      description || (page ? withoutSourceLinks(page) : '') || (!hasLink ? content : '');
    const unavailable = {
      title: '链接需求',
      goal: '链接正文未能读取。可粘贴需求正文完善预览，或确认创建后由需求分析读取。',
      content,
      branchSlug: 'source-link',
      category: 'task',
    };
    if (!source) return unavailable;
    try {
      return { ...(await analyzeSource(source, signal)), content };
    } catch (error) {
      // A public page can still be an HTML login screen or a client-rendered shell.
      // Agent transport, model, and cancellation failures are not treated as unreadable pages.
      if (page && error instanceof UnreadableRequirementSourceError) return unavailable;
      throw error;
    }
  }

  return async (
    request: WorkbenchPrepare,
    signal = new AbortController().signal
  ): Promise<WorkbenchPreparation> => {
    const datePrefix = requirementDatePrefix(deps.now?.() ?? new Date());
    const baselines = await resolveWorkbenchBaselines(request.projects, deps.loadProject, signal);
    signal.throwIfAborted();
    const { title, goal, content, branchSlug, category } =
      request.mode === 'simple'
        ? simplePreparation(request.content)
        : request.mode === 'requirement-v2'
          ? await prepareRequirementV2(request.content, signal)
          : await analyzeContent(request.content, signal);
    const projects = await Promise.all(
      baselines.map(async ({ selection, repositoryId, path, baselineCommit }) => {
        const prefix = requirementBranchPrefix(category);
        const occupied = await listWorkbenchBranches(path, signal);
        signal.throwIfAborted();
        const integrationBranch = chooseRequirementBranch(`${datePrefix}-${prefix}-${branchSlug}`, [
          ...occupied,
          ...deps.occupiedBranches(repositoryId),
        ]);
        await assertBranchName(path, integrationBranch, signal);
        return {
          projectId: selection.projectId,
          integrationBranch,
          expectedBaselineCommit: baselineCommit,
        };
      })
    );
    signal.throwIfAborted();
    return { title, goal, content, projects };
  };
}

function simplePreparation(content: string) {
  const goal = content.trim();
  const firstLine = goal.split(/[\r\n\u2028\u2029]/, 1)[0];
  const title = Array.from(firstLine.replace(/\p{Cc}+/gu, ' ').trim())
    .slice(0, 120)
    .join('')
    .trimEnd();
  return {
    title: title || '开发任务',
    goal,
    content: goal,
    branchSlug: createHash('sha256').update(goal).digest('hex').slice(0, 12),
    category: 'task',
  };
}

function standaloneWebLink(content: string): string | undefined {
  const value = content.trim().replace(/^<([^<>]+)>$/u, '$1');
  if (!/^https?:\/\/\S+$/iu.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && !url.search && !url.hash) return value;
  } catch {
    // An invalid URL can still be preserved in the locked source for manual correction.
  }
  return undefined;
}

function withoutSourceLinks(content: string): string {
  return content
    .replace(/\[[^\r\n[\]]*\]\(\s*https?:\/\/\S*\)/giu, '')
    .replace(/https?:\/\/\S+/giu, '')
    .replace(/<>/gu, '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(
      (line) =>
        /[\p{L}\p{N}]/u.test(line) &&
        !/^[#>*\s-]*(?:原文|来源|参考(?:资料|文档|链接)?|需求(?:文档|链接)?|文档(?:链接)?|链接|source|reference|document|link)\s*[:：]?$/iu.test(
          line
        )
    )
    .join('\n');
}
