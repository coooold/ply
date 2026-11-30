import { Button } from '@ply/ui/react/primitives';
import type { getDocumentWorkflow } from '../api/plugins/document-workflow';
import type { Json, Ref } from '../api/plugins/protocol';
import {
  archiveSchema,
  deliveryInspectionSchema,
  deliveryReportSchema,
  REQUIREMENT_QUALITY_PROOF_KIND,
  requirementQualityProofSchema,
  TECHNICAL_QUALITY_PROOF_KIND,
  technicalQualityProofSchema,
} from '../api/plugins/schemas';
import {
  refKey,
  type OwnerDecision,
  type StoredArtifact,
  type WorkflowDelivery,
} from '../api/workflow-state';
import { workbenchMarkdownBody, WorkbenchMarkdown } from './workbench-markdown';
import { WorkbenchRequirementAcceptanceResult } from './workbench-requirement-acceptance-result';

export type ArtifactIndex = ReadonlyMap<string, StoredArtifact>;
export type WorkbenchDocumentTarget = { id: string; tabId: string };
export type WorkbenchDocumentNavigation = {
  anchorId: (deliveryId: string, ref: Ref) => string;
  target: (ref: Ref) => WorkbenchDocumentTarget | undefined;
  open: (target: WorkbenchDocumentTarget) => void;
};

const labels: Record<string, string> = {
  'requirement.brief': '原始目标',
  'requirement.doc': '需求文档',
  'technical.doc': '技术方案',
  'technical.interfaces': '接口约定',
  'test.plan': '测试方案',
  'development.plan': '开发计划',
  'repo.commit': '单仓提交',
  'candidate.set': '候选清单',
  'test.report': '验证报告',
  'delivery.report': '交付报告',
  'candidate.review': '需求级审查',
  'manual.acceptance': '人工验收',
  'delivery.archive': '归档报告',
  title: '名称',
  goals: '目标',
  goal: '目标',
  successCriteria: '成功条件',
  outOfScope: '范围之外',
  questions: '待负责人确认的问题',
  summary: '说明',
  modules: '模块',
  interfaces: '接口约定',
  repositoryId: '仓库',
  repositoryIds: '仓库范围',
  path: '路径',
  description: '描述',
  contract: '接口',
  scenarios: '场景',
  scope: '范围',
  method: '验证方式',
  steps: '步骤',
  expected: '预期结果',
  taskIds: '相关任务',
  milestones: '里程碑',
  acceptance: '验收标准',
  tasks: '开发任务',
  modulePaths: '模块路径',
  dependencies: '前置任务',
  taskId: '任务',
  gate: '放行条件',
  consumes: '采用的任务交付',
  consumesInterfaces: '采用接口约定',
  candidates: '候选版本',
  candidate: '候选版本',
  commit: '提交',
  verification: '验证',
  findings: '审查发现',
  severity: '级别',
  message: '说明',
  results: '实测结果',
  scenarioId: '场景',
  status: '状态',
  detail: '详细说明',
  baselineCommit: '基线提交',
};

const values: Record<string, string> = {
  automatic: '自动验证',
  manual: '人工验证',
  repository: '单仓',
  bundle: '组合',
  checked: '验证通过',
  accepted: '已签收',
  blocker: '阻塞项',
  note: '备注',
  pass: '通过',
  fail: '失败',
  blocked: '阻塞',
  retained: '已保留签收版本',
  merged: '已核对实际合入',
  pending: '待核对',
  missing: '未找到签收版本',
};

const markdownArtifactKinds = new Set([
  'requirement.doc',
  'technical.doc',
  'test.plan',
  'development.plan',
]);

export function workbenchArtifactMarkdown(ref: Ref, value?: Json) {
  return markdownArtifactKinds.has(ref.kind) ? workbenchMarkdownBody(value) : undefined;
}

function known(table: Record<string, string>, key: string) {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

export function evidenceRefLabel(ref: Ref) {
  return `${known(labels, ref.kind) ?? ref.kind} · ${ref.id} @ ${ref.revision}`;
}

export function WorkbenchRef({ ref }: { ref: Ref }) {
  return (
    <code className="text-xs break-all" title={ref.kind + '@' + ref.schemaVersion}>
      {evidenceRefLabel(ref)}
    </code>
  );
}

function isRef(value: Json): value is Ref {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.kind === 'string' &&
    typeof value.schemaVersion === 'number' &&
    typeof value.id === 'string' &&
    typeof value.revision === 'string'
  );
}

function printable(value: Json) {
  return value !== null && value !== '' && (!Array.isArray(value) || value.length > 0);
}

function EvidenceValue({
  value,
  projectNames,
}: {
  value: Json;
  projectNames: ReadonlyMap<string, string>;
}) {
  if (typeof value === 'string') {
    return (
      <span className="break-words whitespace-pre-wrap">
        {projectNames.get(value) ?? known(values, value) ?? value}
      </span>
    );
  }
  if (value === null || typeof value !== 'object') {
    return <span>{typeof value === 'boolean' ? (value ? '是' : '否') : String(value ?? '—')}</span>;
  }
  if (isRef(value)) return <WorkbenchRef ref={value} />;
  if (Array.isArray(value)) {
    return (
      <ul className="list-disc space-y-1 pl-5">
        {value.map((item, index) => (
          <li key={index}>
            <EvidenceValue value={item} projectNames={projectNames} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <dl className="space-y-1">
      {Object.entries(value)
        .filter(([, item]) => printable(item))
        .map(([key, item]) => (
          <div key={key}>
            <dt className="text-xs text-foreground-muted">{known(labels, key) ?? key}</dt>
            <dd>
              <EvidenceValue value={item} projectNames={projectNames} />
            </dd>
          </div>
        ))}
    </dl>
  );
}

function downloadMarkdown(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function downloadWorkbenchReport(content: string) {
  downloadMarkdown(content, '需求归档报告.md');
}

export function WorkbenchEvidence({
  value,
  projectNames,
  artifactRef,
}: {
  value: Json;
  projectNames: ReadonlyMap<string, string>;
  artifactRef?: Ref;
}) {
  const markdown = artifactRef && workbenchArtifactMarkdown(artifactRef, value);
  if (markdown && value && typeof value === 'object' && !Array.isArray(value)) {
    const fields = Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'markdown'));
    return (
      <div className="space-y-2">
        <WorkbenchMarkdown content={markdown} />
        {Object.keys(fields).length > 0 && (
          <div className="space-y-1">
            <p className="font-medium">流程使用的结构化信息</p>
            <EvidenceValue value={fields} projectNames={projectNames} />
          </div>
        )}
      </div>
    );
  }
  const archive = archiveSchema.safeParse(value);
  const inspection = deliveryInspectionSchema.safeParse(value);
  if (archive.success || inspection.success) {
    const repositories = archive.data?.repositories ?? inspection.data?.repositories ?? [];
    const partial =
      repositories.some((entry) => entry.status === 'merged') &&
      repositories.some((entry) => entry.status !== 'merged');
    return (
      <div className="space-y-2">
        {partial && <p role="status">部分已合入</p>}
        <ul className="space-y-2">
          {repositories.map((repository) => (
            <li className="space-y-1" key={repository.repositoryId}>
              <p>
                <strong>
                  {projectNames.get(repository.repositoryId) ?? repository.repositoryId}
                </strong>{' '}
                · {values[repository.status]}
              </p>
              <p>
                签收提交 <code className="break-all">{repository.signedCommit}</code>
              </p>
              {repository.actualCommit && (
                <p>
                  实际合入 <code className="break-all">{repository.actualCommit}</code>
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return <EvidenceValue value={value} projectNames={projectNames} />;
}

export function workbenchDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('zh-CN', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date)
    : value;
}

export function WorkbenchDeliveryEvidence({
  delivery,
  decisions,
  artifacts,
  projectNames,
  selected,
  documents,
  documentWorkflow,
}: {
  delivery: WorkflowDelivery;
  decisions: OwnerDecision[];
  artifacts: ArtifactIndex;
  projectNames: ReadonlyMap<string, string>;
  selected: boolean;
  documents: WorkbenchDocumentNavigation;
  documentWorkflow?: ReturnType<typeof getDocumentWorkflow>;
}) {
  const inputs = Object.values(delivery.inputs).flat();
  const outputs = [
    ...new Map(
      Object.values(delivery.outputs)
        .flat()
        .filter((ref) => ref.kind !== documentWorkflow?.qualityKind)
        .map((ref) => [refKey(ref), ref])
    ).values(),
  ];
  const proofRef = delivery.outputs.quality?.[0];
  const proofValue =
    proofRef?.schemaVersion === 1 && proofRef.kind === documentWorkflow?.qualityKind
      ? artifacts.get(refKey(proofRef))?.value
      : undefined;
  const proof =
    proofRef?.kind === REQUIREMENT_QUALITY_PROOF_KIND
      ? requirementQualityProofSchema.safeParse(proofValue).data
      : proofRef?.kind === TECHNICAL_QUALITY_PROOF_KIND
        ? technicalQualityProofSchema.safeParse(proofValue).data
        : undefined;
  const report = artifacts.get(refKey(delivery.report))?.value;
  const structured = deliveryReportSchema.safeParse(report);
  return (
    <article
      className="space-y-2 rounded-md bg-background-secondary/30 p-3 text-sm"
      aria-label={selected ? '当前交付' : '历史交付'}
    >
      <div className="flex flex-wrap gap-2">
        <strong>{selected ? '当前交付' : '历史交付'}</strong>
        <span>{delivery.check === 'pass' ? '验证通过' : '需要返工'}</span>
        <time className="text-foreground-muted" dateTime={delivery.createdAt}>
          {workbenchDate(delivery.createdAt)}
        </time>
      </div>
      <p className="text-xs break-all text-foreground-muted">
        交付版本 <code>{delivery.id}</code>
      </p>
      {delivery.candidate && (
        <p>
          候选版本：
          <WorkbenchRef ref={delivery.candidate} />
        </p>
      )}
      {inputs.length > 0 && (
        <div>
          <p className="text-xs text-foreground-muted">依据的输入版本</p>
          <ul>
            {inputs.map((ref, index) => {
              const target = documents.target(ref);
              return (
                <li key={index}>
                  {target ? (
                    <a
                      className="underline underline-offset-2"
                      href={`#${encodeURIComponent(target.id)}`}
                      onClick={(event) => {
                        event.preventDefault();
                        documents.open(target);
                      }}
                    >
                      <WorkbenchRef ref={ref} />
                    </a>
                  ) : (
                    <WorkbenchRef ref={ref} />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <p className="text-xs text-foreground-muted">
        验证报告 <WorkbenchRef ref={delivery.report} />
      </p>
      {structured.success ? (
        <div className="space-y-1">
          <p className="break-words whitespace-pre-wrap">{structured.data.summary}</p>
          <WorkbenchEvidence
            value={{
              verification: structured.data.verification,
              questions: structured.data.questions,
            }}
            projectNames={projectNames}
          />
        </div>
      ) : (
        report !== undefined && <WorkbenchEvidence value={report} projectNames={projectNames} />
      )}
      {outputs.map((ref) => {
        const artifact = artifacts.get(refKey(ref));
        const markdown = workbenchArtifactMarkdown(ref, artifact?.value);
        // A historical link must show the score for this exact document, never the latest draft.
        const review = proof && refKey(proof.document) === refKey(ref) ? proof : undefined;
        return (
          <section
            key={refKey(ref)}
            id={markdown ? documents.anchorId(delivery.id, ref) : undefined}
            tabIndex={markdown ? -1 : undefined}
            aria-label={markdown ? evidenceRefLabel(ref) : undefined}
            className="space-y-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              <h5 className="font-medium">
                <WorkbenchRef ref={ref} />
              </h5>
              {markdown && (
                <Button
                  type="button"
                  size="xs"
                  onClick={() =>
                    downloadMarkdown(
                      markdown,
                      `${ref.kind === documentWorkflow?.documentKind ? documentWorkflow.documentLabel : labels[ref.kind]}.md`
                    )
                  }
                >
                  下载 .md
                </Button>
              )}
            </div>
            {review && (
              <WorkbenchRequirementAcceptanceResult
                report={review}
                technical={ref.kind === 'technical.doc'}
              />
            )}
            {artifact &&
              (documentWorkflow?.qualityKind &&
              ref.kind === documentWorkflow.documentKind &&
              markdown ? (
                <WorkbenchMarkdown content={markdown} focusable />
              ) : (
                <WorkbenchEvidence
                  value={artifact.value}
                  projectNames={projectNames}
                  artifactRef={ref}
                />
              ))}
          </section>
        );
      })}
      {decisions.map((decision, index) => (
        <div key={index} className="space-y-1">
          <p>
            <strong>{decision.kind === 'accepted' ? '负责人已签收' : '负责人已退回'}</strong> ·{' '}
            {decision.ownerId} · {workbenchDate(decision.createdAt)}
          </p>
          {decision.note && <p className="whitespace-pre-wrap">{decision.note}</p>}
        </div>
      ))}
    </article>
  );
}
