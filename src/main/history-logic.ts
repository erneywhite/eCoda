// Pure helpers for reporting plays to YouTube Music history (history.ts).
// No imports, so Node can test them directly:
// node scripts/test-history-logic.mjs

export interface QueuedPlay {
  videoId: string
  // When the play was counted (ms epoch). YouTube does not take this time:
  // a play flushed later shows up in the history at flush time.
  at: number
}

export const QUEUE_CAP = 200
export const QUEUE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
// The same track counted twice within this window is one queue entry.
export const QUEUE_DEDUPE_MS = 60_000

const VIDEO_ID_RE = /^[\w-]{11}$/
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

// What to do with a play whose report failed, by error code. Retryable
// failures stay queued: no network, a timeout, a session that a refresh
// will heal, YouTube throttling or a server error. Anything that says the
// video itself is wrong drops the entry.
export function failureAction(code: string): 'keep' | 'drop' {
  switch (code) {
    case 'network':
    case 'timeout':
    case 'auth':
    case 'rate-limited':
    case 'http':
      return 'keep'
    default:
      return 'drop'
  }
}

// Reads the queue file's parsed JSON. Anything malformed is skipped.
export function parseQueue(raw: unknown): QueuedPlay[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown }).entries)
      ? (raw as { entries: unknown[] }).entries
      : []
  const out: QueuedPlay[] = []
  for (const e of list) {
    if (!e || typeof e !== 'object') continue
    const { videoId, at } = e as Record<string, unknown>
    if (typeof videoId !== 'string' || !VIDEO_ID_RE.test(videoId)) continue
    if (typeof at !== 'number' || !Number.isFinite(at)) continue
    out.push({ videoId, at })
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

// Adds a play unless the same track is already queued within
// QUEUE_DEDUPE_MS of it. Returns a new array.
export function enqueuePlay(entries: readonly QueuedPlay[], videoId: string, at: number): QueuedPlay[] {
  if (entries.some((e) => e.videoId === videoId && Math.abs(e.at - at) < QUEUE_DEDUPE_MS)) {
    return pruneQueue(entries, at)
  }
  return pruneQueue([...entries, { videoId, at }], at)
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
