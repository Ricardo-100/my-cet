import {
  AppState,
  EvaluateResult,
  Sentence,
  TranslationRecord,
  WrongRecord,
  Direction,
  Difficulty,
} from './types';
import { resolveModel } from './models';

export const STATE_KEY = 'cet_translation_app';
export const CUSTOM_KEY = 'cet_custom_sentences';
const MAX_CUSTOM_SENTENCES = 500;
const MAX_ACTIVE_CUSTOM_SENTENCES = 5000;
const MAX_TEXT_LENGTH = 4000;

/** 从 localStorage 读原始字符串；服务端或抛错时一律返回 null */
function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/**
 * 一份不依赖 localStorage 的初始状态。
 *
 * SSR 首屏和客户端首帧必须用它，两边才会渲染出一模一样的 HTML；
 * 真实数据等挂载后再由 useSyncExternalStore 交出来。否则服务端渲染 0 题、
 * 客户端一 hydration 就变成 3 题，React 会报 hydration mismatch。
 */
export function createDefaultState(): AppState {
  return {
    records: [],
    wrongRecords: [],
    progress: {
      totalPractices: 0,
      averageScore: 0,
      totalScore: 0,
      bestStreak: 0,
      currentStreak: 0,
      lastPracticed: 0,
      scoreHistory: [],
    },
    settings: {
      direction: 'en-zh',
      // 真题题库是六级的，用 mixed 才能抽到；new users 默认 mixed
      difficulty: 'mixed',
      model: 'step-5-preview',
    },
  };
}

function parseState(raw: string | null): AppState {
  const defaults = createDefaultState();
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<AppState>;
    const previousTotal = typeof parsed.progress?.totalPractices === 'number' && Number.isFinite(parsed.progress.totalPractices)
      ? Math.max(0, Math.floor(parsed.progress.totalPractices))
      : 0;
    const scoreHistory = Array.isArray(parsed.progress?.scoreHistory)
      ? parsed.progress.scoreHistory.filter((score): score is number => typeof score === 'number' && Number.isFinite(score))
      : [];
    const historyTotal = scoreHistory.reduce((sum, score) => sum + score, 0);
    const totalScore = typeof parsed.progress?.totalScore === 'number' && Number.isFinite(parsed.progress.totalScore)
      ? parsed.progress.totalScore
      : scoreHistory.length === previousTotal && previousTotal > 0
        ? historyTotal
        : (typeof parsed.progress?.averageScore === 'number' ? parsed.progress.averageScore : 0) * previousTotal;
    return {
      ...defaults,
      ...parsed,
      records: Array.isArray(parsed.records) ? parsed.records : [],
      wrongRecords: Array.isArray(parsed.wrongRecords) ? parsed.wrongRecords : [],
      // settings 和 progress 都必须深合并：老数据是整体替换，
      // 新增字段（如 model）会被旧数据里的同名字段顶掉，导致读到 undefined
      settings: {
        ...defaults.settings,
        ...(parsed.settings || {}),
        direction: parsed.settings?.direction === 'zh-en' ? 'zh-en' : 'en-zh',
        difficulty: parsed.settings?.difficulty === 'cet4' || parsed.settings?.difficulty === 'cet6'
          ? parsed.settings.difficulty
          : 'mixed',
        model: resolveModel(parsed.settings?.model),
      },
      progress: {
        ...defaults.progress,
        ...(parsed.progress || {}),
        totalScore,
        scoreHistory,
      },
    };
  } catch {
    return defaults;
  }
}

function readCustomSentenceData(raw: string | null): { raw: unknown[]; entries: Array<{ sentence: Sentence; index: number }> } {
  if (!raw) return { raw: [], entries: [] };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { raw: [], entries: [] };
    const entries: Array<{ sentence: Sentence; index: number }> = [];
    parsed.forEach((item, index) => {
      if (typeof item !== 'object' || item === null) return;
      const sentence = item as Partial<Sentence>;
      if (
        typeof sentence.id === 'string' && sentence.id.startsWith('custom-') &&
        typeof sentence.text === 'string' && sentence.text.trim().length > 0 &&
        (sentence.direction === 'en-zh' || sentence.direction === 'zh-en') &&
        (sentence.difficulty === 'cet4' || sentence.difficulty === 'cet6' || sentence.difficulty === 'mixed')
      ) {
        entries.push({ sentence: item as Sentence, index });
      }
    });
    return { raw: parsed, entries };
  } catch {
    return { raw: [], entries: [] };
  }
}

function parseCustomSentences(raw: string | null): Sentence[] {
  return readCustomSentenceData(raw).entries.map(({ sentence }) => sentence);
}

function limitCustomSentences(sentences: Sentence[]): { sentences: Sentence[]; skipped: number } {
  const active: Sentence[] = [];
  let skipped = 0;
  for (const sentence of sentences) {
    if (
      sentence.text.length > MAX_TEXT_LENGTH ||
      (sentence.enOriginal?.length ?? 0) > MAX_TEXT_LENGTH ||
      (sentence.zhReference?.length ?? 0) > MAX_TEXT_LENGTH ||
      active.length >= MAX_ACTIVE_CUSTOM_SENTENCES
    ) {
      skipped++;
      continue;
    }
    active.push(sentence);
  }
  return { sentences: active, skipped };
}

function saveState(state: AppState): boolean {
  const saved = writeRaw(STATE_KEY, JSON.stringify(state));
  if (saved) emitStoreChange();
  return saved;
}

// === 外部 store：让 useSyncExternalStore 能订阅 localStorage ===
//
// 本文件不 import react，因为 route handler（src/app/api/evaluate/route.ts）
// 会通过 data.ts 间接引用它 —— server 模块里不能出现客户端 hook。
// 订阅与快照函数在这里导出，hook 本身放在 use-client-data.ts。

const listeners = new Set<() => void>();

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // 跨标签页同步
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', listener);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', listener);
    }
  };
}

/** 任何写 localStorage 之后都要调用，否则订阅方不会重新渲染 */
export function emitStoreChange(): void {
  for (const listener of listeners) listener();
}

export interface ClientData {
  state: AppState;
  /** 自定义题目数量 */
  customCount: number;
  /** 因旧数据超长或超过接口上限而暂时停用的自定义题目数量 */
  customSkipped: number;
  /** 自定义题目本体，题库页要用；内置题库在 data.ts，是静态的、不走这里 */
  customSentences: Sentence[];
}

/**
 * getSnapshot 必须对同一份底层数据返回同一个引用，否则 React 会陷入
 * "getSnapshot should be cached" 的死循环。所以按原始字符串做缓存。
 */
let snapshotCache: { key: string; data: ClientData } | null = null;

export function readClientData(): ClientData {
  const stateRaw = readRaw(STATE_KEY);
  const customRaw = readRaw(CUSTOM_KEY);
  const key = `${stateRaw ?? ''}\n${customRaw ?? ''}`;

  if (snapshotCache && snapshotCache.key === key) return snapshotCache.data;

  // 只解析一次自定义题目，数量和数组共用同一份
  const { sentences, skipped } = limitCustomSentences(parseCustomSentences(customRaw));

  const data: ClientData = {
    state: parseState(stateRaw),
    customCount: sentences.length,
    customSkipped: skipped,
    customSentences: sentences,
  };
  snapshotCache = { key, data };
  return data;
}

const serverSnapshot: ClientData = {
  state: createDefaultState(),
  customCount: 0,
  customSkipped: 0,
  customSentences: [],
};

/** 服务端快照：与客户端首帧渲染保持一致 */
export function readClientDataOnServer(): ClientData {
  return serverSnapshot;
}

export function getState(): AppState {
  return readClientData().state;
}

function cloneState(state: AppState): AppState {
  return JSON.parse(JSON.stringify(state)) as AppState;
}

export function getReferenceTranslation(sentence: Sentence): string {
  const value = sentence.direction === 'en-zh'
    ? sentence.zhReference
    : sentence.enOriginal;
  return typeof value === 'string' ? value : '';
}

function createRecordId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `record-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function recalculateStreaks(records: TranslationRecord[]): { currentStreak: number; bestStreak: number } {
  const ordered = [...records].sort((left, right) =>
    left.timestamp - right.timestamp || (left.historyIndex ?? 0) - (right.historyIndex ?? 0)
  );
  let currentStreak = 0;
  let bestStreak = 0;
  for (const record of ordered) {
    if (record.source === 'local') continue;
    currentStreak = record.score >= 70 ? currentStreak + 1 : 0;
    bestStreak = Math.max(bestStreak, currentStreak);
  }
  return { currentStreak, bestStreak };
}

function customSentenceKey(sentence: Sentence): string {
  return `${sentence.direction}:${sentence.text.trim().toLocaleLowerCase()}`;
}

export function updateSettings(
  updates: Partial<{ direction: Direction; difficulty: Difficulty; model: string }>
): { state: AppState; saved: boolean } {
  const state = cloneState(getState());
  state.settings = {
    ...state.settings,
    ...updates,
    // 模型名过白名单，别把乱七八糟的值写进存储
    model: resolveModel(updates.model ?? state.settings.model),
  };
  const saved = saveState(state);
  return { state, saved };
}

function hasReference(sentence: Sentence): boolean {
  const value = sentence.direction === 'en-zh'
    ? sentence.zhReference
    : sentence.enOriginal;
  return typeof value === 'string' && Boolean(value.trim());
}

function withReference(sentence: Sentence, reference: string): Sentence {
  return sentence.direction === 'en-zh'
    ? { ...sentence, zhReference: reference }
    : { ...sentence, enOriginal: reference };
}

export function addCustomSentences(
  items: { source: string; reference: string; direction: Direction; difficulty: string }[]
): { added: number; updated: number; skipped: number; limited: number; rejected: number; saved: boolean; sentences: Sentence[] } {
  const { raw: storedSentences, entries } = readCustomSentenceData(readRaw(CUSTOM_KEY));
  const sentences = entries.map(({ sentence }) => sentence);
  const rawIndices = entries.map(({ index }) => index);
  const now = Date.now();
  let added = 0;
  let updated = 0;
  let skipped = 0;
  let limited = 0;
  let rejected = 0;

  for (const [index, item] of items.entries()) {
    const source = item.source.trim();
    const reference = item.reference.trim();
    if (!source) continue;
    if (source.length > 4000 || reference.length > 4000) {
      rejected++;
      continue;
    }
    const key = `${item.direction}:${source.toLocaleLowerCase()}`;
    const matches = sentences
      .map((sentence, sentenceIndex) => ({ sentence, sentenceIndex }))
      .filter(({ sentence }) => customSentenceKey(sentence) === key);

    if (matches.length > 0) {
      const target = reference
        ? matches.find(({ sentence }) => !hasReference(sentence))
        : undefined;
      if (target && reference) {
        const updatedSentence = withReference(target.sentence, reference);
        sentences[target.sentenceIndex] = updatedSentence;
        storedSentences[rawIndices[target.sentenceIndex]] = updatedSentence;
        updated++;
      } else {
        skipped++;
      }
      continue;
    }

    if (sentences.length >= MAX_CUSTOM_SENTENCES) {
      limited++;
      continue;
    }

    const base: Sentence = {
      id: `custom-${now}-${index}`,
      text: source,
      direction: item.direction,
      difficulty: item.difficulty as 'cet4' | 'cet6' | 'mixed',
      vocab: [],
    };
    const sentence = item.direction === 'zh-en'
      ? { ...base, zhReference: source, enOriginal: reference || undefined }
      : { ...base, enOriginal: source, zhReference: reference || undefined };
    sentences.push(sentence);
    rawIndices.push(storedSentences.length);
    storedSentences.push(sentence);
    added++;
  }

  const saved = writeRaw(CUSTOM_KEY, JSON.stringify(storedSentences));
  if (saved) emitStoreChange();
  return { added, updated, skipped, limited, rejected, saved, sentences };
}

export function addRecord(record: TranslationRecord): { state: AppState; saved: boolean; recordId: string } {
  const state = cloneState(getState());
  const recordId = record.id ?? createRecordId();
  const historyIndex = state.progress.scoreHistory.length;
  const storedRecord: TranslationRecord = { ...record, id: recordId, historyIndex };
  state.records.unshift(storedRecord);

  // Update progress
  state.progress.totalPractices++;
  state.progress.totalScore = (state.progress.totalScore ?? 0) + storedRecord.score;
  state.progress.scoreHistory.push(storedRecord.score);
  state.progress.averageScore = Math.round(
    state.progress.totalScore / state.progress.totalPractices
  );
  state.progress.lastPracticed = Date.now();

  // 本地初评只用于即时反馈；未确认前不改变连续优秀记录。
  if (storedRecord.source !== 'local') {
    if (storedRecord.score >= 70) {
      state.progress.currentStreak++;
      if (state.progress.currentStreak > state.progress.bestStreak) {
        state.progress.bestStreak = state.progress.currentStreak;
      }
    } else {
      state.progress.currentStreak = 0;
    }
  }

  // 本地初评达标只标记为 provisional，不能据此移出错题集。
  if (storedRecord.score >= 70 && storedRecord.source !== 'local') {
    state.wrongRecords = state.wrongRecords.filter(w => w.sentenceId !== storedRecord.sentenceId);
  } else if (storedRecord.score < 70) {
    const existing = state.wrongRecords.find(w => w.sentenceId === storedRecord.sentenceId);
    if (existing) {
      existing.practiceCount++;
      existing.lastReviewed = Date.now();
      existing.id = storedRecord.id;
      existing.historyIndex = storedRecord.historyIndex;
      existing.userTranslation = storedRecord.userTranslation;
      existing.referenceTranslation = storedRecord.referenceTranslation;
      existing.score = storedRecord.score;
      existing.accuracy = storedRecord.accuracy;
      existing.fluency = storedRecord.fluency;
      existing.feedback = storedRecord.feedback;
      existing.timestamp = storedRecord.timestamp;
      existing.isWrong = true;
      existing.source = storedRecord.source ?? existing.source;
      existing.aiPending = storedRecord.aiPending ?? existing.aiPending;
      existing.difficulty = storedRecord.difficulty ?? existing.difficulty;
      existing.vocab = storedRecord.vocab ?? existing.vocab;
      existing.hints = storedRecord.hints ?? existing.hints;
      existing.exam = storedRecord.exam ?? existing.exam;
      existing.paper = storedRecord.paper ?? existing.paper;
    } else {
      state.wrongRecords.unshift({
        ...storedRecord,
        practiceCount: 1,
        lastReviewed: Date.now(),
      });
    }
  }

  const saved = saveState(state);
  return { state, saved, recordId };
}

export function updateRecordEvaluation(
  recordId: string,
  result: EvaluateResult
): { state: AppState; saved: boolean; updated: boolean } {
  const state = cloneState(getState());
  const index = state.records.findIndex((record) => record.id === recordId);
  if (index === -1) return { state, saved: false, updated: false };

  const previous = state.records[index];
  const updatedRecord: TranslationRecord = {
    ...previous,
    score: result.score,
    accuracy: result.accuracy,
    fluency: result.fluency,
    feedback: result.feedback,
    referenceTranslation: result.reference.trim() || previous.referenceTranslation,
    vocab: result.vocab ?? previous.vocab,
    source: result.source,
    aiPending: result.aiPending,
    isWrong: result.score < 70,
  };
  state.records[index] = updatedRecord;
  state.progress.totalScore = (state.progress.totalScore ?? 0) + result.score - previous.score;
  if (previous.historyIndex !== undefined && previous.historyIndex < state.progress.scoreHistory.length) {
    state.progress.scoreHistory[previous.historyIndex] = result.score;
  }
  state.progress.averageScore = state.progress.totalPractices > 0
    ? Math.round(state.progress.totalScore / state.progress.totalPractices)
    : 0;
  const streaks = recalculateStreaks(state.records);
  state.progress.currentStreak = streaks.currentStreak;
  state.progress.bestStreak = streaks.bestStreak;

  const isNewerAttempt = (candidate: TranslationRecord, target: TranslationRecord) => {
    if (candidate.id === target.id) return false;
    if (candidate.historyIndex !== undefined && target.historyIndex !== undefined &&
        candidate.historyIndex !== target.historyIndex) {
      return candidate.historyIndex > target.historyIndex;
    }
    if (candidate.timestamp !== target.timestamp) return candidate.timestamp > target.timestamp;
    return Boolean(candidate.id && target.id);
  };
  const canReconcileWrongRecord = (record: WrongRecord) => {
    if (record.id && previous.id) return record.id === previous.id;
    if (!record.id && !previous.id) return previous.timestamp >= record.timestamp;
    return !isNewerAttempt(record, previous);
  };

  if (result.score >= 70 && result.source !== 'local') {
    state.wrongRecords = state.wrongRecords.filter((record) =>
      record.sentenceId !== previous.sentenceId || !canReconcileWrongRecord(record)
    );
  } else if (result.score < 70) {
    const existing = state.wrongRecords.find((record) => record.sentenceId === previous.sentenceId);
    if (existing && canReconcileWrongRecord(existing)) {
      if (previous.score >= 70) existing.practiceCount++;
      existing.id = updatedRecord.id;
      existing.historyIndex = updatedRecord.historyIndex;
      existing.userTranslation = updatedRecord.userTranslation;
      existing.referenceTranslation = updatedRecord.referenceTranslation;
      existing.score = updatedRecord.score;
      existing.accuracy = updatedRecord.accuracy;
      existing.fluency = updatedRecord.fluency;
      existing.feedback = updatedRecord.feedback;
      existing.timestamp = updatedRecord.timestamp;
      existing.isWrong = true;
      existing.source = updatedRecord.source;
      existing.aiPending = updatedRecord.aiPending;
      existing.difficulty = updatedRecord.difficulty ?? existing.difficulty;
      existing.vocab = updatedRecord.vocab ?? existing.vocab;
      existing.hints = updatedRecord.hints ?? existing.hints;
      existing.exam = updatedRecord.exam ?? existing.exam;
      existing.paper = updatedRecord.paper ?? existing.paper;
    } else if (!existing && !state.records.some((record) =>
      record.sentenceId === previous.sentenceId && isNewerAttempt(record, previous)
    )) {
      state.wrongRecords.unshift({
        ...updatedRecord,
        practiceCount: 1,
        lastReviewed: Date.now(),
      });
    }
  }

  const saved = saveState(state);
  return { state, saved, updated: true };
}

export function removeWrongRecord(sentenceId: string): { state: AppState; saved: boolean } {
  const state = cloneState(getState());
  state.wrongRecords = state.wrongRecords.filter(w => w.sentenceId !== sentenceId);
  const saved = saveState(state);
  return { state, saved };
}

export function clearWrongRecords(): { state: AppState; saved: boolean } {
  const state = cloneState(getState());
  state.wrongRecords = [];
  const saved = saveState(state);
  return { state, saved };
}

export function resetAllData(): { state: AppState; saved: boolean } {
  const fresh = createDefaultState();
  const saved = saveState(fresh);
  return { state: fresh, saved };
}

export function getScoreDistribution(records: TranslationRecord[]): Record<number, number> {
  const dist: Record<number, number> = {};
  records.forEach(r => {
    const band = Math.floor(r.score / 10) * 10;
    dist[band] = (dist[band] || 0) + 1;
  });
  return dist;
}

export function getDirectionStats(records: TranslationRecord[]): {
  enZh: { count: number; avg: number };
  zhEn: { count: number; avg: number };
} {
  const enZh = records.filter(r => r.direction === 'en-zh');
  const zhEn = records.filter(r => r.direction === 'zh-en');

  const avg = (list: TranslationRecord[]) =>
    list.length ? Math.round(list.reduce((s, r) => s + r.score, 0) / list.length) : 0;

  return {
    enZh: { count: enZh.length, avg: avg(enZh) },
    zhEn: { count: zhEn.length, avg: avg(zhEn) },
  };
}

export function getRecentRecords(
  records: TranslationRecord[],
  days: number = 7
): TranslationRecord[] {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  return records.filter(r => r.timestamp > cutoff);
}
