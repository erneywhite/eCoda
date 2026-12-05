// Tests for src/main/validate.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-validate.mjs
import assert from 'node:assert/strict'
import { isVideoId, removeActionFor, UNAVAILABLE_ROW_PREFIX } from '../src/main/validate.ts'

const ID = 'dQw4w9WgXcQ'
const SET = '56B44F6D10557CC6'

assert.equal(isVideoId(ID), true)
assert.equal(isVideoId('short'), false)
assert.equal(isVideoId(42), false)

// A normal row: setVideoId + removedVideoId.
assert.deepEqual(removeActionFor(ID, SET), { action: 'ACTION_REMOVE_VIDEO', setVideoId: SET, removedVideoId: ID })
// An unavailable row (synthetic id): setVideoId alone.
assert.deepEqual(removeActionFor(`${UNAVAILABLE_ROW_PREFIX}${SET}`, SET), {
  action: 'ACTION_REMOVE_VIDEO',
  setVideoId: SET
})
// The synthetic id must belong to that row.
assert.equal(removeActionFor(`${UNAVAILABLE_ROW_PREFIX}OTHER`, SET), null)
// Junk from the renderer.
assert.equal(removeActionFor(ID, ''), null)
assert.equal(removeActionFor(ID, undefined), null)
assert.equal(removeActionFor(ID, 'a b'), null)
assert.equal(removeActionFor('nope', SET), null)
assert.equal(removeActionFor(123, SET), null)
assert.equal(removeActionFor(ID, 'x'.repeat(200)), null)

console.log('test-validate: all passed')
