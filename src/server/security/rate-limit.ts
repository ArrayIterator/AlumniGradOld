/**
 * In-memory sliding-window rate limiter. The interface is storage-agnostic so a Redis/Memcached
 * backend can replace it for multi-process deployments.
 */

/** Outcome of a rate-limit check. */
export interface RateDecision {
  allowed: boolean;
  remaining: number;
  /** Seconds until the oldest hit leaves the window (0 when allowed). */
  retryAfter: number;
}

/** Storage-agnostic limiter contract. */
export interface RateLimiter {
  /** Records a hit for `key` and decides whether it is within `limit` per `windowMs`. */
  hit(key: string, limit: number, windowMs: number): RateDecision;
}

/** Per-method rate-limit budget: tighter for auth and other abuse-prone methods. */
export interface MethodRateLimit {
  limit: number;
  windowMs: number;
}

/**
 * Per-method budgets, keyed by RPC method name. Methods absent from the table use
 * the global RPC budget (`RPC_RATE` in `app.ts`); the table only tightens methods
 * that need it, so adding a method never silently weakens the global limit.
 */
export const METHOD_RATE_LIMITS: Readonly<Record<string, MethodRateLimit>> = {
  "auth.login": { limit: 20, windowMs: 15 * 60_000 },
  "member.register": { limit: 10, windowMs: 15 * 60_000 },
  "translation.scan": { limit: 10, windowMs: 60_000 },
  "translation.save": { limit: 60, windowMs: 60_000 },
};

/**
 * Checks a method against its per-method budget (falling back to the supplied
 * global budget when the method has no entry), keyed by method + client IP so one
 * abusive client cannot exhaust another client's budget.
 * @param limiter - storage backing the check.
 * @param method - RPC method name, e.g. `auth.login`.
 * @param ip - client IP, or `null` when unknown.
 * @param globalLimit - global per-IP budget used when the method has no entry.
 * @param globalWindowMs - window for the global budget.
 * @returns the rate-limit decision for this method call.
 */
export function checkMethodRateLimit(
  limiter: RateLimiter,
  method: string,
  ip: string | null,
  globalLimit: number,
  globalWindowMs: number,
): RateDecision {
  const budget = METHOD_RATE_LIMITS[method];
  const limit = budget?.limit ?? globalLimit;
  const windowMs = budget?.windowMs ?? globalWindowMs;
  return limiter.hit(`method:${method}:${ip ?? "unknown"}`, limit, windowMs);
}

/** Sliding-window log kept in process memory; stale keys are swept lazily. */
export class MemoryRateLimiter implements RateLimiter {
  #hits = new Map<string, number[]>();
  #lastSweep = 0;
  #longestWindow = 0;

  constructor(private readonly now: () => number = Date.now) {}

  hit(key: string, limit: number, windowMs: number): RateDecision {
    const now = this.now();
    this.#longestWindow = Math.max(this.#longestWindow, windowMs);
    this.#sweep(now);
    const recent = (this.#hits.get(key) ?? []).filter((t) => t > now - windowMs);
    if (recent.length >= limit) {
      this.#hits.set(key, recent);
      const oldest = recent[0] ?? now;
      return { allowed: false, remaining: 0, retryAfter: Math.ceil((oldest + windowMs - now) / 1000) };
    }
    recent.push(now);
    this.#hits.set(key, recent);
    return { allowed: true, remaining: limit - recent.length, retryAfter: 0 };
  }

  #sweep(now: number): void {
    if (now - this.#lastSweep < 60_000) {
      return;
    }
    this.#lastSweep = now;
    const cutoff = now - this.#longestWindow;
    for (const [key, times] of this.#hits) {
      if ((times.at(-1) ?? 0) <= cutoff) {
        this.#hits.delete(key);
      }
    }
  }
}

/**
 * Determines the client IP. Proxy headers are only honored when `trustedProxies > 0`, otherwise
 * any client could spoof them to evade rate limits. Each trusted proxy appends one
 * `X-Forwarded-For` hop, so the client is the entry `trustedProxies` from the end; earlier entries
 * are client-controlled.
 */
export function clientIp(req: Request, socketIp: string | null, trustedProxies: number): string | null {
  if (trustedProxies > 0) {
    const cf = req.headers.get("cf-connecting-ip");
    if (cf) {
      return cf.trim();
    }
    const hops =
      req.headers
        .get("x-forwarded-for")
        ?.split(",")
        .map((h) => h.trim())
        .filter(Boolean) ?? [];
    const forwarded = hops.at(-Math.min(trustedProxies, hops.length));
    if (forwarded) {
      return forwarded;
    }
  }
  return socketIp;
}
