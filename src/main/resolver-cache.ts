// Expire-aware cache of resolved stream URLs.
//
// googlevideo URLs carry their own expiry (`expire=<unix seconds>`, about
// 6 h out). A cached URL is reused while it still has EXPIRY_MARGIN_MS left,
// so a prefetched URL survives a long track plus a pause, and capped at
// MAX_TTL_MS because the URLs are also bound to the client IP (`ip=`), which
// can change under a laptop. URLs without a readable expiry fall back to the
// old short TTL.
//
// Pure module: no relative imports, so Node can load it directly in tests
// (scripts/test-resolver-cache.mjs).

export const FALLBACK_TTL_MS = 4 * 60_000
export const EXPIRY_MARGIN_MS = 30 * 60_000
export const MAX_TTL_MS = 3 * 60 * 60_000

// Returns the URL's expiry in ms epoch, or null when it has none (media://,
// non-https, malformed, or a value that doesn't look like unix seconds).
export function parseExpireMs(url: string): number | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'https:') return null
  let raw = u.searchParams.get('expire')
  if (raw === null) {
    // Some googlevideo URLs carry parameters as path segments.
    const m = /\/expire\/(\d+)/.exec(u.pathname)
    raw = m ? m[1] : null
  }
  if (raw === null || !/^\d{9,11}$/.test(raw)) return null
  return Number(raw) * 1000
}

// When a URL resolved at `resolvedAt` stops being served from the cache. A
// URL already close to expiry gets validUntil === resolvedAt: it is handed
// out once and never reused.
export function computeValidUntil(url: string, resolvedAt: number): number {
  const exp = parseExpireMs(url)
  if (exp === null) return resolvedAt + FALLBACK_TTL_MS
  return Math.max(resolvedAt, Math.min(exp - EXPIRY_MARGIN_MS, resolvedAt + MAX_TTL_MS))
}

export interface CachedStream<T> {
  result: T
  resolvedAt: number
  validUntil: number
  expiresAt: number | null
}

export class StreamUrlCache<T extends { streamUrl: string }> {
  private readonly now: () => number
  private readonly entries: Map<string, CachedStream<T>>

  constructor(now: () => number = Date.now) {
    this.now = now
    this.entries = new Map()
  }

  // Returns a still-valid entry; an expired one is deleted on the way.
  get(id: string): CachedStream<T> | undefined {
    const entry = this.entries.get(id)
    if (!entry) return undefined
    if (this.now() >= entry.validUntil) {
      this.entries.delete(id)
      return undefined
    }
    return entry
  }

  set(id: string, result: T, resolvedAt: number = this.now()): CachedStream<T> {
    const entry: CachedStream<T> = {
      result,
      resolvedAt,
      validUntil: computeValidUntil(result.streamUrl, resolvedAt),
      expiresAt: parseExpireMs(result.streamUrl)
    }
    this.entries.set(id, entry)
    return entry
  }

  invalidate(id: string): void {
    this.entries.delete(id)
  }

  clear(): void {
    this.entries.clear()
  }

  get size(): number {
    return this.entries.size
  }
}
