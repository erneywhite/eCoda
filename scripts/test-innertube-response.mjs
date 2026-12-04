// Tests for src/main/innertube-response.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-innertube-response.mjs
import assert from 'node:assert/strict'
import { classifyInnertubeResponse, loggedInFlag } from '../src/main/innertube-response.ts'

const c = classifyInnertubeResponse

assert.deepEqual(c(401, '', false), { kind: 'auth', reason: 'http-401' })
assert.deepEqual(c(401, '{"error":{"code":401}}', true), { kind: 'auth', reason: 'http-401' })
assert.deepEqual(c(200, '{"error":{"code":401,"status":"UNAUTHENTICATED"}}', false), {
  kind: 'auth',
  reason: 'unauthenticated'
})
assert.deepEqual(c(400, '{"error":{"code":400,"status":"UNAUTHENTICATED"}}', false), {
  kind: 'auth',
  reason: 'unauthenticated'
})

// 403 is http, not auth.
assert.deepEqual(
  c(403, '{"error":{"code":403,"status":"PERMISSION_DENIED","message":"x"}}', true),
  { kind: 'http', status: 403, message: 'x' }
)
assert.deepEqual(c(500, '<html>', false), { kind: 'http', status: 500, message: 'HTTP 500' })
assert.deepEqual(c(200, '<html>', false), { kind: 'bad-json', status: 200 })
// A 200 carrying an error body is still an error.
assert.equal(c(200, '{"error":{"code":400,"message":"bad"}}', false).kind, 'http')
assert.equal(c(200, '{"error":{"code":400,"message":"bad"}}', false).status, 400)

const body = (v) =>
  JSON.stringify({
    responseContext: {
      serviceTrackingParams: [
        { service: 'CSI', params: [{ key: 'yt_li', value: v }] },
        { service: 'GFEEDBACK', params: [{ key: 'other', value: 'x' }, { key: 'logged_in', value: v }] }
      ]
    },
    contents: {}
  })

assert.equal(loggedInFlag(JSON.parse(body('0'))), '0')
assert.equal(loggedInFlag(JSON.parse(body('1'))), '1')
assert.equal(loggedInFlag({}), undefined)
assert.equal(loggedInFlag(null), undefined)
assert.equal(loggedInFlag({ responseContext: { serviceTrackingParams: 'x' } }), undefined)

assert.deepEqual(c(200, body('0'), true), { kind: 'auth', reason: 'logged-out-response' })
assert.equal(c(200, body('0'), false).kind, 'ok')
assert.equal(c(200, body('1'), true).kind, 'ok')
// Flag absent is not proof of logout.
assert.deepEqual(c(200, '{}', true), { kind: 'ok', json: {} })

console.log('test-innertube-response: all passed')
