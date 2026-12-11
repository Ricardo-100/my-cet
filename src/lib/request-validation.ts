import 'server-only';

import type {
  BankQuery,
  BankSourceFilter,
  Difficulty,
  Direction,
  Sentence,
} from './types';

const MAX_CUSTOM_SENTENCES = 5000;
const MAX_TEXT_LENGTH = 4000;

export class RequestValidationError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown, fallback = '', maxLength = MAX_TEXT_LENGTH): string {
  return typeof value === 'string' ? value.slice(0, maxLength) : fallback;
}

function readDirection(value: unknown): Direction {
  return value === 'zh-en' ? 'zh-en' : 'en-zh';
}

function readDifficulty(value: unknown): Difficulty {
  return value === 'cet4' || value === 'cet6' ? value : 'mixed';
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((item): item is string => typeof item === 'string')
    .slice(0, 20)
    .map((item) => item.slice(0, 100));
}

function parseCustomSentence(value: unknown): Sentence | null {
  if (!isRecord(value)) return null;
  const id = readString(value.id, '', 120);
  const text = readString(value.text).trim();
  if (!id.startsWith('custom-') || !text) return null;
  if (typeof value.text === 'string' && value.text.length > MAX_TEXT_LENGTH) {
    throw new RequestValidationError('自定义题目的原文不能超过 4000 字符');
  }

  const direction = readDirection(value.direction);
  const difficulty = readDifficulty(value.difficulty);
  if (typeof value.enOriginal === 'string' && value.enOriginal.length > MAX_TEXT_LENGTH) {
    throw new RequestValidationError('自定义题目的英文原文不能超过 4000 字符');
  }
  if (typeof value.zhReference === 'string' && value.zhReference.length > MAX_TEXT_LENGTH) {
    throw new RequestValidationError('自定义题目的参考译文不能超过 4000 字符');
  }
  const enOriginal = readString(value.enOriginal).trim() || undefined;
  const zhReference = readString(value.zhReference).trim() || undefined;
  const exam = readString(value.exam, '', 20).trim() || undefined;
  const paper = typeof value.paper === 'number' && Number.isFinite(value.paper)
    ? Math.max(1, Math.min(3, Math.round(value.paper)))
    : undefined;

  return {
    id,
    text,
    direction,
    difficulty,
    enOriginal,
    zhReference,
    vocab: readStringArray(value.vocab),
    hints: readStringArray(value.hints),
    exam,
    paper,
    level: difficulty === 'mixed' ? undefined : difficulty,
  };
}

export function parseCustomSentences(value: unknown): Sentence[] {
  if (!Array.isArray(value)) return [];
  if (value.length > MAX_CUSTOM_SENTENCES) {
    throw new RequestValidationError(`自定义题目数量不能超过 ${MAX_CUSTOM_SENTENCES} 条`);
  }
  const seen = new Set<string>();
  const sentences: Sentence[] = [];

  for (const item of value) {
    const sentence = parseCustomSentence(item);
    if (!sentence || seen.has(sentence.id)) continue;
    seen.add(sentence.id);
    sentences.push(sentence);
  }

  return sentences;
}

function readPositiveInt(value: unknown, fallback: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(parsed)));
}

export function parseBankQuery(value: unknown): BankQuery {
  const body = isRecord(value) ? value : {};
  const source = body.source === 'handmade' || body.source === 'exam' || body.source === 'custom'
    ? body.source as BankSourceFilter
    : 'all';
  const customCount = typeof body.customCount === 'number' && Number.isFinite(body.customCount)
    ? Math.max(0, Math.floor(body.customCount))
    : undefined;
  if (customCount !== undefined && customCount > MAX_CUSTOM_SENTENCES) {
    throw new RequestValidationError(`自定义题目数量不能超过 ${MAX_CUSTOM_SENTENCES} 条`);
  }

  return {
    direction: body.direction === 'zh-en' || body.direction === 'en-zh' ? body.direction : 'all',
    difficulty: body.difficulty === 'cet4' || body.difficulty === 'cet6' ? body.difficulty : 'all',
    source,
    exam: readString(body.exam, 'all', 20),
    query: readString(body.query, '', 200),
    page: readPositiveInt(body.page, 1, 10000),
    pageSize: readPositiveInt(body.pageSize, 20, 100),
    customSentences: parseCustomSentences(body.customSentences),
    customCount,
  };
}

export function parsePracticeRequest(value: unknown): {
  direction: Direction;
  difficulty: Difficulty;
  customSentences: Sentence[];
  count: number;
  excludeIds: string[];
  initialSentenceId?: string;
} {
  const body = isRecord(value) ? value : {};
  const initialSentenceId = readString(body.initialSentenceId, '', 120).trim() || undefined;
  return {
    direction: readDirection(body.direction),
    difficulty: readDifficulty(body.difficulty),
    customSentences: parseCustomSentences(body.customSentences),
    count: readPositiveInt(body.count, 10, 50),
    excludeIds: Array.isArray(body.excludeIds)
      ? body.excludeIds.filter((id): id is string => typeof id === 'string').slice(0, 200).map((id) => id.slice(0, 120))
      : [],
    initialSentenceId,
  };
}
