// Pure helpers for reporting plays to YouTube Music history (history.ts).
// No imports, so Node can test them directly:
// node scripts/test-history-logic.mjs

export interface QueuedPlay {
  videoId: string
  // When the play was counted (ms epoch). YouTube does not take this time:
  // a play flushed later shows up in the history at flush time.
  at: number
  // One id per play, made by the renderer when the play starts. The same
  // play reported twice (a repeated IPC call) is one entry; two plays of
  // the same track (repeat-one loops) are two.
  playId: string
  // Flushes in which sending this entry failed for a reason tied to the
  // entry (see flushFailure).
  attempts: number
  // Key (channel id or `em:` email key) of the Google account the play
  // was counted under. Missing in queues written before 1.13.0.
  account?: string
}

export const QUEUE_CAP = 200
export const QUEUE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
// A queued play that failed this many flushes is dropped.
export const MAX_ATTEMPTS = 5
// Failed entries in a row after which a flush stops: several different
// tracks failing the same way point to the session, not to the tracks.
export const FLUSH_MAX_CONSECUTIVE_FAILURES = 3

const VIDEO_ID_RE = /^[\w-]{11}$/
const PLAY_ID_RE = /^[\w-]{8,64}$/
const CPN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

// Client playback nonce: 16 chars from [A-Za-z0-9_-], the same shape the
// web player, ytmusicapi and yt-dlp generate. 64 symbols, so `byte & 63` is
// uniform over random bytes.
export function makeCpn(randomBytes: (n: number) => Uint8Array = defaultRandomBytes): string {
  const bytes = randomBytes(16)
  let out = ''
  for (let i = 0; i < 16; i++) out += CPN_ALPHABET[(bytes[i] ?? 0) & 63]
  return out
}

function defaultRandomBytes(n: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(n))
}

// What a /player response says about playback tracking.
export type PlayerTracking =
  | { kind: 'ok'; baseUrl: string }
  // The video does not exist or is blocked: reporting it can never work.
  | { kind: 'unavailable'; status: string }
  // No tracking URL for another reason (login required, odd response).
  | { kind: 'missing'; status: string }

export function readPlayerTracking(response: unknown): PlayerTracking {
  const r = (response ?? {}) as Record<string, unknown>
  const playability = (r.playabilityStatus ?? {}) as Record<string, unknown>
  const status = typeof playability.status === 'string' ? playability.status : ''
  const tracking = (r.playbackTracking ?? {}) as Record<string, unknown>
  const playback = (tracking.videostatsPlaybackUrl ?? {}) as Record<string, unknown>
  const baseUrl = playback.baseUrl
  if (typeof baseUrl === 'string' && baseUrl.startsWith('https://')) return { kind: 'ok', baseUrl }
  if (status === 'ERROR' || status === 'UNPLAYABLE') return { kind: 'unavailable', status }
  return { kind: 'missing', status }
}

function isYouTubeHost(host: string): boolean {
  return host === 'youtube.com' || host.endsWith('.youtube.com')
}

// The playback ping, built the way ytmusicapi's add_history_item does: the
// tracking URL from /player keeps its own query, plus ver=2, c=WEB_REMIX and
// a fresh cpn. `host` picks where it goes: 'music' moves it to
// music.youtube.com (same origin as the proxy page, like youtubei.js's
// TrackInfo.addToWatchHistory), 'original' keeps the host YouTube gave
// (s.youtube.com). For a non-default account (authUser > 0) authuser=<n> is
// added, so the multi-login cookies the page sends are read for that
// account and not for account 0. Returns null for anything that is not an
// https youtube.com /api/stats/ URL.
export function buildPlaybackPingUrl(
  baseUrl: string,
  cpn: string,
  authUser: number,
  host: 'music' | 'original' = 'music'
): string | null {
  let u: URL
  try {
    u = new URL(baseUrl)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || !isYouTubeHost(u.hostname)) return null
  if (!u.pathname.startsWith('/api/stats/')) return null
  if (host === 'music') u.hostname = 'music.youtube.com'
  u.searchParams.set('ver', '2')
  u.searchParams.set('c', 'WEB_REMIX')
  u.searchParams.set('cpn', cpn)
  const n = Number.isInteger(authUser) && authUser > 0 ? authUser : 0
  if (n > 0 && !u.searchParams.has('authuser')) u.searchParams.set('authuser', String(n))
  return u.toString()
}

export function isPlayId(raw: unknown): raw is string {
  return typeof raw === 'string' && PLAY_ID_RE.test(raw)
}

// What to do with a play whose report failed, by error code. Only a
// failure that says the video itself is wrong (gone, blocked, a bad id)
// drops the entry. Everything else stays queued: no network, a timeout, a
// session that a refresh will heal, YouTube throttling, a server error, the
// account index changing between /player and the ping, a session refresh
// that retired the page the report ran on, and any failure we can't
// classify ('unknown'): an unrecognised load error of the proxy page must
// not wipe the queue.
export function failureAction(code: string): 'keep' | 'drop' {
  switch (code) {
    case 'unavailable':
    case 'invalid':
      return 'drop'
    default:
      return 'keep'
  }
}

// Failures that say nothing about the entry itself: the entries behind it
// would fail the same way, so the flush stops and the entry is not charged
// an attempt.
const GLOBAL_FAILURES = new Set(['network', 'timeout', 'rate-limited', 'account-changed', 'session-refreshed'])
// Failures that may be tied to the entry or to the session. They are
// charged only once the session is proven to work (see flushFailure).
// Everything that is neither global nor a definite "the video is wrong"
// ('unavailable' / 'invalid') falls in this group, 'unknown' included.
function entryOrSessionFailure(code: string): boolean {
  return !GLOBAL_FAILURES.has(code) && failureAction(code) === 'keep'
}

export interface FlushFailure {
  // 'keep' (with `attempts` as the new count) or 'drop'.
  entry: 'keep' | 'drop'
  attempts: number
  // The flush ends here; the remaining entries wait for the next one.
  stop: boolean
  // Counts towards FLUSH_MAX_CONSECUTIVE_FAILURES.
  charged: boolean
}

// One queued entry failed during a flush. `consecutive`: charged failures
// right before it in this flush. `sessionProven`: another entry was sent
// earlier in this same flush (or, for the flush started right after a live
// report went out, that report), so the session works.
//
// auth and http may be tied to the entry or to the whole session (stale
// cookies whose refresh failed, a locked browser cookie store, a long
// server outage). Before the session is proven they say nothing about the
// entry: the flush stops and nothing is charged, so plays are not dropped
// while the session is broken. Once proven, the failure costs the entry an
// attempt and the flush goes on with the next entries, so one entry that
// never works can't hold up the rest; after MAX_ATTEMPTS it is dropped.
// An entry that always fails with auth/http and sits first in the queue
// is therefore charged only by the after-report flushes; without live
// reports going out it waits for the 7-day prune.
export function flushFailure(
  code: string,
  attempts: number,
  consecutive: number,
  sessionProven: boolean
): FlushFailure {
  if (GLOBAL_FAILURES.has(code)) return { entry: 'keep', attempts, stop: true, charged: false }
  if (entryOrSessionFailure(code) && !sessionProven) {
    return { entry: 'keep', attempts, stop: true, charged: false }
  }
  if (failureAction(code) === 'drop') return { entry: 'drop', attempts, stop: false, charged: false }
  const next = attempts + 1
  return {
    entry: next >= MAX_ATTEMPTS ? 'drop' : 'keep',
    attempts: next,
    stop: consecutive + 1 >= FLUSH_MAX_CONSECUTIVE_FAILURES,
    charged: true
  }
}

// Why a report on a pinned page failed, as far as starting over goes:
// 'broken': the pinned page had no usable ytcfg (it was retired);
// 'refreshed': a session refresh retired it mid-call; 'other': anything else.
export type PinnedFailure = 'broken' | 'refreshed' | 'other'

// Runs one report on a pinned page and starts it over on a fresh pin, at
// most once per reason: a broken page (the rerun is told so via
// `brokenRetried`: a second broken page is an auth error) and a session
// refresh. Never retries in place: every run gets its own pin, released
// when the run ends.
export async function runOnFreshPin<P extends { release(): void }, T>(
  pin: () => Promise<P>,
  run: (p: P, brokenRetried: boolean) => Promise<T>,
  classify: (err: unknown) => PinnedFailure
): Promise<T> {
  let brokenRetried = false
  let refreshRetried = false
  for (;;) {
    const p = await pin()
    try {
      return await run(p, brokenRetried)
    } catch (err) {
      const kind = classify(err)
      if (kind === 'broken' && !brokenRetried) {
        brokenRetried = true
        continue
      }
      if (kind === 'refreshed' && !refreshRetried) {
        refreshRetried = true
        continue
      }
      throw err
    } finally {
      p.release()
    }
  }
}

// Reads the queue file's parsed JSON. Anything malformed is skipped. An
// entry without a play id gets one made from its track and time.
export function parseQueue(raw: unknown): QueuedPlay[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown }).entries)
      ? (raw as { entries: unknown[] }).entries
      : []
  const out: QueuedPlay[] = []
  for (const e of list) {
    if (!e || typeof e !== 'object') continue
    const { videoId, at, playId, attempts, account } = e as Record<string, unknown>
    if (typeof videoId !== 'string' || !VIDEO_ID_RE.test(videoId)) continue
    if (typeof at !== 'number' || !Number.isFinite(at)) continue
    out.push({
      videoId,
      at,
      playId: isPlayId(playId) ? playId : `${videoId}-${Math.trunc(Math.abs(at))}`,
      attempts: typeof attempts === 'number' && Number.isInteger(attempts) && attempts > 0 ? attempts : 0,
      ...(isAccountTag(account) ? { account } : {})
    })
  }
  return out
}

// Oldest first, nothing older than 7 days, at most QUEUE_CAP entries (the
// newest are kept).
export function pruneQueue(entries: readonly QueuedPlay[], now: number): QueuedPlay[] {
  const fresh = entries.filter((e) => now - e.at <= QUEUE_MAX_AGE_MS)
  fresh.sort((a, b) => a.at - b.at)
  return fresh.length > QUEUE_CAP ? fresh.slice(fresh.length - QUEUE_CAP) : fresh
}

// Removes one entry by play id. Returns a new array.
export function removeQueued(entries: readonly QueuedPlay[], playId: string): QueuedPlay[] {
  return entries.filter((e) => e.playId !== playId)
}

// Sets the attempt count of one entry. Returns a new array.
export function setAttempts(entries: readonly QueuedPlay[], playId: string, attempts: number): QueuedPlay[] {
  return entries.map((e) => (e.playId === playId ? { ...e, attempts } : e))
}

// Adds a play unless an entry with the same play id is already queued
// (only the same play reported twice is merged, never two plays of one
// track). Returns a new array.
export function enqueuePlay(
  entries: readonly QueuedPlay[],
  videoId: string,
  at: number,
  playId: string,
  account?: string | null
): QueuedPlay[] {
  if (entries.some((e) => e.playId === playId)) return pruneQueue(entries, at)
  const entry: QueuedPlay = { videoId, at, playId, attempts: 0 }
  if (isAccountTag(account)) entry.account = account
  return pruneQueue([...entries, entry], at)
}

function isAccountTag(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 128
}

// Who a flush would send to right now. `active`: key of the account at the
// active index per the last account discovery, null while unknown
// (discovery running or failed). `known`: signed-in accounts in that list.
// `activeIsBrand`: the active identity is a brand channel, not the Google
// account itself.
export interface ActiveAccount {
  active: string | null
  known: number
  activeIsBrand?: boolean
}

// Whether a queued play may go out to the active account. A play belongs
// to the account it was counted under and is never sent to another one
// (the browser may now be signed in to someone else at the same index).
// 'hold': who would receive it is not known yet, so the flush waits.
// Plays queued before entries carried an account go out only when the
// browser has exactly one Google account, the only case where it can't be
// someone else's, and only to that account's own identity: they were counted
// before brand channels could be selected.
export function accountVerdict(entryAccount: string | undefined, a: ActiveAccount): 'send' | 'drop' | 'hold' {
  if (a.active === null) return 'hold'
  if (entryAccount === undefined) return a.known === 1 && !a.activeIsBrand ? 'send' : 'drop'
  return entryAccount === a.active ? 'send' : 'drop'
}

// A flush that would hold (active account unknown) may start an account
// discovery itself when the last one failed or none ever ran: otherwise
// plays queued offline wait until a restart, because nothing else re-runs
// discovery once the network is back. At most once per this interval.
export const ACCOUNT_RECHECK_INTERVAL_MS = 5 * 60 * 1000

export function accountRecheckDue(
  a: { active: string | null; needsDiscovery?: boolean },
  now: number,
  lastAt: number | null
): boolean {
  if (a.active !== null || a.needsDiscovery !== true) return false
  return lastAt === null || now - lastAt >= ACCOUNT_RECHECK_INTERVAL_MS || now < lastAt
}

// Video ids of the first `limit` rows of a /browse FEmusic_history
// response, in page order (dev probe).
export function historyTopIds(response: unknown, limit = 5): string[] {
  const ids: string[] = []
  const walk = (node: unknown): void => {
    if (ids.length >= limit || !node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const n of node) walk(n)
      return
    }
    const obj = node as Record<string, unknown>
    const row = obj.musicResponsiveListItemRenderer as Record<string, unknown> | undefined
    if (row && typeof row === 'object') {
      const id = rowVideoId(row)
      // Repeats are kept: the history lists each play.
      if (id) ids.push(id)
      return
    }
    for (const v of Object.values(obj)) walk(v)
  }
  walk(response)
  return ids.slice(0, limit)
}

function rowVideoId(row: Record<string, unknown>): string | null {
  const pid = (row.playlistItemData as { videoId?: unknown } | undefined)?.videoId
  if (typeof pid === 'string' && VIDEO_ID_RE.test(pid)) return pid
  let found: string | null = null
  const walk = (node: unknown): void => {
    if (found || !node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const n of node) walk(n)
      return
    }
    const obj = node as Record<string, unknown>
    const we = obj.watchEndpoint as { videoId?: unknown } | undefined
    if (we && typeof we.videoId === 'string' && VIDEO_ID_RE.test(we.videoId)) {
      found = we.videoId
      return
    }
    for (const v of Object.values(obj)) walk(v)
  }
  walk(row)
  return found
}
