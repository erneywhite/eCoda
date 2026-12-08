// Identity used for every YouTube request: the Google account index
// (X-Goog-AuthUser / ?authuser=N, 0 = the browser's default account) plus,
// for a brand channel of that Google account, its pageId (sent as
// context.user.onBehalfOfUser and X-Goog-PageId). accounts.ts decides the
// value; change it only through setActiveIdentity in token-harvest.ts, which
// also retires the pages loaded for the previous identity.
//
// yt-dlp (streams, downloads) reads only the index: playback rights belong
// to the Google account, so brands need nothing there.
//
// Pure module: no imports.

export interface Identity {
  authUser: number
  // Brand channel acted on behalf of; null = the Google account itself.
  pageId: string | null
}

let active = 0
let activePageId: string | null = null

export function getActiveAuthUser(): number {
  return active
}

export function getActivePageId(): string | null {
  return activePageId
}

export function getActiveIdentity(): Identity {
  return { authUser: active, pageId: activePageId }
}

export function normalizeAuthUser(n: unknown): number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 100 ? n : 0
}

// A brand channel's pageId is a decimal number (21 digits seen live). Kept
// as a string; anything else is null, so a bad value can never end up in a
// header or a request body.
export function normalizePageId(v: unknown): string | null {
  return typeof v === 'string' && /^\d{1,30}$/.test(v) ? v : null
}

export function sameIdentity(a: Identity, b: Identity): boolean {
  return a.authUser === b.authUser && (a.pageId ?? null) === (b.pageId ?? null)
}

// Returns true when either part changed.
export function storeActiveIdentity(authUser: number, pageId: string | null): boolean {
  const n = normalizeAuthUser(authUser)
  const p = normalizePageId(pageId)
  if (n === active && p === activePageId) return false
  active = n
  activePageId = p
  return true
}

// The Google account itself at index n (no brand channel).
export function storeActiveAuthUser(n: number): boolean {
  return storeActiveIdentity(n, null)
}

// Delegation for one InnerTube call made on a page loaded for
// `windowIdentity`. `callAuthUser` is the explicit index of an account
// discovery probe (null for normal calls): such probes always go out for
// the Google account itself, never on behalf of a brand. The page's own
// delegation fields are always stripped by the caller; this says what to
// put back.
export function delegationFor(o: {
  callAuthUser: number | null
  windowIdentity: Identity
}): { onBehalfOfUser: string | null } {
  if (o.callAuthUser !== null) return { onBehalfOfUser: null }
  return { onBehalfOfUser: normalizePageId(o.windowIdentity.pageId) }
}
