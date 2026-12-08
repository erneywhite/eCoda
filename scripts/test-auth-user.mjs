// Tests for src/main/auth-user.ts: the active identity (account index +
// brand pageId) and the delegation decision of the page proxy.
// Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-auth-user.mjs
import assert from 'node:assert/strict'
import {
  delegationFor,
  getActiveAuthUser,
  getActiveIdentity,
  getActivePageId,
  normalizePageId,
  sameIdentity,
  storeActiveAuthUser,
  storeActiveIdentity
} from '../src/main/auth-user.ts'

const PAGE = '1'.repeat(21)

// normalizePageId: digits only, 1..30 long.
assert.equal(normalizePageId(PAGE), PAGE)
assert.equal(normalizePageId('7'), '7')
assert.equal(normalizePageId(''), null)
assert.equal(normalizePageId('12a'), null)
assert.equal(normalizePageId(' 12'), null)
assert.equal(normalizePageId('1'.repeat(31)), null)
assert.equal(normalizePageId(12), null)
assert.equal(normalizePageId(null), null)
assert.equal(normalizePageId("1'; alert(1)"), null)

// Store: a change of either part is a change.
assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: null })
assert.equal(storeActiveIdentity(0, null), false)
assert.equal(storeActiveIdentity(0, PAGE), true, 'another brand on the same index is a change')
assert.equal(getActivePageId(), PAGE)
assert.equal(storeActiveIdentity(0, PAGE), false)
assert.equal(storeActiveIdentity(2, PAGE), true)
assert.equal(getActiveAuthUser(), 2)
// The plain index setter means the Google account itself.
assert.equal(storeActiveAuthUser(2), true)
assert.deepEqual(getActiveIdentity(), { authUser: 2, pageId: null })
// Garbage is normalized, never stored as is.
assert.equal(storeActiveIdentity(-1, 'x'), true)
assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: null })

assert.equal(sameIdentity({ authUser: 1, pageId: null }, { authUser: 1, pageId: null }), true)
assert.equal(sameIdentity({ authUser: 1, pageId: PAGE }, { authUser: 1, pageId: null }), false)
assert.equal(sameIdentity({ authUser: 1, pageId: PAGE }, { authUser: 2, pageId: PAGE }), false)
assert.equal(sameIdentity({ authUser: 1, pageId: undefined }, { authUser: 1, pageId: null }), true)

// Delegation: a normal call acts for the window's brand; a discovery probe
// (explicit index) never does, even for the window's own index.
assert.deepEqual(delegationFor({ callAuthUser: null, windowIdentity: { authUser: 1, pageId: PAGE } }), {
  onBehalfOfUser: PAGE
})
assert.deepEqual(delegationFor({ callAuthUser: null, windowIdentity: { authUser: 1, pageId: null } }), {
  onBehalfOfUser: null
})
assert.deepEqual(delegationFor({ callAuthUser: 1, windowIdentity: { authUser: 1, pageId: PAGE } }), {
  onBehalfOfUser: null
})
assert.deepEqual(delegationFor({ callAuthUser: 0, windowIdentity: { authUser: 1, pageId: PAGE } }), {
  onBehalfOfUser: null
})
assert.deepEqual(delegationFor({ callAuthUser: null, windowIdentity: { authUser: 0, pageId: 'bad' } }), {
  onBehalfOfUser: null
})

console.log('auth-user: all tests passed')
