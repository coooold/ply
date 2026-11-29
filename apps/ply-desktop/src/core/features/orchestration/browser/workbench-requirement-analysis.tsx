import { Button, Textarea } from '@ply/ui/react/primitives';
import { useDeferredValue, useState } from 'react';
import type { Json } from '../api/plugins/protocol';
import {
  hasUnappliedRequirementClarifications,
  requirementAnalysisFormSchema,
  type RequirementAnalysisCheckpoint,
} from '../api/plugins/schemas';
import { WorkbenchMarkdown } from './workbench-markdown';
import { WorkbenchField, WorkbenchTextarea } from './workbench-plan-editor';

export function WorkbenchRequirementDraft({
  markdown,
  sourceMaterial,
}: {
  markdown: string;
  sourceMaterial?: boolean;
}) {
  return (
    <section aria-label="需求文档草稿" className="min-w-0 space-y-1">
      <p className="text-xs text-foreground-muted">
        {sourceMaterial ? '根据已提供资料整理 · 尚未验收' : '需求文档草稿 · 尚未验收'}
      </p>
      <WorkbenchMarkdown content={markdown} />
    </section>
  );
}

export function WorkbenchRequirementAnalysis({
  analysis,
  busy,
  onSubmit,
}: {
  analysis?: RequirementAnalysisCheckpoint;
  busy: boolean;
  onSubmit: (value: Json) => Promise<boolean>;
}) {
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [markdown, setMarkdown] = useState(analysis?.suggestion?.markdown ?? '');
  const [criteria, setCriteria] = useState(analysis?.suggestion?.successCriteria.join('\n') ?? '');
  const [supplement, setSupplement] = useState('');
  const preview = useDeferredValue(markdown);
  if (!analysis) return <p role="alert">无法读取本轮需求分析。请重新读取工作流后重试。</p>;

  const questions = analysis.clarificationQuestions ?? [];
  const asking = questions.length > 0;
  const draft = analysis.suggestion;
  const sourceMaterial = analysis.sourceMaterialDraft === true;
  const showEditor = !!draft || (!analysis.canRevise && !asking);
  const needsUpdatedDraft = hasUnappliedRequirementClarifications(analysis);
  const showCriteria = !asking && !needsUpdatedDraft;
  const edited = showEditor && markdown !== (draft?.markdown ?? '');
  const criteriaEdited = showCriteria && criteria !== (draft?.successCriteria.join('\n') ?? '');
  const successCriteria = criteriaEdited
    ? criteria
        .split('\n')
        .map((item) => item.trim())
        .filter(Boolean)
    : (draft?.successCriteria ?? []);
  const canRetry =
    (!draft || sourceMaterial || needsUpdatedDraft) &&
    analysis.canRevise &&
    !!analysis.draftError &&
    !asking;
  const response = requirementAnalysisFormSchema.safeParse(
    asking
      ? {
          kind: 'clarify',
          answers: questions.map((_, index) => (answers[index] ?? '').trim()),
          ...(edited && { markdown }),
        }
      : {
          kind: 'submit',
          markdown,
          successCriteria,
        }
  );
  const retry = requirementAnalysisFormSchema.safeParse({
    kind: 'retry',
    ...(edited && { markdown }),
  });
  const save = requirementAnalysisFormSchema.safeParse({
    kind: 'save',
    markdown,
    ...(criteriaEdited && { successCriteria }),
  });
  const hasChanges = edited || criteriaEdited;
  const supplementalClarification = requirementAnalysisFormSchema.safeParse({
    kind: 'revise',
    feedback: supplement.trim(),
    ...(edited && { markdown }),
    ...(criteriaEdited && { successCriteria }),
  });

  return (
    <div className="min-w-0 space-y-4">
      {analysis.draftError && (
        <p role="alert" className="text-sm wrap-anywhere whitespace-pre-wrap">
          {analysis.draftError}
        </p>
      )}
      {(showEditor || asking) && (
        <form
          aria-label={asking ? '需求澄清' : '编辑需求草稿'}
          className="min-w-0"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && !needsUpdatedDraft && response.success) void onSubmit(response.data);
          }}
        >
          <fieldset className="min-w-0 space-y-3 p-0" disabled={busy}>
            {showEditor && (
              <>
                {preview.trim() && (
                  <WorkbenchRequirementDraft markdown={preview} sourceMaterial={sourceMaterial} />
                )}
                <WorkbenchField title="Markdown 正文">
                  <Textarea
                    className="w-full border-transparent bg-background-secondary font-mono"
                    rows={7}
                    maxLength={128_000}
                    value={markdown}
                    onChange={(event) => setMarkdown(event.currentTarget.value)}
                    required
                  />
                </WorkbenchField>
                {showCriteria && (
                  <WorkbenchField title="验收标准（每行一项）">
                    <WorkbenchTextarea value={criteria} onChange={setCriteria} required />
                  </WorkbenchField>
                )}
              </>
            )}
            {asking && (
              <section aria-label="澄清问题" className="space-y-2 wrap-anywhere">
                {analysis.answers?.length ? (
                  <dl aria-label="已提交的回答" className="space-y-2 text-sm">
                    {analysis.answers.map(({ question, answer }) => (
                      <div key={question}>
                        <dt className="font-medium">{question}</dt>
                        <dd className="whitespace-pre-wrap text-foreground-muted">{answer}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
                <p className="text-sm font-medium">需要你澄清的问题</p>
                {questions.map((question, index) => (
                  <WorkbenchField key={question} title={`${index + 1}. ${question}`}>
                    <WorkbenchTextarea
                      value={answers[index] ?? ''}
                      onChange={(answer) =>
                        setAnswers((current) => ({ ...current, [index]: answer }))
                      }
                      maxLength={12_000}
                      required
                    />
                  </WorkbenchField>
                ))}
              </section>
            )}
            {!asking && draft && analysis.canRevise && !needsUpdatedDraft && (
              <div className="space-y-2">
                <WorkbenchField title="补充澄清">
                  <WorkbenchTextarea
                    value={supplement}
                    onChange={setSupplement}
                    maxLength={12_000}
                    placeholder="补充此前未明确的需求信息"
                  />
                </WorkbenchField>
                <Button
                  size="sm"
                  type="button"
                  disabled={!supplementalClarification.success}
                  onClick={() => {
                    if (!busy && supplementalClarification.success)
                      void onSubmit(supplementalClarification.data);
                  }}
                >
                  发送澄清
                </Button>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {!needsUpdatedDraft && (
                <Button size="sm" variant="primary" type="submit" disabled={!response.success}>
                  {asking ? '提交回答并继续' : '开始验收'}
                </Button>
              )}
              {draft && (
                <Button
                  size="sm"
                  type="button"
                  disabled={!hasChanges || !save.success}
                  onClick={() => {
                    if (!busy && hasChanges && save.success) void onSubmit(save.data);
                  }}
                >
                  保存修改
                </Button>
              )}
            </div>
          </fieldset>
        </form>
      )}
      {canRetry && (
        <Button
          size="sm"
          disabled={busy || !retry.success}
          onClick={() => {
            if (!busy && retry.success) void onSubmit(retry.data);
          }}
        >
          重新生成草稿
        </Button>
      )}
    </div>
  );
}
