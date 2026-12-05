// Tests for src/renderer/src/lib/playback-recovery.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-playback-recovery.mjs
import assert from 'node:assert/strict'
import {
  MAX_AUTO_SKIPS,
  MAX_RECOVER_ATTEMPTS,
  RECOVER_PROGRESS_SECONDS,
  STALL_TIMEOUT_MS,
  autoSkipDecision,
  classifyMediaError,
  decideRecovery,
  recoveryOnExplicitPlay
} from '../src/renderer/src/lib/playback-recovery.ts'

assert.equal(MAX_RECOVER_ATTEMPTS, 2)
assert.equal(MAX_AUTO_SKIPS, 3)
assert.equal(STALL_TIMEOUT_MS, 20_000)

// Media error classification.
assert.equal(classifyMediaError(1, 'https://x'), 'ignore')
assert.equal(classifyMediaError(2, 'https://x'), 'recover')
assert.equal(classifyMediaError(3, 'https://x'), 'recover')
assert.equal(classifyMediaError(undefined, 'https://x'), 'recover')
assert.equal(classifyMediaError(4, ''), 'ignore')

// Attempts per track: the budget refills only through real playback.
{
  const a = decideRecovery(null, 7, 0)
  assert.equal(a.action, 'retry')
  assert.equal(a.next.attempts, 1)
  const b = decideRecovery(a.next, 7, 1)
  assert.equal(b.action, 'retry')
  assert.equal(b.next.attempts, 2)
  const c = decideRecovery(b.next, 7, 2)
  assert.equal(c.action, 'give-up')
  // No playback at all between failures (a stream that never delivers):
  // give-up is reached no matter how long each cycle took.
  const s1 = decideRecovery(null, 9, 0)
  const s2 = decideRecovery(s1.next, 9, 0)
  assert.equal(decideRecovery(s2.next, 9, 0).action, 'give-up')
  // Real progress since the last attempt: counting starts over.
  const d = decideRecovery(b.next, 7, 1 + RECOVER_PROGRESS_SECONDS)
  assert.equal(d.action, 'retry')
  assert.equal(d.next.attempts, 1)
  // Progress is measured from the LAST attempt, not the first.
  const f1 = decideRecovery(null, 3, 0)
  const f2 = decideRecovery(f1.next, 3, RECOVER_PROGRESS_SECONDS - 1)
  assert.equal(f2.next.attempts, 2)
  assert.equal(decideRecovery(f2.next, 3, RECOVER_PROGRESS_SECONDS + 1).action, 'give-up')
  // A new track starts over.
  const e = decideRecovery(b.next, 8, 2)
  assert.equal(e.action, 'retry')
  assert.equal(e.next.attempts, 1)
  assert.equal(e.next.trackGen, 8)
}

// Explicit Play after a give-up: the budget starts over, so the next
// failure (e.g. the rejected play() of the errored element) re-resolves.
{
  const a = decideRecovery(null, 5, 4)
  const b = decideRecovery(a.next, 5, 4)
  const c = decideRecovery(b.next, 5, 4)
  assert.equal(c.action, 'give-up')
  // Without a reset Play would hit give-up again at once (no progress).
  assert.equal(decideRecovery(c.next, 5, 4).action, 'give-up')
  const reset = recoveryOnExplicitPlay(c.next, true, false)
  assert.equal(reset, null)
  const r = decideRecovery(reset, 5, 4)
  assert.equal(r.action, 'retry')
  assert.equal(r.next.attempts, 1)
  // A media error on the element alone also resets.
  assert.equal(recoveryOnExplicitPlay(b.next, false, true), null)
  // A plain Play on a healthy track keeps the state (no free attempts).
  assert.equal(recoveryOnExplicitPlay(b.next, false, false), b.next)
  assert.equal(recoveryOnExplicitPlay(null, false, false), null)
}

// Auto-skip cap.
assert.equal(autoSkipDecision(1), 'skip')
assert.equal(autoSkipDecision(2), 'skip')
assert.equal(autoSkipDecision(3), 'stop')
assert.equal(autoSkipDecision(4), 'stop')

console.log('playback-recovery: all tests passed')
