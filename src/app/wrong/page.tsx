'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { EvaluateResult, Sentence, WrongRecord } from '@/lib/types';
import { addRecord, getReferenceTranslation, removeWrongRecord, clearWrongRecords, updateRecordEvaluation } from '@/lib/storage';
import { isEvaluateResult } from '@/lib/evaluation-result';
import { finalizeLocalEvaluation, pollAiEvaluation } from '@/lib/evaluation-client';
import { useClientData } from '@/lib/use-client-data';
import WrongList from '@/components/wrong-list';
import TranslationEditor from '@/components/translation-editor';
import ScoreDisplay from '@/components/score-display';

const REQUEST_TIMEOUT_MS = 100_000;

function sentenceFromRecord(record: WrongRecord): Sentence {
  const storedReference = record.referenceTranslation?.trim() ?? '';
  const legacyReferenceLost = record.direction === 'zh-en' && (!storedReference || storedReference === record.sourceText.trim());
  const reference = legacyReferenceLost ? '' : storedReference;
  const difficulty = record.difficulty ?? (
    record.sentenceId.startsWith('custom-')
      ? 'mixed'
      : record.sentenceId.startsWith('cet6') ? 'cet6' : 'cet4'
  );
  return {
    id: record.sentenceId,
    text: record.sourceText,
    direction: record.direction,
    difficulty,
    enOriginal: record.direction === 'en-zh' ? record.sourceText : reference || undefined,
    zhReference: record.direction === 'en-zh' ? reference || undefined : record.sourceText,
    vocab: record.vocab,
    hints: record.hints,
    exam: record.exam,
    paper: record.paper,
  };
}

export default function WrongPage() {
  const router = useRouter();
  const { state } = useClientData();
  const [currentSentence, setCurrentSentence] = useState<Sentence | null>(null);
  const [translation, setTranslation] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<EvaluateResult | null>(null);
  const [resultSaved, setResultSaved] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [isReviewing, setIsReviewing] = useState(false);
  const submitController = useRef<AbortController | null>(null);
  const pollControllers = useRef(new Map<string, AbortController>());
  const pendingResults = useRef(new Map<string, EvaluateResult>());
  const reviewRequestRef = useRef(0);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  const finalizePendingReviews = useCallback((updateView = true) => {
    let saveFailed = false;
    for (const [recordId, result] of pendingResults.current) {
      const update = updateRecordEvaluation(recordId, finalizeLocalEvaluation(result));
      saveFailed ||= !update.saved;
    }
    pendingResults.current.clear();
    if (saveFailed && updateView) {
      setStorageWarning('AI 精评暂不可用，且浏览器存储不可用，本次更新未保存。');
    }
  }, []);

  const exitReview = useCallback(() => {
    reviewRequestRef.current++;
    submitController.current?.abort();
    for (const controller of pollControllers.current.values()) controller.abort();
    pollControllers.current.clear();
    finalizePendingReviews();
    submittingRef.current = false;
    setIsSubmitting(false);
    setCurrentSentence(null);
    setResult(null);
    setResultSaved(null);
    setError(null);
    setTranslation('');
    setIsReviewing(false);
  }, [finalizePendingReviews]);

  useEffect(() => {
    if (!isSubmitting) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - started) / 1000), 100);
    return () => clearInterval(timer);
  }, [isSubmitting]);

  useEffect(() => {
    mountedRef.current = true;
    const controllers = pollControllers.current;
    return () => {
      mountedRef.current = false;
      submitController.current?.abort();
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      finalizePendingReviews(false);
    };
  }, [finalizePendingReviews]);

  useEffect(() => {
    for (const record of state.wrongRecords) {
      if (!record.aiPending || !record.id || pendingResults.current.has(record.id) ||
          pollControllers.current.has(record.id)) continue;
      const recordId = record.id;
      const pendingResult: EvaluateResult = {
        score: record.score,
        accuracy: record.accuracy,
        fluency: record.fluency,
        feedback: record.feedback,
        reference: record.referenceTranslation ?? '',
        vocab: record.vocab,
        source: 'local',
        aiPending: true,
      };
      const sentence = sentenceFromRecord(record);
      const controller = new AbortController();
      pendingResults.current.set(recordId, pendingResult);
      pollControllers.current.set(recordId, controller);
      void pollAiEvaluation({
        sentenceId: sentence.id,
        sourceText: sentence.text,
        userTranslation: record.userTranslation,
        referenceTranslation: getReferenceTranslation(sentence),
        direction: sentence.direction,
        model: state.settings.model,
      }, { signal: controller.signal }).then((refined) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        pendingResults.current.delete(recordId);
        const nextResult = refined ?? finalizeLocalEvaluation(pendingResult);
        const update = updateRecordEvaluation(recordId, nextResult);
        if (!update.saved) {
          setStorageWarning('恢复 AI 精评时保存失败：浏览器存储不可用。');
        }
      }).catch(() => {}).finally(() => {
        if (pollControllers.current.get(recordId) === controller) {
          pollControllers.current.delete(recordId);
        }
      });
    }
  }, [state.wrongRecords, state.settings.model]);

  const handleReview = (sentenceId: string) => {
    reviewRequestRef.current++;
    submitController.current?.abort();
    for (const controller of pollControllers.current.values()) controller.abort();
    pollControllers.current.clear();
    finalizePendingReviews();
    submittingRef.current = false;
    setIsSubmitting(false);
    const wrong = state.wrongRecords.find((record) => record.sentenceId === sentenceId);
    if (!wrong) return;
    setCurrentSentence(sentenceFromRecord(wrong));
    setTranslation('');
    setResult(null);
    setResultSaved(null);
    setError(null);
    setStorageWarning(null);
    setIsReviewing(true);
  };

  const handleSubmit = async () => {
    if (!currentSentence || !translation.trim() || submittingRef.current || result) return;
    const requestId = ++reviewRequestRef.current;
    submittingRef.current = true;
    const submittedTranslation = translation.trim();
    const controller = new AbortController();
    submitController.current = controller;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    setIsSubmitting(true);
    setElapsed(0);
    setError(null);

    try {
      const response = await fetch('/api/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentenceId: currentSentence.id,
          sourceText: currentSentence.text,
          userTranslation: submittedTranslation,
          referenceTranslation: getReferenceTranslation(currentSentence),
          direction: currentSentence.direction,
          model: state.settings.model,
        }),
        cache: 'no-store',
        signal: controller.signal,
      });
      const data = await response.json() as { error?: string } & EvaluateResult;
      if (!response.ok) throw new Error(data.error || '评分失败，请重试');
      if (!isEvaluateResult(data)) throw new Error('评分结果格式异常，请重试');
      if (!mountedRef.current || requestId !== reviewRequestRef.current) return;

      const { saved, recordId } = addRecord({
        sentenceId: currentSentence.id,
        direction: currentSentence.direction,
        sourceText: currentSentence.text,
        userTranslation: submittedTranslation,
        referenceTranslation: data.reference.trim() || getReferenceTranslation(currentSentence),
        score: data.score,
        accuracy: data.accuracy,
        fluency: data.fluency,
        feedback: data.feedback,
        source: data.source,
        aiPending: data.aiPending,
        timestamp: Date.now(),
        isWrong: data.score < 70,
        difficulty: currentSentence.difficulty,
        vocab: currentSentence.vocab,
        hints: currentSentence.hints,
        exam: currentSentence.exam,
        paper: currentSentence.paper,
      });
      setStorageWarning(
        saved
          ? null
          : data.score >= 70
            ? '评分已达标，但保存失败，这道题仍在错题集中。'
            : '评分已完成，但浏览器存储不可用，本次结果未保存。'
      );
      setResultSaved(saved);

      setResult(data);

      if (data.aiPending) {
        pendingResults.current.set(recordId, data);
        const controller = new AbortController();
        pollControllers.current.set(recordId, controller);
        void pollAiEvaluation({
          sentenceId: currentSentence.id,
          sourceText: currentSentence.text,
          userTranslation: submittedTranslation,
          referenceTranslation: getReferenceTranslation(currentSentence),
          direction: currentSentence.direction,
          model: state.settings.model,
        }, { signal: controller.signal }).then((refined) => {
          if (!mountedRef.current || requestId !== reviewRequestRef.current || controller.signal.aborted) return;
          pendingResults.current.delete(recordId);
          const nextResult = refined ?? finalizeLocalEvaluation(data);
          const update = updateRecordEvaluation(recordId, nextResult);
          setResult(nextResult);
          setResultSaved(update.updated && update.saved);
          if (!update.saved) {
            setStorageWarning('AI 精评已生成，但浏览器存储不可用，本次更新未保存。');
          } else {
            setStorageWarning(null);
          }
        }).catch(() => {}).finally(() => {
          if (pollControllers.current.get(recordId) === controller) {
            pollControllers.current.delete(recordId);
          }
        });
      }
    } catch (requestError) {
      if (!mountedRef.current || requestId !== reviewRequestRef.current) return;
      if (controller.signal.aborted) {
        setError(timedOut ? '批改超时了，你的译文已保留。请重新评分。' : '请求已取消。');
      } else {
        setError(requestError instanceof Error ? requestError.message : '评分失败，请重试');
      }
    } finally {
      clearTimeout(timeout);
      if (mountedRef.current && requestId === reviewRequestRef.current) {
        submittingRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleRetry = () => {
    reviewRequestRef.current++;
    submitController.current?.abort();
    for (const controller of pollControllers.current.values()) controller.abort();
    pollControllers.current.clear();
    finalizePendingReviews();
    setResult(null);
    setResultSaved(null);
    setError(null);
  };

  if (isReviewing && currentSentence) {
    return (
      <div className="min-h-screen bg-gray-900">
        <div className="border-b border-gray-800">
          <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between">
            <button onClick={exitReview} className="text-gray-400 hover:text-white transition-colors">
              ← 返回错题集
            </button>
            <span className="text-sm text-orange-400">复习模式</span>
          </div>
        </div>

        <main className="max-w-3xl mx-auto px-4 py-8">
          {storageWarning && (
            <div className="mb-4 rounded-lg border border-yellow-500/20 bg-yellow-500/10 p-3 text-sm text-yellow-300" role="alert">
              {storageWarning}
            </div>
          )}
          <section className="mb-6 rounded-xl border border-orange-700/30 bg-orange-900/20 p-6">
            <div className="mb-3 flex flex-wrap gap-2">
              <span className="rounded-full border border-orange-600/30 bg-orange-600/20 px-3 py-1 text-xs font-medium text-orange-400">
                错题复习
              </span>
              <span className="rounded-full border border-gray-600/30 bg-gray-600/20 px-3 py-1 text-xs font-medium text-gray-400">
                {currentSentence.difficulty === 'cet4' ? 'CET-4' : currentSentence.difficulty === 'cet6' ? 'CET-6' : '混合'}
              </span>
            </div>
            <p className="text-xl font-medium leading-relaxed text-white">{currentSentence.text}</p>
          </section>

          {currentSentence.hints && currentSentence.hints.length > 0 && (
            <div className="mb-6">
              <h3 className="mb-2 text-xs text-gray-500">原卷提示</h3>
              <div className="flex flex-wrap gap-2">
                {currentSentence.hints.map((hint, index) => (
                  <span key={index} className="rounded bg-amber-900/30 px-2 py-1 text-xs text-amber-300">{hint}</span>
                ))}
              </div>
            </div>
          )}

          {!result && (
            <div className="space-y-4">
              <TranslationEditor
                value={translation}
                onChange={setTranslation}
                onSubmit={handleSubmit}
                isSubmitting={isSubmitting}
                disabled={isSubmitting}
                label="重新翻译"
                placeholder={currentSentence.direction === 'en-zh' ? '请重新翻译这个句子...' : 'Please re-translate this sentence...'}
              />
              {error && (
                <div className="rounded-lg border border-red-500/20 bg-red-400/10 p-3 text-sm text-red-300" role="alert">
                  {error}
                </div>
              )}
              <button
                onClick={handleSubmit}
                disabled={isSubmitting || !translation.trim()}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 py-3 font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:bg-gray-600"
              >
                {isSubmitting ? (
                  <>
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                    评分中… {elapsed.toFixed(1)}s
                  </>
                ) : error ? '重新评分' : '提交答案'}
              </button>
            </div>
          )}

          {result && (
            <div className="space-y-4">
              {result.score >= 70 && resultSaved && (
                <div className="rounded-lg border border-green-500/20 bg-green-500/10 p-3 text-center text-sm text-green-300" role="status">
                  {result.source === 'local'
                    ? '本地初评已达标；AI 精评生成前，暂不据此移出错题集。'
                    : result.source === 'exact'
                      ? '与参考译文一致，已移出错题集。'
                      : '已掌握，这道题已从错题集移除。'}
                </div>
              )}
              {result.score >= 70 && resultSaved === false && (
                <div className="rounded-lg border border-yellow-500/20 bg-yellow-500/10 p-3 text-center text-sm text-yellow-300" role="alert">
                  评分已达标，但保存失败，这道题尚未从错题集移除。
                </div>
              )}
              <ScoreDisplay
                result={result}
                onNext={exitReview}
                isWrong={result.score < 70 && resultSaved === true}
                direction={currentSentence.direction}
                userTranslation={translation.trim()}
                nextLabel="返回错题集"
              />
              {result.score < 70 && (
                <button
                  onClick={handleRetry}
                  className="w-full rounded-lg bg-gray-700 py-3 font-medium text-white hover:bg-gray-600"
                >
                  再试一次
                </button>
              )}
            </div>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-900">
      <div className="border-b border-gray-800">
        <div className="max-w-4xl mx-auto px-4 py-4 flex items-center justify-between">
          <button onClick={() => router.push('/')} className="text-gray-400 hover:text-white transition-colors">
            ← 返回首页
          </button>
          <h1 className="text-lg font-semibold text-white">错题集</h1>
          <Link href="/settings" className="text-sm text-gray-400 hover:text-white">设置</Link>
        </div>
      </div>

      <main className="max-w-4xl mx-auto px-4 py-8">
        {storageWarning && (
          <div className="mb-4 rounded-lg border border-yellow-500/20 bg-yellow-500/10 p-3 text-sm text-yellow-300" role="alert">
            {storageWarning}
          </div>
        )}
        <WrongList
          records={state.wrongRecords}
          onDelete={(id) => {
            for (const record of state.wrongRecords) {
              if (record.sentenceId !== id || !record.id) continue;
              pollControllers.current.get(record.id)?.abort();
              pollControllers.current.delete(record.id);
              pendingResults.current.delete(record.id);
            }
            const { saved } = removeWrongRecord(id);
            setStorageWarning(saved ? null : '删除未保存：浏览器存储不可用，刷新后这道题可能重新出现。');
            if (saved && currentSentence?.id === id) exitReview();
          }}
          onClearAll={() => {
            if (confirm('确定清空所有错题？此操作不可撤销。')) {
              for (const controller of pollControllers.current.values()) controller.abort();
              pollControllers.current.clear();
              pendingResults.current.clear();
              const { saved } = clearWrongRecords();
              setStorageWarning(saved ? null : '清空未保存：浏览器存储不可用，刷新后错题可能重新出现。');
              if (saved) exitReview();
            }
          }}
          onReview={handleReview}
        />
      </main>
    </div>
  );
}
