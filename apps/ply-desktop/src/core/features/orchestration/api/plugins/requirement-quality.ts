import { legacyRequirementQualityGate } from './requirement-quality-defaults';
import type { RequirementQualityResult } from './schemas';

export const MAX_REQUIREMENT_QUALITY_RULES = 20;
export const MAX_REQUIREMENT_QUALITY_RULE_LENGTH = 500;

/** New workflows snapshot the current default; only old locks may need the original fallback. */
export function requirementQualityRules(setting?: string): string[] {
  return (setting?.trim() || legacyRequirementQualityGate)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function validateRequirementQualityReview(
  rules: readonly string[],
  result: RequirementQualityResult
): boolean {
  if (!rules.length || result.checks.length !== rules.length) return false;
  const seen = new Set<number>();
  for (const check of result.checks) {
    if (
      !Number.isInteger(check.ruleIndex) ||
      check.ruleIndex < 0 ||
      check.ruleIndex >= rules.length ||
      seen.has(check.ruleIndex) ||
      !check.evidence.trim() ||
      (!check.passed && !check.suggestion?.trim())
    ) {
      return false;
    }
    seen.add(check.ruleIndex);
  }
  return (
    result.checks.some((check) => !check.passed) ||
    (!!result.goals?.length && !!result.successCriteria?.length && result.outOfScope !== undefined)
  );
}
