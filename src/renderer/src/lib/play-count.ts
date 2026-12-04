// Decides when a play of a track counts for YouTube Music history. Pure, so
// Node can test it: node scripts/test-play-count.mjs
//
// A play counts once the track has actually played for 30 s of the audio
// clock (tracks shorter than 60 s: half their duration). Fed by timeupdate of
// the ACTIVE <audio> element: small forward steps while playing add up,
// jumps (seeks either way, a reload) and paused time add nothing. A play
// counts once; beginPlay starts a new one (a new track, a replay from the
// start, a repeat-one loop, Play on a track that ended, a seek back to the
// start of a track that ended or already counted). Any other seek back
// within the same play does not.
//
// The tracker runs even with the history setting off: a play that passed
// the threshold while it was off stays counted (not reported) when the
// setting is turned on mid-track.

export const COUNT_SECONDS = 30
export const SHORT_TRACK_SECONDS = 60
// Share of the span before a crossfade that an outgoing track must have
// played to count (see settleOutgoing).
export const CROSSFADE_SHARE = 0.9
// timeupdate fires every ~250 ms; a larger forward step is a seek.
const MAX_STEP_SECONDS = 2
// One typical timeupdate step. The first step of a play is never counted
// (there is no previous position yet), so settleOutgoing allows for it.
export const TIMEUPDATE_SLACK_SECONDS = 0.3

const VIDEO_ID_RE = /^[\w-]{11}$/
const PLAY_ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export interface PlayCount {
  videoId: string | null
  // Identifies this play for main's queue (dedupe of a repeated report).
  playId: string
  played: number
  last: number
  counted: boolean
  // Restored session position this play started from, until it is checked
  // against the threshold (needs the duration); 0 otherwise.
  resumedFrom: number
}

export interface CountedPlay {
  videoId: string
  playId: string
}

export function createPlayCount(): PlayCount {
  return { videoId: null, playId: '', played: 0, last: -1, counted: false, resumedFrom: 0 }
}

// 16 chars from [A-Za-z0-9_-].
export function makePlayId(randomBytes: (n: number) => Uint8Array = defaultRandomBytes): string {
  const bytes = randomBytes(16)
  let out = ''
  for (let i = 0; i < 16; i++) out += PLAY_ID_ALPHABET[(bytes[i] ?? 0) & 63]
  return out
}

function defaultRandomBytes(n: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(n))
}

// Seconds of real playback after which the play counts.
export function countThreshold(duration: number): number {
  if (Number.isFinite(duration) && duration > 0 && duration < SHORT_TRACK_SECONDS) return duration / 2
  return COUNT_SECONDS
}

// Real video ids only: unavailable rows carry synthetic "__unavail__…" ids.
export function isReportableId(id: unknown): id is string {
  return typeof id === 'string' && VIDEO_ID_RE.test(id)
}

// A new play of `videoId` starts now (null: nothing to count).
// `resumedAt`: a session restored at startup continues the play that was
// running before the app quit. At or past the threshold that play was
// already counted then, so it is not counted again; below it, counting
// goes on from the restored position.
export function beginPlay(s: PlayCount, videoId: string | null, resumedAt = 0): void {
  s.videoId = isReportableId(videoId) ? videoId : null
  s.playId = s.videoId ? makePlayId() : ''
  const from = Number.isFinite(resumedAt) && resumedAt > 0 ? resumedAt : 0
  s.played = from
  s.last = -1
  s.counted = false
  s.resumedFrom = from
}

function counted(s: PlayCount): CountedPlay | null {
  if (!s.videoId) return null
  s.counted = true
  return { videoId: s.videoId, playId: s.playId }
}

// One timeupdate. Returns the play the moment it counts, else null.
export function notePlayProgress(
  s: PlayCount,
  currentTime: number,
  paused: boolean,
  duration: number
): CountedPlay | null {
  if (!Number.isFinite(currentTime)) return null
  // A restored play is settled once the duration is known, or right away
  // when it was restored at COUNT_SECONDS or later (no threshold is higher).
  const from = s.resumedFrom
  if (from > 0 && ((Number.isFinite(duration) && duration > 0) || from + 1e-9 >= COUNT_SECONDS)) {
    s.resumedFrom = 0
    // Counted before the app quit: latch without reporting again.
    if (from + 1e-9 >= countThreshold(duration)) s.counted = true
  }
  const last = s.last
  s.last = currentTime
  if (!s.videoId || s.counted || last < 0 || paused) return null
  const d = currentTime - last
  if (d <= 0 || d >= MAX_STEP_SECONDS) return null
  s.played += d
  // Not settled yet: progress adds up, the report waits for the duration.
  // Played time at COUNT_SECONDS settles it anyway: no threshold is
  // higher, so a source whose duration never becomes finite still counts.
  if (s.resumedFrom > 0) {
    if (s.played + 1e-9 < COUNT_SECONDS) return null
    s.resumedFrom = 0
  }
  if (s.played + 1e-9 < countThreshold(duration)) return null
  return counted(s)
}

// The track is about to become the outgoing side of a crossfade (the
// tracker moves on to the incoming one). A short track with a long fade
// never reaches its threshold before the fade starts, though it played
// through: it counts once it played min(threshold, CROSSFADE_SHARE of the
// span before the fade), less one timeupdate step for the first step that
// is never counted (never below 0).
export function settleOutgoing(s: PlayCount, duration: number, crossfadeSeconds: number): CountedPlay | null {
  if (!s.videoId || s.counted || s.resumedFrom > 0) return null
  if (!Number.isFinite(duration) || duration <= 0) return null
  const fade = Number.isFinite(crossfadeSeconds) && crossfadeSeconds > 0 ? crossfadeSeconds : 0
  const span = Math.max(0, duration - fade)
  const share = Math.min(countThreshold(duration), CROSSFADE_SHARE * span)
  if (share <= 0) return null
  const need = Math.max(0, share - TIMEUPDATE_SLACK_SECONDS)
  if (s.played + 1e-9 < need) return null
  return counted(s)
}
