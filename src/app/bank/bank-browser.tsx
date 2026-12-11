'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type {
  BankPageResult,
  BankSourceFilter,
  Direction,
  Sentence,
} from '@/lib/types';
import { useClientData, useHydrated } from '@/lib/use-client-data';

const PAGE_SIZE = 20;
const REQUEST_TIMEOUT_MS = 15_000;

type DirectionFilter = 'all' | Direction;
type DifficultyFilter = 'all' | 'cet4' | 'cet6';

const DIRECTION_LABEL: Record<Direction, string> = {
  'en-zh': '英译汉',
  'zh-en': '汉译英',
};

const DIFFICULTY_LABEL: Record<string, string> = {
  cet4: 'CET-4',
  cet6: 'CET-6',
  mixed: '混合',
};

function isExamItem(item: Sentence): boolean {
  return typeof item.exam === 'string';
}

function isCustomItem(item: Sentence): boolean {
  return item.id.startsWith('custom-');
}

function filterCustomSentences(
  sentences: Sentence[],
  filters: { direction: DirectionFilter; difficulty: DifficultyFilter; source: BankSourceFilter; exam: string; query: string }
): Sentence[] {
  if (filters.source === 'exam' || filters.source === 'handmade' || filters.exam !== 'all') return [];
  const search = filters.query.trim().toLocaleLowerCase();
  return sentences.filter((sentence) => {
    if (filters.direction !== 'all' && sentence.direction !== filters.direction) return false;
    if (filters.difficulty !== 'all' && sentence.difficulty !== filters.difficulty) return false;
    if (!search) return true;
    return [
      sentence.id,
      sentence.text,
      sentence.enOriginal,
      sentence.zhReference,
      sentence.exam,
      ...(sentence.hints ?? []),
      ...(sentence.vocab ?? []),
    ]
      .filter((value): value is string => typeof value === 'string')
      .some((value) => value.toLocaleLowerCase().includes(search));
  });
}

export default function BankBrowser({ initialData }: { initialData: BankPageResult }) {
  const router = useRouter();
  const { customSentences, customSkipped } = useClientData();
  const hydrated = useHydrated();
  const [direction, setDirection] = useState<DirectionFilter>('all');
  const [difficulty, setDifficulty] = useState<DifficultyFilter>('all');
  const [source, setSource] = useState<BankSourceFilter>('all');
  const [exam, setExam] = useState('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(initialData);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const requestId = useRef(0);
  const firstRequest = useRef(true);
  const matchingCustomSentences = useMemo(
    () => filterCustomSentences(customSentences, { direction, difficulty, source, exam, query }),
    [customSentences, difficulty, direction, exam, query, source]
  );

  useEffect(() => {
    if (!hydrated) return;
    if (firstRequest.current) {
      firstRequest.current = false;
      if (customSentences.length === 0) return;
    }
    const currentRequest = ++requestId.current;
    const controller = new AbortController();
    setIsPending(true);
    setError(null);
    const timer = setTimeout(async () => {
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch('/api/bank', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            direction,
            difficulty,
            source,
            exam,
            query,
            page,
            pageSize: PAGE_SIZE,
            customSentences: matchingCustomSentences,
            customCount: customSentences.length,
          }),
          cache: 'no-store',
          signal: controller.signal,
        });
        const result = await response.json() as BankPageResult & { error?: string };
        if (!response.ok) throw new Error(result.error || '题库查询失败');
        if (currentRequest === requestId.current) setData(result);
      } catch (requestError) {
        if (currentRequest !== requestId.current) return;
        if (timedOut) {
          setError('题库查询超时，请稍后重试');
        } else if (!controller.signal.aborted) {
          setError(requestError instanceof Error ? requestError.message : '题库查询失败');
        }
      } finally {
        clearTimeout(timeout);
        if (currentRequest === requestId.current) setIsPending(false);
      }
    }, query ? 250 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [customSentences, difficulty, direction, exam, hydrated, matchingCustomSentences, page, query, retryToken, source]);

  const examOptions = useMemo(() => data.meta.examOptions, [data.meta.examOptions]);
  const safePage = data.page;

  const changeFilter = <T,>(setter: (value: T) => void, value: T) => {
    setter(value);
    setPage(1);
  };

  const changeSource = (value: BankSourceFilter) => {
    setSource(value);
    setPage(1);
    if (value !== 'exam' && value !== 'all') setExam('all');
  };

  const changeExam = (value: string) => {
    setExam(value);
    setPage(1);
    if (value !== 'all') setSource('exam');
  };

  return (
    <div className="min-h-screen bg-gray-900">
      <div className="border-b border-gray-800">
        <div className="max-w-4xl mx-auto px-4 py-4 flex items-center justify-between">
          <button onClick={() => router.push('/')} className="text-gray-400 hover:text-white transition-colors">
            ← 返回首页
          </button>
          <h1 className="text-lg font-semibold text-white">题库</h1>
          <div className="w-20" />
        </div>
      </div>

      <main className="max-w-4xl mx-auto space-y-6 px-4 py-8" aria-busy={isPending}>
        {customSkipped > 0 && (
          <div className="rounded-xl border border-yellow-500/20 bg-yellow-500/10 p-4 text-sm text-yellow-300" role="alert">
            有 {customSkipped} 条旧自定义题超过当前限制，已保留在浏览器中，但暂不参与题库查询。
          </div>
        )}
        <section className="space-y-4 rounded-xl border border-gray-700 bg-gray-800/50 p-5">
          <div>
            <label htmlFor="bank-search" className="mb-2 block text-xs text-gray-400">搜索原文、译文、提示词或 ID</label>
            <input
              id="bank-search"
              value={query}
              onChange={(event) => {
                setIsPending(true);
                setQuery(event.target.value);
                setPage(1);
              }}
              placeholder="例如：气候变化、timberwork、2024.12"
              className="w-full rounded-lg border border-gray-600 bg-gray-700/50 px-4 py-2.5 text-sm text-white placeholder-gray-500 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <FilterRow
            label="翻译方向"
            value={direction}
            onChange={(value) => changeFilter(setDirection, value)}
            options={[
              { value: 'all', label: '全部' },
              { value: 'en-zh', label: '英译汉' },
              { value: 'zh-en', label: '汉译英' },
            ]}
          />
          <FilterRow
            label="难度"
            value={difficulty}
            onChange={(value) => changeFilter(setDifficulty, value)}
            options={[
              { value: 'all', label: '全部' },
              { value: 'cet4', label: '四级' },
              { value: 'cet6', label: '六级' },
            ]}
          />
          <FilterRow
            label="来源"
            value={source}
            onChange={changeSource}
            options={[
              { value: 'all', label: '全部' },
              { value: 'exam', label: `真题（${data.meta.bankCount}）` },
              { value: 'handmade', label: `手工例句（${data.meta.handmadeCount}）` },
              { value: 'custom', label: `自定义（${customSentences.length}）` },
            ]}
          />
          {examOptions.length > 0 && (
            <div>
              <label htmlFor="bank-exam" className="mb-2 block text-xs text-gray-400">考试场次（仅真题）</label>
              <select
                id="bank-exam"
                value={exam}
                onChange={(event) => changeExam(event.target.value)}
                className="w-full rounded-lg border border-gray-600 bg-gray-700/50 px-3 py-2 text-sm text-white focus:border-transparent focus:outline-none focus:ring-2 focus:ring-blue-500 sm:w-auto"
              >
                <option value="all">全部场次</option>
                {examOptions.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>
          )}
        </section>

        <div className="flex items-center justify-between gap-4 text-sm">
          <p className="text-gray-400" aria-live="polite">
            共 <span className="font-medium text-white">{data.total}</span> 题
            {data.total !== data.meta.total && ` / 全部 ${data.meta.total} 题`}
          </p>
          {data.totalPages > 1 && <p className="text-gray-500">第 {safePage} / {data.totalPages} 页</p>}
        </div>

        {error && (
          <div className="flex items-center justify-between gap-4 rounded-lg border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-300">
            <span>{error} 当前列表仍为上一次成功加载的结果。</span>
            <button onClick={() => setRetryToken((value) => value + 1)} className="shrink-0 rounded bg-red-500/20 px-3 py-1 hover:bg-red-500/30">
              重试
            </button>
          </div>
        )}

        {data.items.length === 0 ? (
          <div className="py-12 text-center">
            <h3 className="mb-2 text-lg font-medium text-gray-300">没有符合条件的题目</h3>
            <p className="text-sm text-gray-500">换个关键词或筛选条件试试</p>
          </div>
        ) : (
          <div className={`space-y-3 transition-opacity ${isPending ? 'opacity-60' : 'opacity-100'}`}>
            {data.items.map((item) => <SentenceCard key={item.id} item={item} />)}
          </div>
        )}

        {data.totalPages > 1 && (
          <div className="flex items-center justify-center gap-3">
            <button
              onClick={() => setPage(Math.max(1, data.page - 1))}
              disabled={safePage <= 1 || isPending}
              className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-200 hover:bg-gray-600 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-600"
            >
              ← 上一页
            </button>
            <button
              onClick={() => setPage(Math.min(data.totalPages, data.page + 1))}
              disabled={safePage >= data.totalPages || isPending}
              className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-200 hover:bg-gray-600 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-600"
            >
              下一页 →
            </button>
          </div>
        )}

        <p className="text-center text-xs text-gray-500">
          点击「练这题」可直接开始；想添加自己的题目，请回到首页的「导入真题题目」。
        </p>
      </main>
    </div>
  );
}

interface FilterOption<T extends string> {
  value: T;
  label: string;
}

function FilterRow<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: FilterOption<T>[];
}) {
  return (
    <div>
      <div className="mb-2 text-xs text-gray-400">{label}</div>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <button
            key={option.value}
            onClick={() => onChange(option.value)}
            aria-pressed={value === option.value}
            className={`min-h-9 rounded px-3 py-1 text-sm transition-colors ${
              value === option.value
                ? 'bg-blue-600 text-white'
                : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function SentenceCard({ item }: { item: Sentence }) {
  const [copied, setCopied] = useState(false);
  const examItem = isExamItem(item);
  const customItem = isCustomItem(item);
  const reference = item.direction === 'en-zh' ? item.zhReference : item.enOriginal;
  const sourceLabel = customItem ? '自定义' : examItem ? '真题' : '手工';
  const sourceClass = customItem
    ? 'border-green-600/30 bg-green-600/20 text-green-400'
    : examItem
      ? 'border-amber-600/30 bg-amber-600/20 text-amber-400'
      : 'border-gray-600/30 bg-gray-600/20 text-gray-400';

  const copyReference = async () => {
    if (!reference) return;
    try {
      await navigator.clipboard.writeText(reference);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <article className="space-y-3 rounded-lg border border-gray-600 bg-gray-700/30 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded border border-blue-600/30 bg-blue-600/20 px-2 py-0.5 text-xs text-blue-400">
            {DIRECTION_LABEL[item.direction]}
          </span>
          <span className="rounded border border-purple-600/30 bg-purple-600/20 px-2 py-0.5 text-xs text-purple-400">
            {DIFFICULTY_LABEL[item.difficulty] ?? item.difficulty}
          </span>
          <span className={`rounded border px-2 py-0.5 text-xs ${sourceClass}`}>{sourceLabel}</span>
          {examItem && typeof item.paper === 'number' && <span className="text-xs text-gray-500">第 {item.paper} 套</span>}
        </div>
        <code className="hidden max-w-40 break-all text-right text-xs text-gray-600 sm:block">{item.id}</code>
      </div>

      <div>
        <div className="mb-1 text-xs text-gray-500">{item.direction === 'en-zh' ? '英文原文' : '中文原文'}</div>
        <p className="leading-relaxed text-gray-200">{item.text}</p>
      </div>

      {item.hints && item.hints.length > 0 && (
        <div>
          <div className="mb-1 text-xs text-gray-500">原卷提示</div>
          <div className="flex flex-wrap gap-1.5">
            {item.hints.map((word, index) => (
              <span key={index} className="rounded bg-amber-900/30 px-2 py-0.5 text-xs text-amber-300">{word}</span>
            ))}
          </div>
        </div>
      )}

      <div>
        <div className="mb-1 flex items-center justify-between gap-3">
          <div className="text-xs text-gray-500">{item.direction === 'en-zh' ? '参考译文' : '参考英译'}</div>
          {reference && (
            <button onClick={copyReference} className="rounded px-2 py-0.5 text-xs text-blue-300 hover:bg-blue-500/10">
              {copied ? '已复制' : '复制'}
            </button>
          )}
        </div>
        <p className="text-sm leading-relaxed text-gray-400">
          {reference?.trim() || '（无——批改时由 AI 直接给出参考译文）'}
        </p>
      </div>

      {item.vocab && item.vocab.length > 0 && (
        <div>
          <div className="mb-1 text-xs text-gray-500">关键词</div>
          <div className="flex flex-wrap gap-1.5">
            {item.vocab.map((word, index) => (
              <span key={index} className="rounded bg-gray-800/60 px-2 py-0.5 text-xs text-gray-400">{word}</span>
            ))}
          </div>
        </div>
      )}

      <Link
        href={`/practice/${item.direction}?difficulty=${item.difficulty}&sentence=${encodeURIComponent(item.id)}`}
        className="inline-flex min-h-9 items-center rounded-lg bg-blue-600/20 px-3 py-1.5 text-sm font-medium text-blue-300 hover:bg-blue-600/30"
      >
        练这题 →
      </Link>
    </article>
  );
}
