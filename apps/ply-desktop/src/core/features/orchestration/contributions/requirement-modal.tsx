import { toBranchRef, type GitBranchRef } from '@ply/core/runtimes/git/api';
import { Button, Combobox, Dialog, Input, Label, Textarea, toast } from '@ply/ui/react/primitives';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useEffect, useId, useRef, useState } from 'react';
import {
  asAvailableProject,
  getProjectManagerStore,
  projectData,
  projectDisplayName,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { getGitRepositoryStore } from '@core/features/source-control/api/browser/stores/source-control-selectors';
import { ProjectBranchSelector } from '@core/features/source-control/contributions/browser/project-branch-selector';
import { useModalController } from '@core/manifests/browser/modal-api';
import { ConfirmButton } from '@core/primitives/keybindings/browser/confirm-button';
import { defineModal } from '@core/primitives/modals/react';
import { useCloseGuard } from '@core/primitives/modals/react/use-close-guard';
import { getOrchestrationClient, type OrchestrationClient } from '../api/client';
import { templateSchema } from '../api/plugins/graph';
import {
  DEFAULT_WORKBENCH_TEMPLATE_ID,
  initialRequirementAnalysisNode,
  isSimpleWorkbenchTemplate,
  isV2RequirementWorkbenchTemplate,
} from '../api/workbench-contract';
import { WorkbenchExecutionErrorDialog } from '../browser/workbench-execution-error-dialog';
import {
  REQUIREMENT_ANALYSIS_VERSION,
  REQUIREMENT_QUALITY_VERSION,
} from '../plugins/builtin/requirements/manifest';
import {
  useWorkbenchTemplates,
  workbenchRequirementsKey,
} from './browser/use-workbench-requirements';

type CreateInput = Parameters<OrchestrationClient['workbenchCreate']>[0];
type Preview = {
  input: Omit<CreateInput, 'id'>;
  projectLabels: ReadonlyMap<string, string>;
  templateLabel: string;
  simple: boolean;
  requirementV2: boolean;
  automaticAnalysis: boolean;
};
type Draft = {
  sourceBranch?: GitBranchRef;
  targetBranch?: string;
  modules?: string;
};

function sameBranch(a: GitBranchRef, b: GitBranchRef) {
  return (
    a.type === b.type &&
    a.branch === b.branch &&
    (a.type === 'local' || a.remote?.name === b.remote?.name)
  );
}

function branchTrigger(label: string) {
  return (
    <Combobox.Trigger
      aria-label={label}
      className="flex w-full min-w-0 items-center justify-between gap-2 rounded-lg bg-background-secondary px-2.5 py-2 text-sm outline-none hover:bg-background-2 focus-visible:outline-2 focus-visible:outline-border-primary"
    >
      <Combobox.Value placeholder="选择分支" />
      <ChevronDown className="size-4 shrink-0 text-foreground-muted" aria-hidden />
    </Combobox.Trigger>
  );
}

const fieldClass =
  'block w-full rounded-lg border-transparent bg-background-secondary px-2.5 py-2 text-sm';

const strategyOptions = [
  ['branch', '独立分支交付'],
  ['mainline', '合入主干交付'],
] as const;

const RequirementIntakeModal = observer(function RequirementIntakeModal({
  projectId,
}: {
  projectId?: string;
}) {
  const { complete } = useModalController('requirementIntake');
  const queries = useQueryClient();
  const config = useWorkbenchTemplates();
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    projectId ? { [projectId]: {} } : {}
  );
  const [requestedTemplate, setRequestedTemplate] = useState<CreateInput['template']>();
  const [content, setContent] = useState('');
  const [strategy, setStrategy] = useState<CreateInput['strategy']>('branch');
  const [preparing, setPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState<{ message: string }>();
  const [preview, setPreview] = useState<Preview>();
  const [creating, setCreating] = useState(false);
  const sourceHintId = useId();
  const request = useRef<AbortController | undefined>(undefined);
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const submission = useRef<CreateInput | undefined>(undefined);
  const createPending = useRef(false);
  const hasPreview = preview !== undefined;
  useCloseGuard(creating);
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = undefined;
    },
    []
  );
  useEffect(() => {
    if (hasPreview) previewTitle.current?.focus();
  }, [hasPreview]);

  const candidates = Array.from(getProjectManagerStore().projects.values()).flatMap((store) => {
    const project = projectData(store);
    if (!project) return [];
    const context = asAvailableProject(store);
    const git = context?.project.type === 'local' ? getGitRepositoryStore(project.id) : undefined;
    const defaultBranch =
      git?.defaultBranchRef ?? git?.branchRefs.find((ref) => ref.type === 'local');
    const blocked =
      project.type !== 'local'
        ? '仅支持本地 Git 仓库'
        : !context || context.host.liveAction.kind !== 'enabled'
          ? '项目当前不可用'
          : !project.repositoryWorkspaceId
            ? '普通目录不能参与工作流'
            : git?.loading
              ? '正在读取 Git 基线'
              : !git?.branches.length
                ? '未找到有提交的 Git 仓库'
                : undefined;
    const draft: Draft | undefined = Object.hasOwn(drafts, project.id)
      ? drafts[project.id]
      : undefined;
    const sourceBranch = draft?.sourceBranch ?? defaultBranch;
    const baseline = sourceBranch
      ? git?.branches.find((branch) => sameBranch(toBranchRef(branch), sourceBranch))?.oid
      : undefined;
    const defaultTarget = git?.branchRefs.find(
      (ref) => ref.type === 'local' && ref.branch === git.defaultBranchRef?.branch
    )?.branch;
    return [
      {
        id: project.id,
        label: projectDisplayName(store) ?? project.name,
        draft,
        blocked,
        sourceBranch,
        baseline,
        defaultTarget,
      },
    ];
  });
  const templates = config.data ?? [];
  const template = requestedTemplate
    ? templates.find(
        (item) => item.id === requestedTemplate.id && item.version === requestedTemplate.version
      )
    : (templates.find((item) => item.id === DEFAULT_WORKBENCH_TEMPLATE_ID) ?? templates[0]);
  const simple = template !== undefined && isSimpleWorkbenchTemplate(template.definition);
  const requirementV2 =
    template !== undefined && isV2RequirementWorkbenchTemplate(template.definition);
  const definition = requirementV2 ? templateSchema.safeParse(template?.definition) : undefined;
  const initialAnalysis = definition?.success
    ? initialRequirementAnalysisNode(definition.data)
    : undefined;
  const startRequirementAnalysis = initialAnalysis?.version === REQUIREMENT_QUALITY_VERSION;
  const automaticAnalysis = initialAnalysis?.version === REQUIREMENT_ANALYSIS_VERSION;
  const selected = candidates.filter((candidate) => candidate.draft !== undefined);
  const selectedBlocked = selected.find((candidate) => candidate.blocked);
  const disabledReason = !candidates.length
    ? '请先添加一个有提交记录的本地 Git 项目。'
    : !selected.length
      ? '请选择至少一个参与项目。'
      : selectedBlocked
        ? `${selectedBlocked.label}：${selectedBlocked.blocked}。`
        : selected.some((candidate) => !candidate.sourceBranch || !candidate.baseline)
          ? '请为所有参与项目选择已有提交的基线分支。'
          : !template && !config.isPending
            ? '请选择可用的工作流模板。'
            : undefined;
  const ready = Boolean(!preparing && !disabledReason && template && content.trim());

  function selectProject(id: string, value?: Draft) {
    setPrepareError(undefined);
    updateDraft(id, value);
  }

  function updateDraft(id: string, value?: Draft) {
    submission.current = undefined;
    setDrafts((existing) => {
      if (value) return { ...existing, [id]: value };
      return Object.fromEntries(Object.entries(existing).filter(([key]) => key !== id));
    });
  }

  function cancelPreparation() {
    request.current?.abort();
    request.current = undefined;
    setPreparing(false);
  }

  async function prepare() {
    if (!ready || !template || request.current) return;
    const projects = selected.flatMap(({ id, sourceBranch, baseline }) =>
      sourceBranch && baseline
        ? [{ projectId: id, sourceBranch, expectedBaselineCommit: baseline }]
        : []
    );
    if (projects.length !== selected.length) return;
    const controller = new AbortController();
    request.current = controller;
    setPreparing(true);
    setPrepareError(undefined);
    try {
      const client = await getOrchestrationClient();
      if (controller.signal.aborted) return;
      const generated = await client.workbenchPrepare(
        {
          content: requirementV2 ? content : content.trim(),
          projects,
          ...(simple
            ? { mode: 'simple' as const }
            : requirementV2
              ? { mode: 'requirement-v2' as const }
              : {}),
        },
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      const generatedByProject = new Map(
        generated.projects.map((project) => [project.projectId, project])
      );
      setPreview({
        simple,
        requirementV2,
        automaticAnalysis,
        projectLabels: new Map(selected.map(({ id, label }) => [id, label])),
        templateLabel: `${template.title} · v${template.version}`,
        input: {
          content: generated.content,
          title: generated.title,
          goal: generated.goal,
          projects: projects.map((project) => {
            const verified = generatedByProject.get(project.projectId);
            if (!verified) throw new Error('未生成所有参与项目的集成分支。');
            const targetBranch = selected.find(({ id }) => id === project.projectId)?.defaultTarget;
            return {
              ...project,
              integrationBranch: verified.integrationBranch,
              expectedBaselineCommit: verified.expectedBaselineCommit,
              ...(strategy === 'mainline' && targetBranch ? { targetBranch } : {}),
            };
          }),
          template: { id: template.id, version: template.version },
          strategy,
          ...(startRequirementAnalysis && { startRequirementAnalysis: true as const }),
        },
      });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setPrepareError({ message: cause instanceof Error ? cause.message : String(cause) });
      }
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setPreparing(false);
      }
    }
  }

  const missingTarget =
    preview?.input.strategy === 'mainline' &&
    preview.input.projects.some(
      ({ projectId, targetBranch }) => !(drafts[projectId]?.targetBranch ?? targetBranch)?.trim()
    );
  const missingMetadata =
    preview?.requirementV2 &&
    (!preview.input.title.trim() ||
      preview.input.projects.some(({ integrationBranch }) => !integrationBranch.trim()));

  function updatePreview(update: (input: Preview['input']) => Preview['input']) {
    submission.current = undefined;
    setPreview((current) => current && { ...current, input: update(current.input) });
  }

  async function create() {
    if (!preview || missingTarget || missingMetadata || createPending.current) return;
    createPending.current = true;
    setCreating(true);
    try {
      submission.current ??= {
        ...preview.input,
        title: preview.input.title.trim(),
        id: crypto.randomUUID(),
        projects: preview.input.projects.map((project) => {
          const draft = drafts[project.projectId];
          return {
            ...project,
            integrationBranch: project.integrationBranch.trim(),
            ...(preview.input.strategy === 'mainline'
              ? { targetBranch: (draft?.targetBranch ?? project.targetBranch)?.trim() }
              : {}),
            modules: [
              ...new Set(
                (draft?.modules ?? '')
                  .split(/\r?\n/)
                  .map((path) => path.trim())
                  .filter(Boolean)
              ),
            ],
          };
        }),
      };
      const created = await (await getOrchestrationClient()).workbenchCreate(submission.current);
      void queries.invalidateQueries({ queryKey: workbenchRequirementsKey });
      complete();
      toast.success(preview.simple ? '简化流程已创建' : '需求已新增', {
        description:
          preview.input.startRequirementAnalysis && created.status === 'not-started'
            ? '分析未启动。可在侧边栏的「进行中」打开需求，查看分析状态。'
            : '可在侧边栏的「进行中」查看。',
      });
    } catch (cause) {
      toast.error(preview.simple ? '创建简化流程失败' : '创建需求失败', {
        description: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      createPending.current = false;
      setCreating(false);
    }
  }

  if (preview) {
    return (
      <>
        <Dialog.Header showCloseButton={!creating}>
          <Dialog.Title ref={previewTitle} tabIndex={-1} className="outline-none">
            {preview.simple ? '简化流程预览' : '需求预览'}
          </Dialog.Title>
        </Dialog.Header>
        <Dialog.Body>
          <div className="flex flex-col gap-4">
            <dl className="grid gap-3 text-sm">
              <div className="grid gap-1">
                <dt className="text-foreground-muted">
                  {preview.simple ? '任务名称' : '需求名称'}
                </dt>
                <dd className="font-medium break-words">
                  {preview.requirementV2 ? (
                    <Input
                      aria-label="需求名称"
                      className={fieldClass}
                      maxLength={255}
                      value={preview.input.title}
                      disabled={creating}
                      onChange={(event) => {
                        const title = event.currentTarget.value;
                        updatePreview((input) => ({ ...input, title }));
                      }}
                    />
                  ) : (
                    preview.input.title
                  )}
                </dd>
              </div>
              {preview.requirementV2 && (
                <div className="grid min-w-0 gap-1">
                  <dt className="text-foreground-muted">原始需求输入</dt>
                  <dd className="max-h-36 overflow-auto break-all whitespace-pre-wrap">
                    {preview.input.content}
                  </dd>
                  <dd className="text-xs text-foreground-muted">
                    保存时保留原文。
                    {preview.input.startRequirementAnalysis
                      ? '创建后将原文交给 Agent 生成需求首稿。'
                      : preview.automaticAnalysis
                        ? '确认创建后，需求分析将自动生成首稿。'
                        : '创建后可前往需求详情查看分析状态。'}
                  </dd>
                </div>
              )}
              <div className="grid gap-1">
                <dt className="text-foreground-muted">
                  {preview.simple ? '开发目标' : '需求目标简述'}
                </dt>
                <dd className="break-words whitespace-pre-wrap">{preview.input.goal}</dd>
              </div>
            </dl>
            <fieldset disabled={creating} className="flex min-w-0 flex-col gap-4">
              <legend className="mb-2 text-sm font-medium">参与项目</legend>
              {preview.input.projects.map(
                ({
                  projectId,
                  sourceBranch,
                  expectedBaselineCommit,
                  integrationBranch,
                  targetBranch,
                }) => {
                  const draft = drafts[projectId];
                  const label = preview.projectLabels.get(projectId) ?? projectId;
                  const branchLabel =
                    sourceBranch.type === 'remote' && sourceBranch.remote
                      ? `${sourceBranch.remote.name}/${sourceBranch.branch}`
                      : sourceBranch.branch;
                  return (
                    <div className="grid min-w-0 gap-2" key={projectId}>
                      <h3 className="text-sm">{label}</h3>
                      <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                        <dt className="text-foreground-muted">基线分支</dt>
                        <dd className="break-all">
                          <code>{branchLabel}</code>
                          {expectedBaselineCommit && (
                            <code className="ml-2 text-foreground-muted">
                              {expectedBaselineCommit.slice(0, 12)}
                            </code>
                          )}
                        </dd>
                        <dt className="text-foreground-muted">
                          {preview.simple ? '集成分支' : '需求集成分支'}
                        </dt>
                        <dd className="break-all">
                          {preview.requirementV2 ? (
                            <Input
                              aria-label={label + '的需求集成分支'}
                              className={fieldClass}
                              maxLength={255}
                              value={integrationBranch}
                              onChange={(event) => {
                                const branch = event.currentTarget.value;
                                updatePreview((input) => ({
                                  ...input,
                                  projects: input.projects.map((project) =>
                                    project.projectId === projectId
                                      ? { ...project, integrationBranch: branch }
                                      : project
                                  ),
                                }));
                              }}
                            />
                          ) : (
                            <code>{integrationBranch}</code>
                          )}
                        </dd>
                      </dl>
                      {preview.input.strategy === 'mainline' && (
                        <label className="grid gap-1 text-sm">
                          主干目标分支
                          <Input
                            bare
                            aria-label={`${label}的主干目标分支`}
                            className={fieldClass}
                            value={draft?.targetBranch ?? targetBranch ?? ''}
                            placeholder="例如 main"
                            onChange={(event) =>
                              updateDraft(projectId, { ...draft, targetBranch: event.target.value })
                            }
                          />
                        </label>
                      )}
                      <label className="grid gap-1 text-sm">
                        服务模块目录（每行一个，可选）
                        <Textarea
                          aria-label={`${label}的服务模块目录`}
                          className={fieldClass}
                          rows={2}
                          value={draft?.modules ?? ''}
                          placeholder="例如 services/orders"
                          onChange={(event) =>
                            updateDraft(projectId, { ...draft, modules: event.target.value })
                          }
                        />
                      </label>
                    </div>
                  );
                }
              )}
            </fieldset>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-foreground-muted">交付策略</dt>
              <dd>{strategyOptions.find(([value]) => value === preview.input.strategy)?.[1]}</dd>
              <dt className="text-foreground-muted">工作流模板</dt>
              <dd>{preview.templateLabel}</dd>
            </dl>
            {missingTarget && (
              <p role="status" className="text-xs text-foreground-muted">
                请为所有参与项目填写主干目标分支。
              </p>
            )}
          </div>
        </Dialog.Body>
        <Dialog.Footer>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="border-transparent"
            disabled={creating}
            onClick={() => {
              submission.current = undefined;
              setPreview(undefined);
            }}
          >
            返回修改
          </Button>
          <ConfirmButton
            variant="primary"
            size="sm"
            disabled={creating || missingTarget || missingMetadata}
            onClick={() => void create()}
          >
            {creating
              ? '创建中…'
              : preview.input.startRequirementAnalysis
                ? '创建并发送给 Agent 分析'
                : '确认创建'}
          </ConfirmButton>
        </Dialog.Footer>
      </>
    );
  }

  return (
    <>
      <Dialog.Header>
        <Dialog.Title>{simple ? '新建简化流程' : '新增需求'}</Dialog.Title>
      </Dialog.Header>
      <Dialog.Body>
        <fieldset disabled={preparing} className="flex min-w-0 flex-col gap-4">
          <label className="grid gap-1 text-sm">
            {simple ? '开发目标' : '需求内容'}
            <Textarea
              autoFocus
              aria-describedby={requirementV2 ? sourceHintId : undefined}
              rows={4}
              className={fieldClass}
              value={content}
              maxLength={128_000}
              onChange={(event) => {
                setContent(event.target.value);
                setPrepareError(undefined);
              }}
              placeholder={
                simple
                  ? '填写这次要完成的改动，首行作为任务名称'
                  : '填写需求思路，或粘贴完整的需求文档链接'
              }
            />
          </label>
          {requirementV2 && (
            <p id={sourceHintId} className="-mt-2 text-xs text-foreground-muted">
              可读取无需登录的公开文档链接；需要登录或无法访问的文档，请粘贴正文。
            </p>
          )}
          <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="mb-2 text-sm font-medium">参与项目</legend>
            {candidates.map(({ id, label, draft, blocked, sourceBranch, baseline }) => (
              <div className="grid min-w-0 gap-2" key={id}>
                <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={draft !== undefined}
                    disabled={Boolean(blocked && !draft)}
                    onChange={(event) => selectProject(id, event.target.checked ? {} : undefined)}
                  />
                  <span>{label}</span>
                  {blocked && <span className="text-xs text-foreground-muted">{blocked}</span>}
                </label>
                {draft && !blocked && (
                  <div className="grid min-w-0 gap-2 pl-5">
                    <div className="grid gap-1">
                      <Label>基线分支</Label>
                      <ProjectBranchSelector
                        projectId={id}
                        value={sourceBranch}
                        onValueChange={(branch) =>
                          selectProject(id, { ...draft, sourceBranch: branch })
                        }
                        trigger={branchTrigger(`${label}的基线分支`)}
                        showRemoteSelectorFooter
                      />
                      {baseline && (
                        <p className="text-xs text-foreground-muted">
                          基线提交：<code>{baseline.slice(0, 12)}</code>
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </fieldset>
          <fieldset className="min-w-0">
            <legend className="mb-2 text-sm font-medium">交付策略</legend>
            <div className="flex flex-wrap gap-2">
              {strategyOptions.map(([value, text]) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={strategy === value ? 'primary' : 'ghost'}
                  className="border-transparent"
                  aria-pressed={strategy === value}
                  onClick={() => {
                    setStrategy(value);
                    setPrepareError(undefined);
                  }}
                >
                  {text}
                </Button>
              ))}
            </div>
          </fieldset>
          <fieldset className="min-w-0">
            <legend className="mb-2 text-sm font-medium">工作流模板</legend>
            <div className="flex flex-wrap gap-2">
              {templates.map(({ id, version, title: label }) => (
                <Button
                  key={id}
                  type="button"
                  size="sm"
                  variant={template?.id === id ? 'primary' : 'ghost'}
                  className="border-transparent"
                  aria-pressed={template?.id === id}
                  onClick={() => {
                    setRequestedTemplate({ id, version });
                    setPrepareError(undefined);
                  }}
                >
                  {label} · v{version}
                </Button>
              ))}
            </div>
            {config.isPending && (
              <p role="status" className="text-xs text-foreground-muted">
                正在读取全局模板…
              </p>
            )}
            {config.error && (
              <div role="alert" className="text-sm">
                {config.error.message}{' '}
                <Button size="sm" variant="ghost" onClick={() => void config.refetch()}>
                  重试
                </Button>
              </div>
            )}
          </fieldset>
          <p className="text-xs text-foreground-muted">
            {simple
              ? '跳过需求分析，直接进入开发、测试和归档。确认预览前不会创建任务或工作树。'
              : requirementV2
                ? '提交后，只读 Agent 会生成需求名称、目标简述和集成分支。' +
                  (automaticAnalysis ? '确认创建后，自动生成首份需求文档。' : '')
                : '提交后，Agent 会生成需求名称、目标简述和集成分支。确认预览前不会创建需求或工作树。'}
          </p>
        </fieldset>
        {preparing && (
          <p role="status" className="mt-2 text-xs text-foreground-muted">
            {simple ? '正在校验 Git 基线并生成集成分支…' : 'Agent 正在整理需求内容…'}
          </p>
        )}
        {disabledReason && (
          <p role="status" className="mt-2 text-xs text-foreground-muted">
            {disabledReason}
          </p>
        )}
      </Dialog.Body>
      <Dialog.Footer>
        {preparing && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="border-transparent"
            onClick={cancelPreparation}
          >
            取消生成
          </Button>
        )}
        <ConfirmButton
          variant="primary"
          size="sm"
          disabled={!ready}
          title={disabledReason}
          onClick={() => void prepare()}
        >
          {preparing ? '生成预览中…' : simple ? '预览流程' : '提交需求'}
        </ConfirmButton>
      </Dialog.Footer>
      {prepareError && (
        <WorkbenchExecutionErrorDialog
          failure={prepareError}
          dismiss={() => setPrepareError(undefined)}
        />
      )}
    </>
  );
});

export const requirementIntakeModal = defineModal<void>()({
  id: 'requirementIntake',
  component: RequirementIntakeModal,
  ignoreOutsidePressAfterWindowBlur: true,
});
