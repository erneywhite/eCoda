// Tests for src/main/resolver-cache.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-resolver-cache.mjs
import assert from 'node:assert/strict'
import {
  EXPIRY_MARGIN_MS,
  FALLBACK_TTL_MS,
  MAX_TTL_MS,
  StreamUrlCache,
  computeValidUntil,
  parseExpireMs
} from '../src/main/resolver-cache.ts'

const T = 1_700_000_000_000
const MIN = 60_000
const H = 60 * MIN
const sec = (ms) => Math.floor(ms / 1000)
const gv = (expireMs) =>
  `https://rr1---sn.googlevideo.com/videoplayback?expire=${sec(expireMs)}&ip=1.2.3.4`

assert.equal(FALLBACK_TTL_MS, 4 * MIN)
assert.equal(EXPIRY_MARGIN_MS, 30 * MIN)
assert.equal(MAX_TTL_MS, 3 * H)

// Expiry 6 h out: capped at 3 h.
const u6h = 'https://rr1---sn.googlevideo.com/videoplayback?expire=1700021600&ip=1.2.3.4'
assert.equal(parseExpireMs(u6h), 1_700_021_600_000)
assert.equal(computeValidUntil(u6h, T), T + 3 * H)

// Expiry 40 min out: valid for 10 min (40 - 30 margin).
assert.equal(computeValidUntil(gv(T + 40 * MIN), T), T + 10 * MIN)

// Expiry 10 min out: never reused.
assert.equal(computeValidUntil(gv(T + 10 * MIN), T), T)

// No expiry: fallback TTL.
assert.equal(computeValidUntil('https://example.com/a.webm', T), T + 4 * MIN)
assert.equal(computeValidUntil('media://audio/abc', T), T + 4 * MIN)

// Parsing edge cases.
assert.equal(parseExpireMs('media://audio/abc'), null)
assert.equal(parseExpireMs('not a url'), null)
assert.equal(parseExpireMs('http://rr1.googlevideo.com/videoplayback?expire=1700021600'), null)
assert.equal(parseExpireMs('https://rr1.googlevideo.com/videoplayback?expire=12345'), null)
assert.equal(parseExpireMs('https://rr1.googlevideo.com/videoplayback?expire=17000216x0'), null)
assert.equal(
  parseExpireMs('https://rr1---sn.googlevideo.com/videoplayback/id/abc/expire/1700021600/ip/1.2.3.4'),
  1_700_021_600_000
)

// Cache behaviour with a fake clock.
let now = T
const cache = new StreamUrlCache(() => now)
const e1 = cache.set('a', { streamUrl: u6h, title: 't' })
assert.equal(e1.resolvedAt, T)
assert.equal(e1.validUntil, T + 3 * H)
assert.equal(e1.expiresAt, 1_700_021_600_000)
assert.equal(cache.get('a')?.result.title, 't')
now = T + 3 * H - 1
assert.ok(cache.get('a'))
now = T + 3 * H
assert.equal(cache.get('a'), undefined)
assert.equal(cache.size, 0, 'expired entry is deleted on get')

// Near-expiry URL: set returns it but get never serves it.
now = T
cache.set('b', { streamUrl: gv(T + 10 * MIN) })
now = T + 1
assert.equal(cache.get('b'), undefined)

// No expiry: 4 minutes, expiresAt null.
now = T
const e3 = cache.set('c', { streamUrl: 'media://audio/c' })
assert.equal(e3.expiresAt, null)
now = T + 4 * MIN - 1
assert.ok(cache.get('c'))
now = T + 4 * MIN
assert.equal(cache.get('c'), undefined)

// Explicit resolvedAt.
now = T + H
const e4 = cache.set('d', { streamUrl: u6h }, T)
assert.equal(e4.validUntil, T + 3 * H)
assert.ok(cache.get('d'))

// invalidate / clear.
cache.invalidate('d')
assert.equal(cache.get('d'), undefined)
now = T
cache.set('x', { streamUrl: u6h })
cache.set('y', { streamUrl: u6h })
cache.clear()
assert.equal(cache.get('x'), undefined)
assert.equal(cache.size, 0)

console.log('test-resolver-cache: all passed')
