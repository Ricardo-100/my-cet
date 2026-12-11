import type { Direction, EvaluateResult } from './types';

export interface LocalEvaluationInput {
  direction: Direction;
  sourceText: string;
  userTranslation: string;
  referenceTranslation: string;
  vocab?: string[];
}

export function normalizeForExactComparison(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function normalizeForSimilarity(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

function bigramDice(left: string, right: string): number {
  if (!left || !right) return left === right ? 1 : 0;
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return left[0] === right[0] ? 1 : 0;

  const counts = new Map<string, number>();
  for (let index = 0; index < left.length - 1; index++) {
    const gram = left.slice(index, index + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }

  let matches = 0;
  for (let index = 0; index < right.length - 1; index++) {
    const gram = right.slice(index, index + 2);
    const count = counts.get(gram) ?? 0;
    if (count > 0) {
      matches++;
      counts.set(gram, count - 1);
    }
  }

  return (2 * matches) / (left.length + right.length - 2);
}

function tokenDice(left: string, right: string): number {
  const tokenize = (value: string) => value.match(/[a-z0-9]+/g) ?? [];
  const leftTokens = tokenize(left);
  const rightTokens = tokenize(right);
  if (!leftTokens.length || !rightTokens.length) return leftTokens.length === rightTokens.length ? 1 : 0;

  const counts = new Map<string, number>();
  for (const token of leftTokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  let matches = 0;
  for (const token of rightTokens) {
    const count = counts.get(token) ?? 0;
    if (count > 0) {
      matches++;
      counts.set(token, count - 1);
    }
  }
  return (2 * matches) / (leftTokens.length + rightTokens.length);
}

function lengthRatio(left: string, right: string): number {
  if (!left.length || !right.length) return left.length === right.length ? 1 : 0;
  return Math.min(left.length, right.length) / Math.max(left.length, right.length);
}

function hasExpectedScript(value: string, direction: Direction): boolean {
  return direction === 'en-zh' ? /\p{Script=Han}/u.test(value) : /[a-z]/i.test(value);
}

function numbersIn(value: string): Set<string> {
  return new Set(value.match(/\d+(?:[.,]\d+)?/g) ?? []);
}

function hasNegation(value: string, direction: Direction): boolean {
  return direction === 'en-zh'
    ? /不|没|无|非|未|别|勿|缺乏/.test(value)
    : /\b(?:not|no|never|none|cannot|without|lack)\b|n't\b/i.test(value);
}

function feedbackFor(similarity: number, hasReference: boolean, scriptOk: boolean): string {
  if (!hasReference) {
    return scriptOk
      ? '本地快速评估：暂无权威参考译文，先检查关键词、语法和表达是否完整。AI 精评正在后台生成。'
      : '本地快速评估：检测到译文语言方向可能不正确，请检查是否使用了目标语言。AI 精评正在后台生成。';
  }
  if (similarity >= 0.97) return '本地快速评估：与参考译文高度一致，仅有个别格式、标点或大小写差异。AI 精评正在后台生成。';
  if (similarity >= 0.85) return '本地快速评估：主要信息表达完整，但仍有部分词汇或语序与参考译文不一致。AI 精评正在后台生成。';
  if (similarity >= 0.6) return '本地快速评估：基本意思可见，建议核对漏译、词性和句式。AI 精评正在后台生成。';
  return '本地快速评估：与参考译文差异较大，建议先逐句核对原文，再重写关键信息。AI 精评正在后台生成。';
}

export function localEvaluate(input: LocalEvaluationInput): EvaluateResult {
  const reference = input.referenceTranslation.trim();
  const exact = Boolean(reference) &&
    normalizeForExactComparison(input.userTranslation) === normalizeForExactComparison(reference);
  const userSimilarity = normalizeForSimilarity(input.userTranslation);
  const referenceSimilarity = normalizeForSimilarity(reference);
  const charSimilarity = bigramDice(userSimilarity, referenceSimilarity);
  const tokenSimilarity = input.direction === 'zh-en'
    ? tokenDice(userSimilarity, referenceSimilarity)
    : charSimilarity;
  const lengthSimilarity = lengthRatio(userSimilarity, referenceSimilarity);
  const similarity = reference
    ? input.direction === 'zh-en'
      ? 0.55 * charSimilarity + 0.3 * tokenSimilarity + 0.15 * lengthSimilarity
      : 0.75 * charSimilarity + 0.25 * lengthSimilarity
    : 0;

  let accuracy: number;
  let fluency: number;
  let feedback = feedbackFor(similarity, Boolean(reference), hasExpectedScript(input.userTranslation, input.direction));
  if (exact) {
    accuracy = 100;
    fluency = 100;
  } else if (reference) {
    const scriptOk = hasExpectedScript(input.userTranslation, input.direction);
    accuracy = Math.round(100 * similarity);
    fluency = Math.round(55 + 45 * (0.55 * lengthSimilarity + 0.45 * charSimilarity));
    if (!scriptOk) {
      accuracy = 10;
      fluency = 15;
      feedback = '本地快速评估：检测到译文语言方向可能不正确，请检查是否使用了目标语言。AI 精评正在后台生成。';
    } else if (!userSimilarity) {
      accuracy = 0;
      fluency = 10;
      feedback = '本地快速评估：只检测到标点或符号，请填写有效译文。AI 精评正在后台生成。';
    } else {
      const referenceNumbers = [...numbersIn(reference)].sort();
      const userNumbers = [...numbersIn(input.userTranslation)].sort();
      if (referenceNumbers.join('|') !== userNumbers.join('|')) {
        accuracy = Math.min(accuracy, 40);
        feedback = '本地快速评估：数字与参考译文不一致，请重点核对。AI 精评正在后台生成。';
      } else if (hasNegation(reference, input.direction) !== hasNegation(input.userTranslation, input.direction)) {
        accuracy = Math.min(accuracy, 45);
        feedback = '本地快速评估：否定含义与参考译文不一致，请重点核对。AI 精评正在后台生成。';
      } else if (lengthSimilarity < 0.15 || lengthSimilarity > 6) {
        accuracy = Math.min(accuracy, 35);
        feedback = '本地快速评估：译文长度与参考译文差异较大，请检查漏译或冗余。AI 精评正在后台生成。';
      }
    }
  } else {
    const scriptOk = hasExpectedScript(input.userTranslation, input.direction);
    accuracy = scriptOk ? 60 : 20;
    fluency = scriptOk ? 60 : 25;
  }

  let score = Math.round(accuracy * 0.6 + fluency * 0.4);
  if (!exact && score === 100) score = 99;
  if (reference && !hasExpectedScript(input.userTranslation, input.direction)) score = Math.min(score, 12);

  return {
    score,
    accuracy,
    fluency,
    feedback,
    reference,
    vocab: input.vocab ?? [],
    source: 'local',
    aiPending: true,
  };
}
