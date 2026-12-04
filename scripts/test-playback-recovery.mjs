// Tests for src/renderer/src/lib/playback-recovery.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-playback-recovery.mjs
import assert from 'node:assert/strict'
import {
  MAX_AUTO_SKIPS,
  MAX_RECOVER_ATTEMPTS,
  RECOVER_WINDOW_MS,
  STALL_TIMEOUT_MS,
  autoSkipDecision,
  classifyMediaError,
  decideRecovery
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

// Attempts per track.
{
  const t0 = 1_000_000
  const a = decideRecovery(null, 7, t0)
  assert.equal(a.action, 'retry')
  assert.equal(a.next.attempts, 1)
  const b = decideRecovery(a.next, 7, t0 + 1000)
  assert.equal(b.action, 'retry')
  assert.equal(b.next.attempts, 2)
  const c = decideRecovery(b.next, 7, t0 + 2000)
  assert.equal(c.action, 'give-up')
  // The window elapsed: counting starts over.
  const d = decideRecovery(b.next, 7, t0 + RECOVER_WINDOW_MS + 1000)
  assert.equal(d.action, 'retry')
  assert.equal(d.next.attempts, 1)
  // A new track starts over.
  const e = decideRecovery(b.next, 8, t0 + 2000)
  assert.equal(e.action, 'retry')
  assert.equal(e.next.attempts, 1)
  assert.equal(e.next.trackGen, 8)
}

// Auto-skip cap.
assert.equal(autoSkipDecision(1), 'skip')
assert.equal(autoSkipDecision(2), 'skip')
assert.equal(autoSkipDecision(3), 'stop')
assert.equal(autoSkipDecision(4), 'stop')

console.log('playback-recovery: all tests passed')
