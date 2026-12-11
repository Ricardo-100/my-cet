'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type {
  Difficulty,
  Direction,
  EvaluateResult,
  PracticeSession,
  Sentence,
} from '@/lib/types';
import { addRecord, getReferenceTranslation, updateRecordEvaluation } from '@/lib/storage';
import { isEvaluateResult } from '@/lib/evaluation-result';
import { finalizeLocalEvaluation, pollAiEvaluation } from '@/lib/evaluation-client';
import { useClientData, useHydrated } from '@/lib/use-client-data';
import TranslationEditor from '@/components/translation-editor';
import ScoreDisplay from '@/components/score-display';

const SESSION_KEY = 'cet_practice_session_v1';
const SESSION_REQUEST_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 100_000;

function createSessionId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `session-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isSentence(value: unknown): value is Sentence {
  if (typeof value !== 'object' || value === null) return false;
  const sentence = value as Record<string, unknown>;
  return typeof sentence.id === 'string' && typeof sentence.text === 'string' &&
    (sentence.direction === 'en-zh' || sentence.direction === 'zh-en');
}

function isStoredResult(value: unknown): value is PracticeSession['results'][number] {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  return typeof item.sentenceId === 'string' &&
    typeof item.userTranslation === 'string' &&
    (typeof item.recordId === 'undefined' || typeof item.recordId === 'string') &&
    (typeof item.model === 'undefined' || typeof item.model === 'string') &&
    (typeof item.saved === 'undefined' || typeof item.saved === 'boolean') &&
    isEvaluateResult(item.result);
}

function restoreSession(
  raw: string | null,
  direction: Direction,
  difficulty: Difficulty,
  initialSentenceId?: string,
  initialSessionId?: string
): PracticeSession | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PracticeSession>;
    if (value.direction !== direction || value.difficulty !== difficulty) return null;
    if (initialSessionId && value.id !== initialSessionId) return null;
    if (!Array.isArray(value.sentences) || value.sentences.length === 0) return null;
    if (!value.sentences.every(isSentence) || !Array.isArray(value.results) || !value.results.every(isStoredResult)) return null;
    const currentIndex = typeof value.currentIndex === 'number' ? value.currentIndex : 0;
    if (currentIndex < 0 || currentIndex >= value.sentences.length) return null;
    if (initialSentenceId && value.sentences[0]?.id !== initialSentenceId) return null;
    if (value.completed && !initialSessionId) return null;
    return {
      id: typeof value.id === 'string' ? value.id : createSessionId(),
      direction,
      difficulty: value.difficulty === 'cet4' || value.difficulty === 'cet6' ? value.difficulty : 'mixed',
      sentences: value.sentences,
      currentIndex,
      results: value.results.map((item) => ({ ...item })),
      draft: typeof value.draft === 'string' ? value.draft : '',
      completed: Boolean(value.completed),
    };
  } catch {
    return null;
  }
}

export default function PracticeClient({
  initialDirection,
  initialDifficulty,
  initialSentenceId,
  initialSessionId,
}: {
  initialDirection: Direction;
  initialDifficulty?: Difficulty;
  initialSentenceId?: string;
  initialSessionId?: string;
}) {
  const router = useRouter();
  const { state: clientState, customSentences, customSkipped } = useClientData();
  const hydrated = useHydrated();
  const [direction] = useState<Direction>(initialDirection);
  const difficulty = initialDifficulty ?? (hydrated ? clientState.settings.difficulty : 'mixed');
  const [session, setSession] = useState<PracticeSession | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRestarting, setIsRestarting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const sessionRef = useRef<PracticeSession | null>(null);
  const sessionRequestRef = useRef(0);
  const sessionController = useRef<AbortController | null>(null);
  const submitController = useRef<AbortController | null>(null);
  const pollControllers = useRef(new Map<string, AbortController>());
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  const updateSession = useCallback((updater: (current: PracticeSession) => PracticeSession) => {
    setSession((current) => {
      if (!current) return current;
      const next = updater(current);
      sessionRef.current = next;
      return next;
    });
  }, []);

  const finalizePendingRecords = useCallback((updateView = true) => {
    const current = sessionRef.current;
    if (!current) return;
    let changed = false;
    let saveFailed = false;
    const results = current.results.map((item) => {
      if (!item.result.aiPending) return item;
      changed = true;
      const nextResult = finalizeLocalEvaluation(item.result);
      let saved = item.saved !== false;
      if (item.recordId) {
        const update = updateRecordEvaluation(item.recordId, nextResult);
        saved = update.updated && update.saved;
        saveFailed ||= !update.saved;
      }
      return { ...item, result: nextResult, saved };
    });
    if (!changed) return;
    const next = { ...current, results };
    sessionRef.current = next;
    if (updateView) setSession(next);
    if (saveFailed && updateView) setStorageWarning('AI 精评暂不可用，且浏览器存储不可用，本次更新未保存。');
  }, []);

  const syncSessionUrl = useCallback((sessionId: string, sentenceId?: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('session', sessionId);
    if (sentenceId) url.searchParams.set('sentence', sentenceId);
    else url.searchParams.delete('sentence');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  const fetchSession = useCallback(async (excludeIds: string[] = [], sentenceId?: string) => {
    const requestId = ++sessionRequestRef.current;
    sessionController.current?.abort();
    const controller = new AbortController();
    sessionController.current = controller;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, SESSION_REQUEST_TIMEOUT_MS);
    setIsLoading(true);
    setIsRestarting(excludeIds.length > 0);
    setLoadError(null);
    try {
      const response = await fetch('/api/practice/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction,
          difficulty,
          customSentences,
          count: 10,
          excludeIds,
          initialSentenceId: sentenceId,
        }),
        cache: 'no-store',
        signal: controller.signal,
      });
      const data = await response.json() as { sentences?: Sentence[]; error?: string };
      if (!response.ok || !Array.isArray(data.sentences) || data.sentences.length === 0) {
        throw new Error(data.error || '生成练习失败，请重试');
      }
      if (!mountedRef.current || requestId !== sessionRequestRef.current) return;
      const next: PracticeSession = {
        id: createSessionId(),
        direction,
        difficulty,
        sentences: data.sentences,
        currentIndex: 0,
        results: [],
        draft: '',
        completed: false,
      };
      sessionRef.current = next;
      setSession(next);
      setStorageWarning(null);
      syncSessionUrl(next.id, sentenceId);
    } catch (error) {
      if (mountedRef.current && requestId === sessionRequestRef.current) {
        setLoadError(
          controller.signal.aborted
            ? timedOut ? '生成练习超时，请稍后重试。' : '请求已取消。'
            : error instanceof Error ? error.message : '生成练习失败，请重试'
        );
      }
    } finally {
      clearTimeout(timeout);
      if (mountedRef.current && requestId === sessionRequestRef.current) {
        sessionController.current = null;
        setIsLoading(false);
        setIsRestarting(false);
      }
    }
  }, [customSentences, difficulty, direction, syncSessionUrl]);

  const restoreStoredSession = useCallback((): boolean => {
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(SESSION_KEY);
    } catch {
      raw = null;
    }
    const restored = restoreSession(raw, direction, difficulty, initialSentenceId, initialSessionId);
    if (!restored) return false;
    sessionRef.current = restored;
    setSession(restored);
    setIsLoading(false);
    syncSessionUrl(restored.id, initialSentenceId);
    return true;
  }, [difficulty, direction, initialSentenceId, initialSessionId, syncSessionUrl]);

  useEffect(() => {
    mountedRef.current = true;
    if (!hydrated || sessionRef.current || restoreStoredSession()) return;
    void fetchSession([], initialSentenceId);
  }, [fetchSession, hydrated, initialSentenceId, initialSessionId, restoreStoredSession]);

  useEffect(() => {
    if (!session) return;
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch {
      // 隐私模式或存储满时不影响当前练习。
    }
  }, [session]);

  useEffect(() => {
    if (!isSubmitting) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - started) / 1000), 100);
    return () => clearInterval(timer);
  }, [isSubmitting]);

  useEffect(() => () => {
    mountedRef.current = false;
    sessionController.current?.abort();
    submitController.current?.abort();
    for (const controller of pollControllers.current.values()) controller.abort();
    pollControllers.current.clear();
    finalizePendingRecords(false);
  }, [finalizePendingRecords]);

  useEffect(() => {
    if (!session) return;
    for (const item of session.results) {
      const pollKey = item.recordId ?? item.sentenceId;
      if (!item.result.aiPending || pollControllers.current.has(pollKey)) continue;
      const source = session.sentences.find((sentence) => sentence.id === item.sentenceId);
      if (!source) continue;
      const controller = new AbortController();
      pollControllers.current.set(pollKey, controller);
      void pollAiEvaluation({
        sentenceId: source.id,
        sourceText: source.text,
        userTranslation: item.userTranslation,
        referenceTranslation: getReferenceTranslation(source),
        direction: source.direction,
        model: item.model ?? clientState.settings.model,
      }, { signal: controller.signal }).then((refined) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        const nextResult = refined ?? finalizeLocalEvaluation(item.result);
        let saved = item.saved !== false;
        if (item.recordId) {
          const update = updateRecordEvaluation(item.recordId, nextResult);
          saved = update.updated && update.saved;
          if (!update.saved) {
            setStorageWarning('AI 精评已生成，但浏览器存储不可用，本次更新未保存。');
          }
        }
        updateSession((current) => ({
          ...current,
          results: current.results.map((result) => {
            const matches = item.recordId
              ? result.recordId === item.recordId
              : result.sentenceId === item.sentenceId;
            return matches ? { ...result, result: nextResult, saved } : result;
          }),
        }));
      }).catch(() => {}).finally(() => {
        if (pollControllers.current.get(pollKey) === controller) {
          pollControllers.current.delete(pollKey);
        }
      });
    }
  }, [session, clientState.settings.model, updateSession]);

  const sentence = session?.sentences[session.currentIndex] ?? null;
  const currentResult = session?.results.find((item) => item.sentenceId === sentence?.id) ?? null;
  const completedCount = session?.results.length ?? 0;
  const totalCount = session?.sentences.length ?? 10;
  const progress = totalCount > 0 ? (completedCount / totalCount) * 100 : 0;

  const summary = useMemo(() => {
    if (!session) return null;
    const results = session.results;
    const average = results.length
      ? Math.round(results.reduce((sum, item) => sum + item.result.score, 0) / results.length)
      : 0;
    const accuracy = results.length
      ? Math.round(results.reduce((sum, item) => sum + item.result.accuracy, 0) / results.length)
      : 0;
    const fluency = results.length
      ? Math.round(results.reduce((sum, item) => sum + item.result.fluency, 0) / results.length)
      : 0;
    return {
      average,
      accuracy,
      fluency,
      wrongCount: results.filter((item) => item.result.score < 70).length,
      pendingReviewCount: results.filter((item) => item.result.score < 70 && item.saved !== false).length,
      unsavedCount: results.filter((item) => item.saved === false).length,
      aiCount: results.filter((item) => item.result.source === 'ai').length,
      localCount: results.filter((item) => item.result.source === 'local').length,
      exactCount: results.filter((item) => item.result.source === 'exact').length,
      pendingAiCount: results.filter((item) => item.result.aiPending).length,
    };
  }, [session]);

  const unsavedResultCount = session?.results.filter((item) => item.saved === false).length ?? 0;
  const activeStorageWarning = storageWarning ?? (
    unsavedResultCount > 0
      ? `有 ${unsavedResultCount} 条评分结果未保存，刷新后可能丢失；未保存的低分结果不会进入错题集。`
      : null
  );

  const handleTranslationChange = (value: string) => {
    updateSession((current) => ({ ...current, draft: value }));
  };

  const handleSubmit = async () => {
    if (!sentence || !session || !session.draft.trim() || submittingRef.current || currentResult) return;
    submittingRef.current = true;
    const submittedTranslation = session.draft.trim();
    const controller = new AbortController();
    submitController.current = controller;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    setIsSubmitting(true);
    setElapsed(0);
    setSubmitError(null);

    try {
      const response = await fetch('/api/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentenceId: sentence.id,
          sourceText: sentence.text,
          userTranslation: submittedTranslation,
          referenceTranslation: getReferenceTranslation(sentence),
          direction: sentence.direction,
          model: clientState.settings.model,
        }),
        cache: 'no-store',
        signal: controller.signal,
      });
      const data = await response.json() as { error?: string } & EvaluateResult;
      if (!response.ok) throw new Error(data.error || '评分失败，请重试');
      if (!isEvaluateResult(data)) throw new Error('评分结果格式异常，请重试');

      const { saved, recordId } = addRecord({
        sentenceId: sentence.id,
        direction: sentence.direction,
        sourceText: sentence.text,
        userTranslation: submittedTranslation,
        referenceTranslation: data.reference.trim() || getReferenceTranslation(sentence),
        score: data.score,
        accuracy: data.accuracy,
        fluency: data.fluency,
        feedback: data.feedback,
        source: data.source,
        aiPending: data.aiPending,
        timestamp: Date.now(),
        isWrong: data.score < 70,
        difficulty: sentence.difficulty,
        vocab: sentence.vocab,
        hints: sentence.hints,
        exam: sentence.exam,
        paper: sentence.paper,
      });
      const unsavedCount = session.results.filter((item) => item.saved === false).length + (saved ? 0 : 1);
      setStorageWarning(
        unsavedCount > 0
          ? `有 ${unsavedCount} 条评分结果未保存，刷新后可能丢失；未保存的低分结果不会进入错题集。`
          : null
      );

      updateSession((current) => ({
        ...current,
        results: [
          ...current.results,
          { sentenceId: sentence.id, recordId, model: clientState.settings.model, result: data, userTranslation: submittedTranslation, saved },
        ],
      }));
    } catch (error) {
      if (!mountedRef.current) return;
      if (controller.signal.aborted) {
        setSubmitError(timedOut ? '批改超时了，你的译文已保留。点击“重新评分”即可重试。' : '请求已取消。');
      } else {
        setSubmitError(error instanceof Error ? error.message : '评分失败，请重试');
      }
    } finally {
      clearTimeout(timeout);
      submittingRef.current = false;
      if (mountedRef.current) setIsSubmitting(false);
    }
  };

  const handleNext = () => {
    if (!session) return;
    if (session.currentIndex >= session.sentences.length - 1) {
      updateSession((current) => ({ ...current, completed: true }));
    } else {
      updateSession((current) => ({
        ...current,
        currentIndex: current.currentIndex + 1,
        draft: '',
      }));
      setSubmitError(null);
    }
  };

  const handleRestart = () => {
    for (const controller of pollControllers.current.values()) controller.abort();
    pollControllers.current.clear();
    finalizePendingRecords();
    const excludeIds = session?.sentences.map((item) => item.id) ?? [];
    void fetchSession(excludeIds);
  };

  const handleExit = () => {
    for (const controller of pollControllers.current.values()) controller.abort();
    pollControllers.current.clear();
    finalizePendingRecords(false);
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // 忽略隐私模式下的存储异常。
    }
    sessionRef.current = null;
    router.push('/');
  };

  if (isLoading || !session) {
    return (
      <div className="min-h-screen bg-gray-900">
        <div className="border-b border-gray-800">
          <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between">
            <button onClick={() => router.push('/')} className="text-gray-400 hover:text-white transition-colors">
              ← 返回
            </button>
            <span className="text-sm text-gray-400">{direction === 'en-zh' ? '英译汉' : '汉译英'}练习</span>
            <span className="text-sm text-gray-500">0/10</span>
          </div>
        </div>
        <main className="max-w-3xl mx-auto px-4 py-8" aria-busy="true">
          {loadError ? (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-6 text-center">
              <p className="text-red-300">{loadError}</p>
              <button
                onClick={() => void fetchSession([], initialSentenceId)}
                className="mt-4 rounded-lg bg-blue-600 px-5 py-2 text-white hover:bg-blue-500"
              >
                重新加载
              </button>
            </div>
          ) : (
            <div className="animate-pulse space-y-6">
              <div className="h-8 w-40 rounded-full bg-gray-800" />
              <div className="h-36 rounded-xl bg-gray-800/70" />
              <div className="h-52 rounded-xl bg-gray-800/50" />
              <div className="h-12 rounded-lg bg-gray-800" />
            </div>
          )}
        </main>
      </div>
    );
  }

  if (session.completed && summary) {
    return (
      <SessionSummary
        session={session}
        summary={summary}
        isRestarting={isRestarting}
        error={loadError}
        storageWarning={storageWarning}
        onRetry={handleRestart}
        onRestart={handleRestart}
        onExit={handleExit}
      />
    );
  }

  if (!sentence) return null;
  const isLast = session.currentIndex === session.sentences.length - 1;

  return (
    <div className="min-h-screen bg-gray-900">
      <div className="border-b border-gray-800">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button onClick={() => router.push('/')} className="text-gray-400 hover:text-white transition-colors">
              ← 返回
            </button>
            <span className="text-gray-700">|</span>
            <span className="text-sm text-gray-400">{direction === 'en-zh' ? '英译汉' : '汉译英'}练习</span>
          </div>
          <div className="text-sm text-gray-400">进度：{completedCount}/{totalCount}</div>
        </div>
      </div>

      <div className="h-1 bg-gray-800" role="progressbar" aria-valuenow={completedCount} aria-valuemin={0} aria-valuemax={totalCount}>
        <div className="h-full bg-blue-500 transition-all duration-500" style={{ width: `${progress}%` }} />
      </div>

      <main className="max-w-3xl mx-auto px-4 py-8">
        {activeStorageWarning && (
          <div className="mb-4 rounded-lg border border-yellow-500/20 bg-yellow-500/10 p-3 text-sm text-yellow-300" role="alert">
            {activeStorageWarning}
          </div>
        )}
        {customSkipped > 0 && (
          <div className="mb-4 rounded-lg border border-yellow-500/20 bg-yellow-500/10 p-3 text-sm text-yellow-300" role="alert">
            有 {customSkipped} 条旧自定义题超过当前限制，已保留在浏览器中，但暂不参与练习。
          </div>
        )}
        <div className="mb-6 flex flex-wrap gap-2">
          <span className="rounded-full border border-blue-600/30 bg-blue-600/20 px-3 py-1 text-xs font-medium text-blue-400">
            {direction === 'en-zh' ? '英译汉' : '汉译英'}
          </span>
          <span className="rounded-full border border-purple-600/30 bg-purple-600/20 px-3 py-1 text-xs font-medium text-purple-400">
            {sentence.difficulty === 'cet4' ? 'CET-4' : sentence.difficulty === 'cet6' ? 'CET-6' : '混合'}
          </span>
          {sentence.exam && (
            <span className="rounded-full border border-gray-700 bg-gray-700/40 px-3 py-1 text-xs font-medium text-gray-400">
              {sentence.exam} 第{sentence.paper}套
            </span>
          )}
        </div>

        <section className="mb-6 rounded-xl border border-gray-700 bg-gray-800/50 p-6">
          <h2 className="mb-3 text-sm font-medium text-gray-400">翻译以下句子</h2>
          <p className="text-xl font-medium leading-relaxed text-white">{sentence.text}</p>
        </section>

        {sentence.hints && sentence.hints.length > 0 && (
          <div className="mb-6">
            <h3 className="mb-2 text-xs text-gray-500">原卷提示</h3>
            <div className="flex flex-wrap gap-2">
              {sentence.hints.map((hint, index) => (
                <span key={index} className="rounded bg-amber-900/30 px-2 py-1 text-xs text-amber-300">{hint}</span>
              ))}
            </div>
          </div>
        )}

        {sentence.vocab && sentence.vocab.length > 0 && (
          <div className="mb-6">
            <h3 className="mb-2 text-xs text-gray-500">关键词提示</h3>
            <div className="flex flex-wrap gap-2">
              {sentence.vocab.map((word, index) => (
                <span key={index} className="rounded bg-gray-700/50 px-2 py-1 text-xs text-gray-400">{word}</span>
              ))}
            </div>
          </div>
        )}

        {!currentResult && (
          <div className="space-y-4">
            <TranslationEditor
              value={session.draft}
              onChange={handleTranslationChange}
              onSubmit={handleSubmit}
              isSubmitting={isSubmitting}
              disabled={isSubmitting}
              label="你的翻译"
              placeholder={direction === 'en-zh' ? '请输入中文翻译...' : 'Please enter your English translation...'}
            />

            {submitError && (
              <div className="rounded-lg border border-red-500/20 bg-red-400/10 p-3 text-sm text-red-300" role="alert">
                {submitError}
              </div>
            )}

            <button
              onClick={handleSubmit}
              disabled={isSubmitting || !session.draft.trim()}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 py-3 font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:bg-gray-600"
            >
              {isSubmitting ? (
                <>
                  <div className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                  评分中… {elapsed.toFixed(1)}s
                </>
              ) : submitError ? '重新评分' : '提交评分'}
            </button>
          </div>
        )}

        {currentResult && (
          <ScoreDisplay
            result={currentResult.result}
            onNext={handleNext}
            isLast={isLast}
            isWrong={currentResult.result.score < 70 && currentResult.saved !== false}
            direction={direction}
            userTranslation={currentResult.userTranslation}
            nextLabel={isLast ? '查看会话总结' : '下一题'}
          />
        )}
      </main>
    </div>
  );
}

function SessionSummary({
  session,
  summary,
  isRestarting,
  error,
  storageWarning,
  onRetry,
  onRestart,
  onExit,
}: {
  session: PracticeSession;
  summary: {
    average: number;
    accuracy: number;
    fluency: number;
    wrongCount: number;
    pendingReviewCount: number;
    unsavedCount: number;
    aiCount: number;
    localCount: number;
    exactCount: number;
    pendingAiCount: number;
  };
  isRestarting: boolean;
  error: string | null;
  storageWarning: string | null;
  onRetry: () => void;
  onRestart: () => void;
  onExit: () => void;
}) {
  const wrongResults = session.results.filter((item) => item.result.score < 70);
  const visibleStorageWarning = storageWarning ?? (
    summary.unsavedCount > 0
      ? `有 ${summary.unsavedCount} 条评分结果未保存，刷新后可能丢失；未保存的低分结果不会进入错题集。`
      : null
  );

  return (
    <div className="min-h-screen bg-gray-900">
      <header className="border-b border-gray-800">
        <div className="max-w-3xl mx-auto flex items-center justify-between px-4 py-4">
          <span className="text-sm text-gray-400">本组练习完成</span>
          <span className="text-sm text-green-400">{session.results.length}/{session.sentences.length}</span>
        </div>
      </header>
      <main className="max-w-3xl mx-auto space-y-6 px-4 py-8">
        {visibleStorageWarning && (
          <div className="rounded-lg border border-yellow-500/20 bg-yellow-500/10 p-3 text-sm text-yellow-300" role="alert">
            {visibleStorageWarning}
          </div>
        )}
        <section className="rounded-2xl border border-green-500/20 bg-gradient-to-br from-green-600/15 to-blue-600/10 p-6 text-center">
          <p className="text-sm text-gray-400">当前平均分</p>
          <p className="my-2 text-6xl font-bold text-green-400">{summary.average}</p>
          <p className="text-sm text-gray-400">
            准确性 {summary.accuracy} · 流畅性 {summary.fluency} · 错题 {summary.wrongCount} · 待复习 {summary.pendingReviewCount}
          </p>
          <p className="mt-2 text-xs text-gray-500">
            AI {summary.aiCount} · 本地初评 {summary.localCount} · 参考匹配 {summary.exactCount} · AI 待更新 {summary.pendingAiCount}
          </p>
        </section>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <SummaryStat label="完成题数" value={String(session.results.length)} />
          <SummaryStat label="当前平均分" value={String(summary.average)} />
          <SummaryStat label="当前通过率" value={`${session.results.length ? Math.round((session.results.length - summary.wrongCount) / session.results.length * 100) : 0}%`} />
          <SummaryStat label="待复习" value={String(summary.pendingReviewCount)} />
        </div>

        {wrongResults.length > 0 && (
          <details className="rounded-xl border border-gray-700 bg-gray-800/40 p-5">
            <summary className="cursor-pointer text-sm font-medium text-white">查看本次错题（{wrongResults.length}）</summary>
            <div className="mt-4 space-y-4">
              {wrongResults.map((item) => {
                const source = session.sentences.find((sentence) => sentence.id === item.sentenceId);
                return (
                  <div key={item.sentenceId} className="rounded-lg border border-red-500/20 bg-red-500/5 p-4 text-sm">
                    <div className="mb-2 flex items-center justify-between gap-3">
                      <span className="text-gray-300">{source?.text}</span>
                      <span className="shrink-0 font-bold text-red-400">{item.result.score} 分</span>
                      {item.result.source === 'local' && (
                        <span className="shrink-0 rounded-full bg-yellow-500/10 px-2 py-1 text-xs text-yellow-300">本地初评</span>
                      )}
                      {item.saved === false && (
                        <span className="shrink-0 rounded-full bg-yellow-500/10 px-2 py-1 text-xs text-yellow-300">未保存</span>
                      )}
                    </div>
                    <p className="text-gray-400"><span className="text-red-300">你的翻译：</span>{item.userTranslation}</p>
                    <p className="mt-1 text-gray-400"><span className="text-green-300">参考译文：</span>{item.result.reference}</p>
                  </div>
                );
              })}
            </div>
          </details>
        )}

        {error && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-300" role="alert">
            <span>新一组练习加载失败：{error}</span>
            <button onClick={onRetry} disabled={isRestarting} className="rounded bg-red-500/20 px-3 py-1 hover:bg-red-500/30 disabled:opacity-50">
              重试
            </button>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <button
            onClick={onRestart}
            disabled={isRestarting}
            className="rounded-lg bg-blue-600 py-3 font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:bg-gray-600"
          >
            {isRestarting ? '正在准备新题…' : '再练一组'}
          </button>
          <button onClick={onExit} className="rounded-lg bg-gray-700 py-3 font-medium text-white hover:bg-gray-600">
            返回首页
          </button>
        </div>
      </main>
    </div>
  );
}

function SummaryStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-gray-700 bg-gray-800/50 p-4 text-center">
      <div className="text-2xl font-bold text-white">{value}</div>
      <div className="mt-1 text-xs text-gray-500">{label}</div>
    </div>
  );
}
