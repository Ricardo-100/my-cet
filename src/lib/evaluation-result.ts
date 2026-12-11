import type { EvaluateResult } from './types';

export function isEvaluateResult(value: unknown): value is EvaluateResult {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Record<string, unknown>;
  const validScore = (score: unknown) => typeof score === 'number' &&
    Number.isInteger(score) && score >= 0 && score <= 100;
  return validScore(result.score) &&
    validScore(result.accuracy) &&
    validScore(result.fluency) &&
    typeof result.feedback === 'string' &&
    result.feedback.trim().length > 0 &&
    result.feedback.length <= 2000 &&
    typeof result.reference === 'string' &&
    result.reference.length <= 4000 &&
    (result.vocab === undefined || (
      Array.isArray(result.vocab) &&
      result.vocab.length <= 20 &&
      result.vocab.every((item) => typeof item === 'string' && item.length <= 100)
    )) &&
    (result.source === undefined || result.source === 'exact' || result.source === 'local' || result.source === 'ai') &&
    (typeof result.aiPending === 'undefined' || typeof result.aiPending === 'boolean');
}
