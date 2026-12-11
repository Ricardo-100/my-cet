import { after, NextRequest, NextResponse } from 'next/server';
import type { Direction, EvaluateResult } from '@/lib/types';
import { looksLikeMojibake, repairMojibake } from '@/lib/encoding';
import { getSentenceById } from '@/lib/data';
import { localEvaluate, normalizeForExactComparison } from '@/lib/local-evaluate';
import { AI_EVALUATION_TIMEOUT_MS, evaluateWithAi } from '@/lib/ai-evaluate';
import {
  cacheEvaluation,
  createEvaluationCacheKey,
  getCachedEvaluation,
  getInFlightEvaluation,
  reserveEvaluation,
} from '@/lib/evaluation-cache';
import { isEvaluateResult } from '@/lib/evaluation-result';
import { resolveModel } from '@/lib/models';
import { readLimitedJsonBody, RequestBodyTooLargeError } from '@/lib/request-body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const MIN_REPAIR_CONFIDENCE = 0.9;
const MAX_BODY_BYTES = 64 * 1024;

interface RequestBody {
  sentenceId?: string;
  sourceText?: string;
  userTranslation?: string;
  referenceTranslation?: string;
  direction?: Direction;
  model?: string;
  waitForAi?: boolean;
  pollOnly?: boolean;
}

interface Timings {
  prepare: number;
  llm: number;
  firstRequest: number;
  continuation: number;
  parse: number;
}

function chineseFieldsFor(direction: Direction): ('sourceText' | 'userTranslation' | 'referenceTranslation')[] {
  return direction === 'en-zh'
    ? ['userTranslation', 'referenceTranslation']
    : ['sourceText'];
}

function buildResponse(
  result: EvaluateResult,
  startedAt: number,
  timings: Timings,
  options: { cacheHit?: boolean; modelUsed?: string | null } = {}
): NextResponse {
  const total = Date.now() - startedAt;
  const safeResult: EvaluateResult = isEvaluateResult(result)
    ? result
    : {
        score: 60,
        accuracy: 60,
        fluency: 60,
        feedback: '本地快速评估：评分结果异常，已返回安全的基础评估。',
        reference: '',
        source: 'local',
        aiPending: false,
      };
  const response = NextResponse.json({
    ...safeResult,
    timing: {
      total,
      prepareMs: timings.prepare,
      llmMs: timings.llm,
      llmFirstRequestMs: timings.firstRequest,
      llmContinuationMs: timings.continuation,
      parseMs: timings.parse,
      cacheHit: Boolean(options.cacheHit),
    },
    modelUsed: options.modelUsed ?? null,
  }, { headers: { 'Cache-Control': 'no-store' } });

  response.headers.set(
    'Server-Timing',
    [
      `prepare;dur=${timings.prepare}`,
      `llm-first;dur=${timings.firstRequest}`,
      `llm-continuation;dur=${timings.continuation}`,
      `llm-total;dur=${timings.llm}`,
      `parse;dur=${timings.parse}`,
      `total;dur=${total}`,
    ].join(', ')
  );
  return response;
}

async function waitForReservation<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  const timings: Timings = { prepare: 0, llm: 0, firstRequest: 0, continuation: 0, parse: 0 };

  if (!request.headers.get('content-type')?.includes('application/json')) {
    return NextResponse.json({ error: '请求必须使用 application/json' }, { status: 415 });
  }

  let rawBody: unknown;
  try {
    rawBody = await readLimitedJsonBody(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: '请求体过大' }, { status: 413 });
    }
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 });
  }
  if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
    return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 });
  }
  const body = rawBody as RequestBody;
  if (body.direction !== undefined && body.direction !== 'en-zh' && body.direction !== 'zh-en') {
    return NextResponse.json({ error: '翻译方向无效' }, { status: 400 });
  }
  if (body.model !== undefined && typeof body.model !== 'string') {
    return NextResponse.json({ error: '模型参数无效' }, { status: 400 });
  }
  if (body.waitForAi !== undefined && typeof body.waitForAi !== 'boolean') {
    return NextResponse.json({ error: 'waitForAi 参数无效' }, { status: 400 });
  }
  if (body.pollOnly !== undefined && typeof body.pollOnly !== 'boolean') {
    return NextResponse.json({ error: 'pollOnly 参数无效' }, { status: 400 });
  }
  if (body.waitForAi === true && body.pollOnly === true) {
    return NextResponse.json({ error: 'waitForAi 与 pollOnly 不能同时为 true' }, { status: 400 });
  }
  for (const field of ['sourceText', 'userTranslation', 'referenceTranslation', 'sentenceId'] as const) {
    if (body[field] !== undefined && typeof body[field] !== 'string') {
      return NextResponse.json({ error: `${field} 必须是字符串` }, { status: 400 });
    }
  }

  const requestedDirection: Direction = body.direction === 'zh-en' ? 'zh-en' : 'en-zh';
  const sentenceId = typeof body.sentenceId === 'string' ? body.sentenceId : undefined;
  if (sentenceId && sentenceId.length > 120) {
    return NextResponse.json({ error: '题目 ID 过长' }, { status: 400 });
  }
  const known = sentenceId ? getSentenceById(sentenceId) : undefined;
  if (sentenceId && !known && !sentenceId.startsWith('custom-')) {
    return NextResponse.json({ error: '未知题目 ID' }, { status: 404 });
  }
  const direction: Direction = known?.direction ?? requestedDirection;
  const sourceText = known?.text ?? (typeof body.sourceText === 'string' ? body.sourceText : '');
  const knownReference = known
    ? direction === 'en-zh'
      ? known.zhReference ?? ''
      : known.enOriginal ?? ''
    : '';
  const clientReference = typeof body.referenceTranslation === 'string' ? body.referenceTranslation : '';
  const referenceTranslation = known ? knownReference : clientReference;
  const userTranslation = typeof body.userTranslation === 'string' ? body.userTranslation : '';

  if (!sourceText.trim() || !userTranslation.trim()) {
    return NextResponse.json(
      { error: '缺少必要参数：原文与学生翻译都不能为空' },
      { status: 400 }
    );
  }
  if (sourceText.length > 4000 || userTranslation.length > 4000 || referenceTranslation.length > 4000) {
    return NextResponse.json(
      { error: '原文、译文或参考译文过长，请将单次提交控制在 4000 字符以内' },
      { status: 413 }
    );
  }

  const fixed: Record<string, string> = { sourceText, userTranslation, referenceTranslation };
  for (const field of chineseFieldsFor(direction)) {
    const value = fixed[field];
    if (!looksLikeMojibake(value)) continue;
    const repair = repairMojibake(value);
    if (repair.confidence < MIN_REPAIR_CONFIDENCE) {
      return NextResponse.json(
        {
          error:
            '你的译文在传输中被编码破坏（GBK 字节被当成了 UTF-8 解读），' +
            `仅能还原 ${Math.round(repair.confidence * 100)}% 的字符，无法可靠评分。` +
            '这通常是 LLM 网关的编码配置问题，不是你的输入问题。' +
            '请访问 /api/diagnose 查看诊断结果。',
          code: 'ENCODING_CORRUPTED',
        },
        { status: 422 }
      );
    }
    fixed[field] = repair.text;
  }
  timings.prepare = Date.now() - startedAt;

  if (
    fixed.referenceTranslation.trim() &&
    normalizeForExactComparison(fixed.userTranslation) === normalizeForExactComparison(fixed.referenceTranslation)
  ) {
    return buildResponse({
      score: 100,
      accuracy: 100,
      fluency: 100,
      feedback: '与参考译文完全一致，语义和表达都很准确。保持这个完成质量！',
      reference: fixed.referenceTranslation,
      vocab: known?.vocab ?? [],
      source: 'exact',
      aiPending: false,
    }, startedAt, timings);
  }

  const model = resolveModel(body.model);
  const cacheKey = createEvaluationCacheKey({
    direction,
    sourceText: fixed.sourceText,
    userTranslation: fixed.userTranslation,
    referenceTranslation: fixed.referenceTranslation,
    vocab: known?.vocab ?? [],
    model,
  });
  const cached = getCachedEvaluation(cacheKey);
  if (cached) {
    Object.assign(timings, cached.timings);
    return buildResponse(cached.result, startedAt, timings, { cacheHit: true, modelUsed: model });
  }

  const local = localEvaluate({
    direction,
    sourceText: fixed.sourceText,
    userTranslation: fixed.userTranslation,
    referenceTranslation: fixed.referenceTranslation,
    vocab: known?.vocab ?? [],
  });

  if (body.pollOnly === true) {
    const latest = getCachedEvaluation(cacheKey);
    if (latest) {
      Object.assign(timings, latest.timings);
      return buildResponse(latest.result, startedAt, timings, { cacheHit: true, modelUsed: model });
    }
    const pending = Boolean(getInFlightEvaluation(cacheKey));
    local.aiPending = pending;
    if (!pending) {
      local.feedback = local.feedback.replace('AI 精评正在后台生成。', 'AI 精评暂不可用，当前保留本地初评。');
    }
    return buildResponse(local, startedAt, timings);
  }

  const aiInput = {
    direction,
    sourceText: fixed.sourceText,
    userTranslation: fixed.userTranslation,
    referenceTranslation: fixed.referenceTranslation,
    vocab: known?.vocab ?? [],
    hints: known?.hints ?? [],
    model,
  };

  const refineTask = async (signal?: AbortSignal) => {
    const aiTimings = { firstRequest: 0, continuation: 0, parse: 0 };
    const result = await evaluateWithAi({
      ...aiInput,
      signal,
      onTimings: (reported) => {
        Object.assign(aiTimings, reported);
      },
    });
    if (result && fixed.referenceTranslation) result.reference = fixed.referenceTranslation;
    const conservativeNearExact = normalizeForExactComparison(fixed.userTranslation).toLowerCase() ===
      normalizeForExactComparison(fixed.referenceTranslation).toLowerCase();
    const extremelyAnomalous = result !== null && result.score <= 1 && result.accuracy <= 1 && result.fluency <= 1;
    if (result && ((conservativeNearExact && result.score < 70) || (local.score >= 99 && extremelyAnomalous))) {
      console.error('[evaluate] Discarded inconsistent AI score for near-exact translation', {
        localScore: local.score,
        aiScore: result.score,
      });
      return null;
    }
    if (result) cacheEvaluation(cacheKey, result, aiTimings);
    return result ? { result, timings: aiTimings } : null;
  };

  if (body.waitForAi === true) {
    const aiStarted = Date.now();
    const reservation = reserveEvaluation(cacheKey, () => refineTask(request.signal));
    if (!reservation) {
      return buildResponse(
        { ...local, aiPending: false, feedback: local.feedback.replace('AI 精评正在后台生成。', 'AI 精评并发已满，当前保留本地初评。') },
        startedAt,
        timings,
        { modelUsed: null }
      );
    }
    reservation.start();
    const aiResult = await waitForReservation(reservation.promise, AI_EVALUATION_TIMEOUT_MS);
    timings.llm = Date.now() - aiStarted;
    if (aiResult) {
      Object.assign(timings, aiResult.timings);
      return buildResponse(aiResult.result, startedAt, timings, { modelUsed: model });
    }
    return buildResponse(
      { ...local, aiPending: false, feedback: local.feedback.replace('AI 精评正在后台生成。', 'AI 精评暂不可用，请稍后重试。') },
      startedAt,
      timings,
      { modelUsed: null }
    );
  }

  const reservation = reserveEvaluation(cacheKey, () => refineTask());
  if (reservation) {
    try {
      after(async () => {
        reservation.start();
        await reservation.promise;
      });
      local.aiPending = true;
    } catch {
      reservation.cancel();
      local.aiPending = false;
      local.feedback = local.feedback.replace('AI 精评正在后台生成。', 'AI 精评暂不可用，请稍后重试。');
    }
  } else {
    local.aiPending = false;
    local.feedback = local.feedback.replace('AI 精评正在后台生成。', 'AI 精评并发已满，当前保留本地初评。');
  }

  return buildResponse(local, startedAt, timings);
}
