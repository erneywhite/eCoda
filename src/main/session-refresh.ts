// Throttled, single-flight session refresh for auth errors.
//
// When an authenticated InnerTube call comes back 401 / logged-out, the
// browser has usually rotated its YouTube cookies since our last dump. One
// refresh (re-read the browser cookies, re-import them, rebuild the proxy)
// fixes that, so withAuthRetry() refreshes once and retries the call once.
// Refreshes are shared between concurrent callers and rate-limited, so a
// burst of failing calls can't fan out into a burst of yt-dlp cookie reads.
//
// If the refresh says the browser is logged out, or the retried call is
// still rejected, the renderer gets one `auth:expired` event (through the
// onExpired callback) until the session is marked healthy again.
//
// Pure module: no imports, so Node can load it directly in tests
// (scripts/test-session-refresh.mjs). index.ts wires the real refresher.

// 'busy': the refresh could not run because a Connect / profile switch is
// rewriting the session right now (or overtook it). Says nothing about the
// session, so it is never cached: the next auth error may refresh at once.
export type RefreshOutcome = 'ok' | 'logged-out' | 'needs-access' | 'no-browser' | 'error' | 'busy'
export type ExpiredReason = 'logged-out' | 'rejected'

export const REFRESH_MIN_INTERVAL_MS = 60_000
export const FAILURE_COOLDOWN_MS = 10 * 60_000

interface RefreshConfig {
  refresher: (reason: string) => Promise<RefreshOutcome>
  onExpired: (r: ExpiredReason) => void
  // The session was marked expired and an authenticated call has since
  // succeeded (noteAuthSuccess): it works again.
  onRecovered?: () => void
  now?: () => number
}

let refresher: ((reason: string) => Promise<RefreshOutcome>) | null = null
let onExpired: (r: ExpiredReason) => void = () => {}
let onRecovered: () => void = () => {}
let now: () => number = Date.now
let inflight: Promise<RefreshOutcome> | null = null
let last: { outcome: RefreshOutcome; at: number } | null = null
let expired: ExpiredReason | null = null
// When `expired` was set (now() clock). A success of a call that started
// before it says nothing about the session after the expiry.
let expiredAt = 0

// Also resets all state, which keeps tests independent.
export function configureSessionRefresh(o: RefreshConfig): void {
  refresher = o.refresher
  onExpired = o.onExpired
  onRecovered = o.onRecovered ?? (() => {})
  now = o.now ?? Date.now
  inflight = null
  last = null
  expired = null
  expiredAt = 0
}

// Start time of an authenticated call, on this module's clock: pass it to
// noteAuthSuccess when the call succeeds.
export function authCallStarted(): number {
  return now()
}

export function refreshSession(reason: string): Promise<RefreshOutcome> {
  if (inflight) return inflight
  if (last) {
    const age = now() - last.at
    // A refresh just succeeded: the caller should simply retry.
    if (last.outcome === 'ok' && age < REFRESH_MIN_INTERVAL_MS) return Promise.resolve('ok')
    // A refresh just failed: don't hammer the browser cookie store.
    if (last.outcome !== 'ok' && age < FAILURE_COOLDOWN_MS) return Promise.resolve(last.outcome)
  }
  const run = refresher
  if (!run) return Promise.resolve('error')
  const p = (async (): Promise<RefreshOutcome> => {
    let outcome: RefreshOutcome
    try {
      outcome = await run(reason)
    } catch {
      outcome = 'error'
    }
    if (outcome !== 'busy') last = { outcome, at: now() }
    return outcome
  })().finally(() => {
    inflight = null
  })
  inflight = p
  return p
}

function isAuthError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { code?: unknown }).code === 'auth'
}

function emitExpired(r: ExpiredReason): void {
  if (expired !== null) return
  expired = r
  expiredAt = now()
  try {
    onExpired(r)
  } catch {
    // A listener failure must not change the caller's error.
  }
}

// Thrown by withAuthRetry({ retryInPlace: false }) after a successful
// refresh instead of running fn again. Detected by the duck-typed
// `sessionRefreshed` flag (other modules never use instanceof).
export class SessionRefreshedError extends Error {
  readonly sessionRefreshed = true
  constructor(detail: string) {
    super(`session refreshed: ${detail}`)
  }
}

export function isSessionRefreshed(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { sessionRefreshed?: unknown }).sessionRefreshed === true
}

export interface AuthRetryOptions {
  // false: after a successful refresh, throw SessionRefreshedError instead
  // of running fn again. For calls bound to one page (a pinned proxy): the
  // refresh retires that page and may move requests to another account, so
  // a retry on it would run with the old context. The caller starts over on
  // a fresh page.
  retryInPlace?: boolean
}

// Runs fn; on an auth error refreshes the session (shared, throttled) and
// runs fn exactly once more. Non-auth errors pass straight through.
export async function withAuthRetry<T>(fn: () => Promise<T>, opts: AuthRetryOptions = {}): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (!isAuthError(e)) throw e
    const out = await refreshSession('auth-error')
    if (out === 'logged-out') {
      emitExpired('logged-out')
      throw e
    }
    // needs-access has its own event; error / no-browser stay quiet.
    if (out !== 'ok') throw e
    if (opts.retryInPlace === false) throw new SessionRefreshedError('call not retried in place')
    try {
      return await fn()
    } catch (e2) {
      if (isAuthError(e2)) {
        // Fresh cookies and still rejected: back off like a failed refresh,
        // so later auth errors don't rerun the whole refresh every minute.
        last = { outcome: 'error', at: now() }
        emitExpired('rejected')
      }
      throw e2
    }
  }
}

// A fresh connect, disconnect or successful refresh: the session is fine
// again, so the next auth error may refresh right away and a later expiry
// is reported again.
export function markSessionHealthy(): void {
  expired = null
  last = null
}

// An authenticated call (one that checks the logged-in flag) succeeded.
// While the session was marked expired, that is proof it works again: a
// rejection that YouTube took back by itself (a few minutes of "Premium
// not detected"), or a refresh misread as a logout. Without this the flag
// stayed set for the rest of the run (history reporting suspended) because
// no later auth error would ever trigger the refresh that clears it.
//
// `startedAt` (authCallStarted): a call sent before the expiry proves
// nothing about the session after it and is ignored. The failure cooldown
// is kept: if YouTube flaps between logged-in and not, each flip must not
// start a full cookie re-read. onRecovered fires once per expired ->
// healthy transition (expired is cleared before it runs).
export function noteAuthSuccess(startedAt?: number): void {
  if (expired === null) return
  if (startedAt !== undefined && startedAt < expiredAt) return
  expired = null
  if (last !== null && last.outcome === 'ok') last = null
  try {
    onRecovered()
  } catch {
    // A listener failure must not fail the successful call.
  }
}

export function expiredReason(): ExpiredReason | null {
  return expired
}
