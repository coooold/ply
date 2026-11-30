import { CircleCheck, CircleX } from 'lucide-react';
import { useId } from 'react';
import {
  validateRequirementQualityReview,
  validateTechnicalQualityReview,
} from '../api/plugins/requirement-quality';
import type { RequirementAnalysisCheckpoint } from '../api/plugins/schemas';

export function WorkbenchRequirementAcceptanceResult({
  report,
  technical = false,
}: {
  report: NonNullable<RequirementAnalysisCheckpoint['qualityReview']>;
  technical?: boolean;
}) {
  const titleId = useId();
  const { rules, result } = report;
  const byRule = new Map(result.checks.map((check) => [check.ruleIndex, check]));
  const valid = (technical ? validateTechnicalQualityReview : validateRequirementQualityReview)(
    rules,
    result
  );
  const passed = valid && result.checks.every((check) => check.passed);
  const passedCount = result.checks.filter((check) => check.passed).length;
  const average = valid
    ? Math.round(result.checks.reduce((sum, check) => sum + check.score, 0) / rules.length)
    : undefined;
  const ResultIcon = passed ? CircleCheck : CircleX;

  return (
    <section
      aria-labelledby={titleId}
      className="@container min-w-0 space-y-3 rounded-lg border border-border px-4 py-3"
    >
      <h4 id={titleId} className="text-lg font-semibold">
        验收结果
      </h4>
      <div className="grid min-w-0 items-start gap-4 @min-[20rem]:grid-cols-[minmax(0,1fr)_clamp(7rem,24%,13rem)]">
        <div role="region" aria-label="逐项验收结果" className="min-w-0">
          <ol className="list-outside list-decimal space-y-[11px] ps-5 @min-[20rem]:pt-1">
            {rules.map((rule, ruleIndex) => {
              const check = byRule.get(ruleIndex);
              if (!check) return null;
              const explanation = [check.evidence, check.suggestion]
                .map((text) =>
                  text
                    ?.trim()
                    .replace(/\s+/gu, ' ')
                    .replace(/[。；;]+$/u, '')
                )
                .filter(Boolean)
                .join('；');
              return (
                <li
                  key={ruleIndex}
                  value={ruleIndex + 1}
                  className="min-w-0 py-1 text-xs marker:text-foreground-muted marker:tabular-nums"
                >
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                    <div className="min-w-0 space-y-1">
                      <p title={rule} className="truncate font-medium">
                        {rule}
                      </p>
                      <p className="wrap-anywhere text-foreground-muted">{explanation}</p>
                    </div>
                    <span
                      className={
                        'text-right text-sm font-semibold whitespace-nowrap tabular-nums ' +
                        (check.passed ? 'text-foreground-success' : 'text-foreground-destructive')
                      }
                    >
                      <span>{check.score}/100</span>
                      <span className="sr-only">，{check.passed ? '通过' : '未通过'}</span>
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
        <aside
          aria-label="整体验收"
          className="min-w-0 space-y-2 rounded-md bg-background-secondary px-3 py-2 text-xs"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
            <h5 className="font-medium">整体验收</h5>
            <p
              className={
                'flex items-center gap-1 font-medium ' +
                (passed ? 'text-foreground-success' : 'text-foreground-destructive')
              }
            >
              <ResultIcon aria-hidden="true" className="size-3.5 shrink-0" />
              {passed ? '通过' : '未通过'}
            </p>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 tabular-nums">
            <p className="text-foreground-muted">
              {passedCount} / {rules.length} 项通过
            </p>
            {average !== undefined && <p className="font-medium">平均 {average} 分</p>}
          </div>
          <p className="wrap-anywhere whitespace-pre-wrap text-foreground-muted">
            {result.summary}
          </p>
        </aside>
      </div>
    </section>
  );
}
