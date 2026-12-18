import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';

/**
 * The one way Dealwise talks to RentCast (server only; the key never reaches the browser).
 *
 *  - Shared response cache across all users, keyed by endpoint + query, with per-endpoint expiry.
 *  - Budget: a global monthly request limit and a per-user daily limit. A request that would go
 *    over either is not sent (RentCastBudgetError), so callers can report partial results.
 *  - Usage tracking by month, endpoint and user.
 *  - Outbound pacing (RentCast allows 20 requests/second; we stay far below) and retries on
 *    429 / 5xx.
 *  - Cache and usage are saved to DEALWISE_DATA_DIR (default ./.data) so they survive restarts
 *    on a machine with a persistent disk.
 *
 * Configuration (environment variables):
 *   RENTCAST_API_KEY             required to enable RentCast
 *   RENTCAST_MONTHLY_LIMIT       requests per calendar month, all users (default 50, the free plan)
 *   RENTCAST_USER_DAILY_LIMIT    requests per user per day (default 15)
 *   RENTCAST_TTL_PROPERTIES_HOURS  property search cache (default 168 = 7 days)
 *   RENTCAST_TTL_LISTINGS_HOURS    sale listings cache (default 24)
 *   RENTCAST_TTL_AVM_HOURS         value and rent estimates cache (default 720 = 30 days)
 *   DEALWISE_DATA_DIR            where the cache and usage files live (default ./.data)
 *   RENTCAST_CACHE_MAX_MB        memory the cache may use before dropping the least recently
 *                                used responses (default 40)
 */

export const RENTCAST_BASE = 'https://api.rentcast.io/v1';
export type RentcastPath = '/properties' | '/listings/sale' | '/avm/value' | '/avm/rent/long-term';

export class RentCastBudgetError extends Error {
  constructor(
    public readonly scope: 'global' | 'user',
    message: string,
  ) {
    super(message);
  }
}
export class RentCastError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
export const rentcastConfig = () => ({
  enabled: !!process.env.RENTCAST_API_KEY,
  monthlyLimit: num(process.env.RENTCAST_MONTHLY_LIMIT, 50),
  userDailyLimit: num(process.env.RENTCAST_USER_DAILY_LIMIT, 15),
  ttlMs: {
    '/properties': num(process.env.RENTCAST_TTL_PROPERTIES_HOURS, 168) * 3600e3,
    '/listings/sale': num(process.env.RENTCAST_TTL_LISTINGS_HOURS, 24) * 3600e3,
    '/avm/value': num(process.env.RENTCAST_TTL_AVM_HOURS, 720) * 3600e3,
    '/avm/rent/long-term': num(process.env.RENTCAST_TTL_AVM_HOURS, 720) * 3600e3,
  } as Record<RentcastPath, number>,
  dataDir: process.env.DEALWISE_DATA_DIR || path.resolve('.data'),
  maxCacheBytes: Math.max(1, num(process.env.RENTCAST_CACHE_MAX_MB, 40)) * 1024 * 1024,
});

interface CacheEntry {
  at: number;
  status: number; // 200, or 404 = RentCast has nothing for this query
  total: number | null; // X-Total-Count when requested
  data: unknown;
  /** Approximate size (JSON characters), for the cache's memory cap. */
  bytes?: number;
}
interface Usage {
  month: string; // YYYY-MM
  total: number;
  byEndpoint: Record<string, number>;
  /** Per-user counts for today: { "YYYY-MM-DD": { user: n } } (only today is kept). */
  day: string;
  byUserToday: Record<string, number>;
  byUserMonth: Record<string, number>;
}

let cache = new Map<string, CacheEntry>();
let usage: Usage = blankUsage();
let loaded = false;
let saveTimer: NodeJS.Timeout | null = null;
const MAX_CACHE_ENTRIES = 3000;
let cacheBytes = 0;
const sizeOf = (e: CacheEntry) => (e.bytes ??= JSON.stringify(e.data ?? null).length + 64);

/** Drop least recently used responses until the cache is under both the entry and memory caps. */
function enforceCacheLimits() {
  const max = rentcastConfig().maxCacheBytes;
  while (cache.size > 0 && (cache.size > MAX_CACHE_ENTRIES || cacheBytes > max)) {
    const k = cache.keys().next().value!;
    cacheBytes -= sizeOf(cache.get(k)!);
    cache.delete(k);
  }
}

function blankUsage(): Usage {
  const now = new Date().toISOString();
  return { month: now.slice(0, 7), total: 0, byEndpoint: {}, day: now.slice(0, 10), byUserToday: {}, byUserMonth: {} };
}

function files() {
  const dir = rentcastConfig().dataDir;
  return { dir, cache: path.join(dir, 'rentcast-cache.json'), usage: path.join(dir, 'rentcast-usage.json') };
}

function load() {
  if (loaded) return;
  loaded = true;
  if (process.env.VITEST) return; // tests never touch disk state
  const f = files();
  try {
    usage = { ...blankUsage(), ...JSON.parse(readFileSync(f.usage, 'utf8')) };
  } catch {
    /* first run */
  }
  try {
    // Oldest first, so the least recently fetched responses are dropped first.
    const entries = Object.entries(JSON.parse(readFileSync(f.cache, 'utf8')) as Record<string, CacheEntry>).sort((a, b) => a[1].at - b[1].at);
    cache = new Map(entries);
    cacheBytes = entries.reduce((n, [, e]) => n + sizeOf(e), 0);
    enforceCacheLimits();
  } catch {
    /* first run */
  }
}

function scheduleSave() {
  if (process.env.VITEST || saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const f = files();
      mkdirSync(f.dir, { recursive: true });
      const write = (file: string, body: string) => {
        writeFileSync(`${file}.tmp`, body);
        renameSync(`${file}.tmp`, file);
      };
      write(f.usage, JSON.stringify(usage));
      write(f.cache, JSON.stringify(Object.fromEntries(cache)));
    } catch (e) {
      console.error('[rentcast] could not save cache/usage', e);
    }
  }, 2000);
}

function rollUsage() {
  const now = new Date().toISOString();
  if (usage.month !== now.slice(0, 7)) usage = blankUsage();
  if (usage.day !== now.slice(0, 10)) {
    usage.day = now.slice(0, 10);
    usage.byUserToday = {};
  }
}

/** Requests still allowed this month (global) and today (for this user). */
export function remainingBudget(user: string): { global: number; user: number } {
  load();
  rollUsage();
  const c = rentcastConfig();
  return {
    global: Math.max(0, c.monthlyLimit - usage.total),
    user: Math.max(0, c.userDailyLimit - (usage.byUserToday[user] ?? 0)),
  };
}

export function usageSnapshot() {
  load();
  rollUsage();
  const c = rentcastConfig();
  return {
    enabled: c.enabled,
    month: usage.month,
    requestsThisMonth: usage.total,
    monthlyLimit: c.monthlyLimit,
    userDailyLimit: c.userDailyLimit,
    byEndpoint: usage.byEndpoint,
    usersToday: Object.keys(usage.byUserToday).length,
    cachedResponses: cache.size,
    cacheMb: Math.round((cacheBytes / 1024 / 1024) * 10) / 10,
  };
}

/** Stable cache key: endpoint + query sorted by name. */
export function cacheKeyFor(p: RentcastPath, params: Record<string, string>): string {
  const q = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return `${p}?${q}`;
}

// ---- outbound pacing: one request at a time, at least 150 ms apart ----
let chain: Promise<unknown> = Promise.resolve();
let last = 0;
function paced<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const wait = last + 150 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    return fn();
  });
  chain = run.catch(() => undefined);
  return run;
}

export interface RcResult<T> {
  data: T | null; // null when RentCast has no data (404)
  total: number | null;
  fromCache: boolean;
  fetchedAt: string;
}

/**
 * GET a RentCast endpoint, from the shared cache when fresh. Throws RentCastBudgetError when the
 * request would exceed the monthly or per-user limit, RentCastError on API errors.
 */
export async function rcGet<T>(
  p: RentcastPath,
  params: Record<string, string>,
  opts: { user: string; signal?: AbortSignal; cacheKey?: string; allowStaleOnBudget?: boolean } = { user: 'anonymous' },
): Promise<RcResult<T>> {
  const cfg = rentcastConfig();
  const key = process.env.RENTCAST_API_KEY;
  if (!key) throw new RentCastError(0, 'RentCast is not configured on the server (RENTCAST_API_KEY).');
  load();
  const ck = opts.cacheKey ?? cacheKeyFor(p, params);
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < cfg.ttlMs[p]) {
    // Mark as recently used.
    cache.delete(ck);
    cache.set(ck, hit);
    return { data: hit.status === 200 ? (hit.data as T) : null, total: hit.total, fromCache: true, fetchedAt: new Date(hit.at).toISOString() };
  }

  rollUsage();
  const user = opts.user || 'anonymous';
  if (usage.total >= cfg.monthlyLimit || (usage.byUserToday[user] ?? 0) >= cfg.userDailyLimit) {
    // Over budget: an expired cached answer is better than none, and is labeled with its date.
    if (hit && opts.allowStaleOnBudget !== false) {
      return { data: hit.status === 200 ? (hit.data as T) : null, total: hit.total, fromCache: true, fetchedAt: new Date(hit.at).toISOString() };
    }
    const scope = usage.total >= cfg.monthlyLimit ? 'global' : 'user';
    throw new RentCastBudgetError(
      scope,
      scope === 'global'
        ? `The monthly RentCast request limit (${cfg.monthlyLimit}) has been reached.`
        : `Your daily RentCast request limit (${cfg.userDailyLimit}) has been reached. Cached searches still work.`,
    );
  }

  const url = new URL(RENTCAST_BASE + p);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const count = () => {
    usage.total++;
    usage.byEndpoint[p] = (usage.byEndpoint[p] ?? 0) + 1;
    usage.byUserToday[user] = (usage.byUserToday[user] ?? 0) + 1;
    usage.byUserMonth[user] = (usage.byUserMonth[user] ?? 0) + 1;
    scheduleSave();
  };

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 1000 * attempt));
    let r: Response;
    try {
      r = await paced(() => fetch(url, { headers: { 'X-Api-Key': key, Accept: 'application/json' }, signal: opts.signal ?? AbortSignal.timeout(30000) }));
    } catch (e) {
      lastErr = e; // network error or timeout: nothing was billed for certain, retry
      continue;
    }
    if (r.status === 429 || r.status >= 500) {
      lastErr = new RentCastError(r.status, `RentCast returned ${r.status}.`);
      continue;
    }
    count(); // any non-retryable response may be billed, so it counts
    if (r.status === 404) {
      const entry: CacheEntry = { at: Date.now(), status: 404, total: 0, data: null };
      remember(ck, entry);
      return { data: null, total: 0, fromCache: false, fetchedAt: new Date(entry.at).toISOString() };
    }
    if (!r.ok) {
      const body = await r.text().catch(() => '');
      throw new RentCastError(r.status, `RentCast returned ${r.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
    }
    const data = (await r.json()) as T;
    const totalHdr = r.headers.get('x-total-count');
    const entry: CacheEntry = { at: Date.now(), status: 200, total: totalHdr ? Number(totalHdr) : null, data };
    remember(ck, entry);
    return { data, total: entry.total, fromCache: false, fetchedAt: new Date(entry.at).toISOString() };
  }
  throw lastErr instanceof Error ? lastErr : new RentCastError(0, 'RentCast did not respond.');
}

function remember(k: string, e: CacheEntry) {
  const old = cache.get(k);
  if (old) cacheBytes -= sizeOf(old);
  cache.delete(k);
  cache.set(k, e);
  cacheBytes += sizeOf(e);
  enforceCacheLimits();
  scheduleSave();
}

/** Look up a cached response without calling RentCast. */
export function rcPeek<T>(cacheKey: string): T | null {
  load();
  const e = cache.get(cacheKey);
  return e && e.status === 200 ? (e.data as T) : null;
}

/** Tests only. */
export function __resetRentcastForTests() {
  cache = new Map();
  cacheBytes = 0;
  usage = blankUsage();
  loaded = true;
}
