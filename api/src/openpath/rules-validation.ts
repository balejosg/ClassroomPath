import { cleanRuleValue, validateRuleValue } from '@openpath/shared/rules-validation';
import type {
  RuleType,
  RuleValidationCode,
  RuleValidationResult,
} from '@openpath/shared/rules-validation';

export { cleanRuleValue, validateRuleValue };
export type { RuleType, RuleValidationCode, RuleValidationResult };

export function isPathRuleType(type: RuleType): boolean {
  return type === 'blocked_path' || type === 'allowed_path';
}

export function cleanRuleValueForType(value: string, type: RuleType): string {
  return cleanRuleValue(value, isPathRuleType(type));
}
