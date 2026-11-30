import { legacyRequirementQualityGate } from './requirement-quality-defaults';
import type { RequirementQualityResult, TechnicalQualityResult } from './schemas';
import { defaultTechnicalQualityGate } from './technical-quality-defaults';

export const MAX_REQUIREMENT_QUALITY_RULES = 20;
export const MAX_REQUIREMENT_QUALITY_RULE_LENGTH = 500;

/** New workflows snapshot the current default; only old locks may need the original fallback. */
export function requirementQualityRules(setting?: string): string[] {
  return splitRules(setting, legacyRequirementQualityGate);
}

export function technicalQualityRules(setting?: string): string[] {
  return splitRules(setting, defaultTechnicalQualityGate);
}

function splitRules(setting: string | undefined, fallback: string): string[] {
  return (setting?.trim() || fallback)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function validateRequirementQualityReview(
  rules: readonly string[],
  result: RequirementQualityResult
): boolean {
  return (
    validateChecks(rules, result) &&
    (result.checks.some((check) => !check.passed) ||
      (!!result.goals?.length &&
        !!result.successCriteria?.length &&
        result.outOfScope !== undefined))
  );
}

export function validateTechnicalQualityReview(
  rules: readonly string[],
  result: TechnicalQualityResult
): boolean {
  return (
    validateChecks(rules, result) &&
    (result.checks.some((check) => !check.passed) ||
      (!!result.technical &&
        new Set(result.technical.interfaces.map(({ id }) => id)).size ===
          result.technical.interfaces.length))
  );
}

function validateChecks(
  rules: readonly string[],
  result: Pick<RequirementQualityResult, 'checks'>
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
  return true;
}
