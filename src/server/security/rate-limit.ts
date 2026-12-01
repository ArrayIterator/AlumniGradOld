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
    if (now - this.#lastSweep < 60_000) return;
    this.#lastSweep = now;
    const cutoff = now - this.#longestWindow;
    for (const [key, times] of this.#hits) if ((times.at(-1) ?? 0) <= cutoff) this.#hits.delete(key);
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
    if (cf) return cf.trim();
    const hops =
      req.headers
        .get("x-forwarded-for")
        ?.split(",")
        .map((h) => h.trim())
        .filter(Boolean) ?? [];
    const forwarded = hops.at(-Math.min(trustedProxies, hops.length));
    if (forwarded) return forwarded;
  }
  return socketIp;
}
