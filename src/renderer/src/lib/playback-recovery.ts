// Pure recovery rules for media errors, stalls and failed resolves.
// No imports, erasable TS only (loaded directly by
// `node scripts/test-playback-recovery.mjs`).

// Fresh re-resolves allowed per track before it counts as failed. The
// budget is refilled only by real playback (RECOVER_PROGRESS_SECONDS of
// audio clock since the last attempt), never by wall-clock time: a stream
// that stalls every cycle must reach give-up however slow each cycle is.
export const MAX_RECOVER_ATTEMPTS = 2
export const RECOVER_PROGRESS_SECONDS = 10
// Consecutive failed tracks auto-advance may step over before it stops.
export const MAX_AUTO_SKIPS = 3
// How long a 'waiting' element may sit without data before recovery.
export const STALL_TIMEOUT_MS = 20_000
// Seconds of real progress that count as "this track plays".
export const CONFIRM_PLAY_SECONDS = 3
// A stream URL this close to its expiry is re-resolved before resuming.
export const EXPIRY_MARGIN_MS = 60_000

// MediaError codes: 1 ABORTED, 2 NETWORK, 3 DECODE, 4 SRC_NOT_SUPPORTED.
// An empty src fires code 4 when the element is cleared, which is not a
// failure.
export function classifyMediaError(code: number | undefined, src: string): 'ignore' | 'recover' {
  if (!src) return 'ignore'
  if (code === 1) return 'ignore'
  return 'recover'
}

export interface RecoveryState {
  trackGen: number
  attempts: number
  // Seconds of real playback on this track when the last attempt started.
  progressAt: number
}

// `progress` = seconds of real playback (seeks excluded) of the current
// track so far; it only grows while the track stays committed.
export function decideRecovery(
  s: RecoveryState | null,
  trackGen: number,
  progress: number
): { action: 'retry' | 'give-up'; next: RecoveryState } {
  if (!s || s.trackGen !== trackGen || progress - s.progressAt >= RECOVER_PROGRESS_SECONDS) {
    return { action: 'retry', next: { trackGen, attempts: 1, progressAt: progress } }
  }
  if (s.attempts < MAX_RECOVER_ATTEMPTS) {
    return { action: 'retry', next: { ...s, attempts: s.attempts + 1, progressAt: progress } }
  }
  return { action: 'give-up', next: s }
}

// An explicit Play (button, Space, media key) on a track that was given up
// on, or whose element holds a media error, starts the recovery budget
// over: the user asks for a fresh attempt, and the progress-based budget
// never refills while nothing plays. Otherwise the state is kept, so Play
// can't hand out free attempts to a track that is still being tried.
export function recoveryOnExplicitPlay(
  s: RecoveryState | null,
  gaveUp: boolean,
  hasMediaError: boolean
): RecoveryState | null {
  return gaveUp || hasMediaError ? null : s
}

// `streak` counts consecutive failures including the current one.
export function autoSkipDecision(streak: number): 'skip' | 'stop' {
  return streak < MAX_AUTO_SKIPS ? 'skip' : 'stop'
}
