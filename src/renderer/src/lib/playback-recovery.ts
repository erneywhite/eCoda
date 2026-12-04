// Pure recovery rules for media errors, stalls and failed resolves.
// No imports, erasable TS only (loaded directly by
// `node scripts/test-playback-recovery.mjs`).

// Fresh re-resolves allowed per track inside RECOVER_WINDOW_MS.
export const MAX_RECOVER_ATTEMPTS = 2
export const RECOVER_WINDOW_MS = 60_000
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
  firstAt: number
}

export function decideRecovery(
  s: RecoveryState | null,
  trackGen: number,
  now: number
): { action: 'retry' | 'give-up'; next: RecoveryState } {
  if (!s || s.trackGen !== trackGen || now - s.firstAt > RECOVER_WINDOW_MS) {
    return { action: 'retry', next: { trackGen, attempts: 1, firstAt: now } }
  }
  if (s.attempts < MAX_RECOVER_ATTEMPTS) {
    return { action: 'retry', next: { ...s, attempts: s.attempts + 1 } }
  }
  return { action: 'give-up', next: s }
}

// `streak` counts consecutive failures including the current one.
export function autoSkipDecision(streak: number): 'skip' | 'stop' {
  return streak < MAX_AUTO_SKIPS ? 'skip' : 'stop'
}
