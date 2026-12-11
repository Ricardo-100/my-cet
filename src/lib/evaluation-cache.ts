import 'server-only';

import { createHash } from 'node:crypto';
import type { Direction, EvaluateResult } from './types';
import { normalizeForExactComparison } from './local-evaluate';
import { isEvaluateResult } from './evaluation-result';

export interface EvaluationTimings {
  firstRequest: number;
  continuation: number;
  parse: number;
}

export interface EvaluationRefinement {
  result: EvaluateResult;
  timings: EvaluationTimings;
}

interface CacheEntry extends EvaluationRefinement {
  expiresAt: number;
  bytes: number;
}

interface EvaluationCacheGlobal {
  cetEvaluationCacheV4?: Map<string, CacheEntry>;
  cetEvaluationInFlightV4?: Map<string, Promise<EvaluationRefinement | null>>;
}

const globalForCache = globalThis as typeof globalThis & EvaluationCacheGlobal;
const cache = globalForCache.cetEvaluationCacheV4 ??= new Map<string, CacheEntry>();
const inFlight = globalForCache.cetEvaluationInFlightV4 ??= new Map<string, Promise<EvaluationRefinement | null>>();

const MAX_ENTRIES = 500;
const MAX_ENTRY_BYTES = 64 * 1024;
const MAX_IN_FLIGHT = 8;
const TTL_MS = 10 * 60 * 1000;
const CACHE_VERSION = 'evaluation-v4';

export function createEvaluationCacheKey(input: {
  direction: Direction;
  sourceText: string;
  userTranslation: string;
  referenceTranslation: string;
  vocab?: string[];
  model: string;
}): string {
  return createHash('sha256').update(JSON.stringify([
    CACHE_VERSION,
    input.direction,
    normalizeForExactComparison(input.sourceText),
    normalizeForExactComparison(input.userTranslation),
    normalizeForExactComparison(input.referenceTranslation),
    input.vocab ?? [],
    input.model,
  ])).digest('hex');
}

export function getCachedEvaluation(key: string): EvaluationRefinement | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now() || entry.bytes > MAX_ENTRY_BYTES || !isEvaluateResult(entry.result)) {
    cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, entry);
  return {
    result: { ...entry.result, vocab: [...(entry.result.vocab ?? [])] },
    timings: { ...entry.timings },
  };
}

export function cacheEvaluation(
  key: string,
  result: EvaluateResult,
  timings: EvaluationTimings
): void {
  if (!isEvaluateResult(result)) return;
  const bytes = Buffer.byteLength(JSON.stringify(result), 'utf8');
  if (bytes > MAX_ENTRY_BYTES) return;
  cache.delete(key);
  cache.set(key, {
    result: { ...result, source: 'ai', aiPending: false, vocab: [...(result.vocab ?? [])] },
    timings: { ...timings },
    expiresAt: Date.now() + TTL_MS,
    bytes,
  });
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value as string | undefined;
    if (!oldest) break;
    cache.delete(oldest);
  }
}

export interface EvaluationReservation {
  promise: Promise<EvaluationRefinement | null>;
  start: () => void;
  cancel: () => void;
}

export function reserveEvaluation(
  key: string,
  task: () => Promise<EvaluationRefinement | null>
): EvaluationReservation | null {
  const existing = inFlight.get(key);
  if (existing) {
    return { promise: existing, start: () => {}, cancel: () => {} };
  }
  if (inFlight.size >= MAX_IN_FLIGHT) return null;

  let release!: (run: boolean) => void;
  const gate = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  const promise = gate.then((run) => run ? task() : null);
  setInFlightEvaluation(key, promise);

  let settled = false;
  return {
    promise,
    start: () => {
      if (settled) return;
      settled = true;
      release(true);
    },
    cancel: () => {
      if (settled) return;
      settled = true;
      release(false);
    },
  };
}

export function getInFlightEvaluation(key: string): Promise<EvaluationRefinement | null> | null {
  return inFlight.get(key) ?? null;
}

export function setInFlightEvaluation(key: string, promise: Promise<EvaluationRefinement | null>): void {
  inFlight.set(key, promise);
  const cleanup = () => {
    if (inFlight.get(key) === promise) inFlight.delete(key);
  };
  void promise.then(cleanup, cleanup);
}
