// Decides when a play of a track counts for YouTube Music history. Pure, so
// Node can test it: node scripts/test-play-count.mjs
//
// A play counts once the track has actually played for 30 s of the audio
// clock (tracks shorter than 60 s: half their duration). Fed by timeupdate of
// the ACTIVE <audio> element: small forward steps while playing add up,
// jumps (seeks either way, a reload) and paused time add nothing. A play
// counts once; beginPlay starts a new one (a new track, a replay from the
// start, a repeat-one loop). A seek back within the same play does not.

export const COUNT_SECONDS = 30
export const SHORT_TRACK_SECONDS = 60
// timeupdate fires every ~250 ms; a larger forward step is a seek.
const MAX_STEP_SECONDS = 2

const VIDEO_ID_RE = /^[\w-]{11}$/

export interface PlayCount {
  videoId: string | null
  played: number
  last: number
  counted: boolean
}

export function createPlayCount(): PlayCount {
  return { videoId: null, played: 0, last: -1, counted: false }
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
export function beginPlay(s: PlayCount, videoId: string | null): void {
  s.videoId = isReportableId(videoId) ? videoId : null
  s.played = 0
  s.last = -1
  s.counted = false
}

// One timeupdate. Returns the video id the moment the play counts, else
// null.
export function notePlayProgress(
  s: PlayCount,
  currentTime: number,
  paused: boolean,
  duration: number
): string | null {
  if (!Number.isFinite(currentTime)) return null
  const last = s.last
  s.last = currentTime
  if (!s.videoId || s.counted || last < 0 || paused) return null
  const d = currentTime - last
  if (d <= 0 || d >= MAX_STEP_SECONDS) return null
  s.played += d
  if (s.played + 1e-9 < countThreshold(duration)) return null
  s.counted = true
  return s.videoId
}
