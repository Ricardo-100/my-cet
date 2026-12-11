import type { Direction, EvaluateResult } from './types';
import { isEvaluateResult } from './evaluation-result';

export interface EvaluationPollRequest {
  sentenceId: string;
  sourceText: string;
  userTranslation: string;
  referenceTranslation: string;
  direction: Direction;
  model: string;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

export function finalizeLocalEvaluation(result: EvaluateResult): EvaluateResult {
  return {
    ...result,
    source: 'local',
    aiPending: false,
    feedback: result.feedback.replace('AI 精评正在后台生成。', 'AI 精评暂不可用，当前保留本地初评。'),
  };
}

export async function pollAiEvaluation(
  request: EvaluationPollRequest,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<EvaluateResult | null> {
  const timeoutMs = options.timeoutMs ?? 6_000;
  const deadline = Date.now() + timeoutMs;
  let delayMs = 150;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, Math.max(0, timeoutMs));

  try {
    while (Date.now() < deadline && !controller.signal.aborted) {
      await wait(delayMs, controller.signal);
      if (controller.signal.aborted || Date.now() >= deadline) return null;
      try {
        const response = await fetch('/api/evaluate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...request, pollOnly: true }),
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          if (response.status >= 400 && response.status < 500 &&
              response.status !== 408 && response.status !== 425 && response.status !== 429) {
            return null;
          }
          const retryAfter = Number(response.headers.get('retry-after'));
          const retryAfterMs = Number.isFinite(retryAfter) && retryAfter >= 0
            ? retryAfter * 1000
            : 0;
          delayMs = Math.min(
            Math.max(delayMs * 2, retryAfterMs),
            2_000,
            Math.max(0, deadline - Date.now())
          );
          continue;
        }
        const data = await response.json() as unknown;
        if (!isEvaluateResult(data)) return null;
        if (data.source === 'ai' || data.aiPending !== true) return data;
        delayMs = 150;
      } catch {
        if (controller.signal.aborted) return null;
        delayMs = Math.min(delayMs * 2, 2_000);
      }
    }
    return null;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}
