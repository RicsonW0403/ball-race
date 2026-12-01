// Fixed-window request counter per key (client IP), kept in memory.
//
// The key map is bounded: once it holds maxKeys keys, new keys share one overflow
// bucket for the rest of the window. That stops a flood of spoofed or rotating
// addresses from growing memory, at the cost of limiting those requests together.

export interface RateLimitResult {
  ok: boolean
  /** Seconds until the window resets (for Retry-After). */
  retryAfterSec: number
  remaining: number
}

export interface RateLimiter {
  take(key: string, cost?: number): RateLimitResult
  readonly size: number
}

export interface RateLimitOptions {
  /** Requests allowed per key per window. 0 or less turns the limiter off. */
  limit: number
  windowMs: number
  maxKeys?: number
  now?: () => number
}

const OVERFLOW = '\u0000overflow'

export function createRateLimiter({ limit, windowMs, maxKeys = 50_000, now = Date.now }: RateLimitOptions): RateLimiter {
  let windowStart = now()
  let counts = new Map<string, number>()

  return {
    take(key: string, cost = 1): RateLimitResult {
      const t = now()
      if (t - windowStart >= windowMs) {
        windowStart = t
        counts = new Map()
      }
      const retryAfterSec = Math.max(1, Math.ceil((windowStart + windowMs - t) / 1000))
      if (limit <= 0) return { ok: true, retryAfterSec, remaining: Infinity }
      const k = counts.has(key) || counts.size < maxKeys ? key : OVERFLOW
      const n = (counts.get(k) ?? 0) + cost
      counts.set(k, n)
      return { ok: n <= limit, retryAfterSec, remaining: Math.max(0, limit - n) }
    },
    get size() {
      return counts.size
    },
  }
}
