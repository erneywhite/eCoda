// Google account index (X-Goog-AuthUser / ?authuser=N) used for every
// YouTube request: the page proxy, youtubei.js and yt-dlp. 0 is the
// browser's default account. accounts.ts decides the value; change it only
// through setActiveAuthUser in token-harvest.ts, which also retires the
// pages loaded for the previous index.
//
// Pure module: no imports.

let active = 0

export function getActiveAuthUser(): number {
  return active
}

export function normalizeAuthUser(n: unknown): number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 100 ? n : 0
}

// Returns true when the value changed.
export function storeActiveAuthUser(n: number): boolean {
  const v = normalizeAuthUser(n)
  if (v === active) return false
  active = v
  return true
}
