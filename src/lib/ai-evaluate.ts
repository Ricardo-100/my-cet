import 'server-only';

import type { Direction, EvaluateResult } from './types';
import { chat, type ChatResult } from './stepfun';
import { isEvaluateResult } from './evaluation-result';

export interface AiEvaluationTimings {
  firstRequest: number;
  continuation: number;
  parse: number;
}

export interface AiEvaluationInput {
  direction: Direction;
  sourceText: string;
  userTranslation: string;
  referenceTranslation: string;
  vocab?: string[];
  hints?: string[];
  model?: string;
  signal?: AbortSignal;
  onTimings?: (timings: AiEvaluationTimings) => void;
}

const EVAL_SYSTEM_PROMPT = `你是四六级翻译批改器。检查语义、漏译、语法和表达自然度。
只输出一个 JSON 对象，不要 Markdown 或思考过程：
{"accuracy":85,"fluency":90,"feedback":"不超过80字的中文批改建议","reference":"地道的参考译文（与学生译文同语言）"}
accuracy 和 fluency 必须是 0 到 100 的整数。未提供参考译文时，reference 必填；提供时参考译文以原文为准。
生成参考译文时，必须逐字包含用户给出的全部英文关键词，不得替换成近义词。`;

const LANG_MAP: Record<Direction, { source: string; target: string }> = {
  'en-zh': { source: '英文', target: '中文' },
  'zh-en': { source: '中文', target: '英文' },
};

function stripCodeFences(text: string): string {
  return text.replace(/^\s*```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
}

function parseJsonPayload(text: string): unknown | null {
  const cleaned = stripCodeFences(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function readScore(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return null;
  return Math.round(value);
}

export const AI_EVALUATION_TIMEOUT_MS = 2_700;

export async function evaluateWithAi(input: AiEvaluationInput): Promise<EvaluateResult | null> {
  let completion: ChatResult | null = null;
  let parseStarted = 0;
  try {
    const langs = LANG_MAP[input.direction];
    const hints = input.hints?.map((hint) => hint.trim()).filter(Boolean) ?? [];
    const hintConstraint = hints.length > 0
      ? `\n必须在参考译文中逐字使用这些英文关键词：${hints.join('、')}`
      : '';
    const timeoutSignal = AbortSignal.timeout(AI_EVALUATION_TIMEOUT_MS);
    const signal = input.signal
      ? AbortSignal.any([input.signal, timeoutSignal])
      : timeoutSignal;
    completion = await chat({
      system: EVAL_SYSTEM_PROMPT,
      user: `原文（${langs.source}）：${input.sourceText}\n学生译文（${langs.target}）：${input.userTranslation}\n参考译文：${input.referenceTranslation || '无'}${hintConstraint}`,
      json: true,
      maxTokens: 512,
      reasoningEffort: 'low',
      model: input.model,
      signal,
    });
    parseStarted = Date.now();
    if (completion.truncated || completion.content.length > 12000) return null;
    const parsed = parseJsonPayload(completion.content);
    if (!parsed || typeof parsed !== 'object') {
      console.error('[evaluate] AI returned invalid JSON', { finishReason: completion.finishReason, length: completion.content.length });
      return null;
    }

    const payload = parsed as Record<string, unknown>;
    const accuracy = readScore(payload.accuracy);
    const fluency = readScore(payload.fluency);
    if (accuracy === null || fluency === null) return null;
    const weighted = Math.round(accuracy * 0.6 + fluency * 0.4);
    const feedback = typeof payload.feedback === 'string' ? payload.feedback.trim() : '';
    if (!feedback || feedback.length > 2000) return null;
    const reference = typeof payload.reference === 'string' && payload.reference.trim()
      ? payload.reference.trim()
      : input.referenceTranslation;
    if (reference.length > 4000) return null;
    if (!input.referenceTranslation.trim() && hints.some((hint) =>
      !reference.toLocaleLowerCase().includes(hint.toLocaleLowerCase())
    )) {
      console.error('[evaluate] Discarded AI reference missing required keywords', { hints });
      return null;
    }
    const vocab = Array.isArray(payload.vocab)
      ? payload.vocab.filter((item): item is string => typeof item === 'string').slice(0, 20).map((item) => item.slice(0, 100))
      : input.vocab ?? [];

    const result: EvaluateResult = {
      score: weighted,
      accuracy,
      fluency,
      feedback,
      reference,
      vocab,
      source: 'ai',
      aiPending: false,
    };
    return isEvaluateResult(result) ? result : null;
  } catch (error) {
    console.error('[evaluate] AI refinement failed:', error instanceof Error ? error.message : 'unknown error');
    return null;
  } finally {
    if (completion) {
      input.onTimings?.({
        firstRequest: completion.durations.firstRequest,
        continuation: completion.durations.continuationRequest,
        parse: parseStarted ? Date.now() - parseStarted : 0,
      });
    }
  }
}
