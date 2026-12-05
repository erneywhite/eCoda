// Tests for src/renderer/src/lib/playlist-reload.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-playlist-reload.mjs
import assert from 'node:assert/strict'
import { canKeepView, radioRetryAutoplay } from '../src/renderer/src/lib/playlist-reload.ts'

// Keep the view only for a reload of the list that is on screen with rows.
assert.equal(canKeepView(true, 'PL1', 'PL1', false, 600), true)
assert.equal(canKeepView(false, 'PL1', 'PL1', false, 600), false)
assert.equal(canKeepView(true, 'PL2', 'PL1', false, 600), false)
assert.equal(canKeepView(true, null, 'PL1', false, 600), false)
// An error screen or an empty view reloads the normal way.
assert.equal(canKeepView(true, 'PL1', 'PL1', true, 600), false)
assert.equal(canKeepView(true, 'PL1', 'PL1', false, 0), false)

// Radio Retry repeats the failed load's autoplay.
const id = 'radio:abc'
// "Start radio" that failed: Retry plays.
assert.equal(radioRetryAutoplay({ id, autoplay: true, userPlayGen: 4 }, id, 4), true)
// Back/Forward revisit that failed: Retry only shows the list.
assert.equal(radioRetryAutoplay({ id, autoplay: false, userPlayGen: 4 }, id, 4), false)
// The user started another play since: Retry must not cut it off.
assert.equal(radioRetryAutoplay({ id, autoplay: true, userPlayGen: 4 }, id, 5), false)
// Record of another radio, or none at all.
assert.equal(radioRetryAutoplay({ id: 'radio:x', autoplay: true, userPlayGen: 4 }, id, 4), false)
assert.equal(radioRetryAutoplay(null, id, 4), false)

console.log('playlist-reload: ok')
