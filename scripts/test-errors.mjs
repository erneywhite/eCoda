// Tests for src/main/errors.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-errors.mjs
import assert from 'node:assert/strict'
import {
  CodedError,
  classifyYtdlpError,
  codeFromUnknown,
  isCoded,
  toCoded
} from '../src/main/errors.ts'

const RE = /ECODA_ERR:([a-z-]+):/

// yt-dlp classification.
assert.equal(classifyYtdlpError('ERROR: [youtube] abc: Video unavailable'), 'unavailable')
assert.equal(classifyYtdlpError('ERROR: [youtube] abc: Private video. Sign in if ...'), 'unavailable')
assert.equal(classifyYtdlpError('This video has been removed by the uploader'), 'unavailable')
assert.equal(classifyYtdlpError('Video is not available in your country'), 'unavailable')
assert.equal(classifyYtdlpError('ERROR: [youtube] abc: Requested format is not available'), 'resolve')
assert.equal(classifyYtdlpError("Sign in to confirm you're not a bot"), 'auth')
assert.equal(classifyYtdlpError('The provided YouTube account cookies are no longer valid'), 'auth')
assert.equal(classifyYtdlpError('Login required'), 'auth')
assert.equal(
  classifyYtdlpError('Unable to download webpage: <urlopen error [Errno 11001] getaddrinfo failed>'),
  'network'
)
assert.equal(classifyYtdlpError('Connection reset by peer'), 'network')
assert.equal(classifyYtdlpError('HTTP Error 503: Service Unavailable'), 'network')
assert.equal(classifyYtdlpError('yt-dlp daemon resolve timed out'), 'timeout')
assert.equal(classifyYtdlpError('Read timed out.'), 'timeout')
assert.equal(classifyYtdlpError('weird'), 'resolve')
assert.equal(classifyYtdlpError(''), 'resolve')

// The code survives in the message, also behind Electron's IPC prefix.
const ce = new CodedError('auth', 'x')
assert.equal(ce.code, 'auth')
assert.ok(ce instanceof Error)
assert.equal(RE.exec(ce.message)?.[1], 'auth')
assert.equal(
  RE.exec(`Error invoking remote method 'x': Error: ${ce.message}`)?.[1],
  'auth'
)

// Pass-through and wrapping.
const net = new CodedError('network', 'a')
assert.equal(toCoded(net), net)
assert.equal(toCoded(net).code, 'network')
assert.equal(toCoded(new Error('boom')).code, 'unknown')
assert.equal(toCoded(new Error('boom'), 'http').code, 'http')
assert.equal(RE.exec(toCoded('plain string', 'resolve').message)?.[1], 'resolve')
// A duck-typed coded object keeps its code.
assert.equal(toCoded({ code: 'auth', message: 'ECODA_ERR:auth: y' }).code, 'auth')
assert.equal(toCoded({ code: 'auth', message: 'ECODA_ERR:auth: y' }).message, 'ECODA_ERR:auth: y')

// isCoded is duck-typed and ignores Node's own error codes.
assert.equal(isCoded({ code: 'auth' }), true)
assert.equal(isCoded({ code: 'ENOTFOUND' }), false)
assert.equal(isCoded(null), false)
assert.equal(isCoded('auth'), false)

// Unknown errors.
assert.equal(codeFromUnknown(new TypeError('Failed to fetch')), 'network')
assert.equal(codeFromUnknown(new TypeError('fetch failed')), 'network')
const withCause = new TypeError('fetch failed')
withCause.cause = { code: 'ENOTFOUND' }
assert.equal(codeFromUnknown(withCause), 'network')
assert.equal(codeFromUnknown(Object.assign(new Error('x'), { code: 'ECONNRESET' })), 'network')
assert.equal(codeFromUnknown(new Error('net::ERR_INTERNET_DISCONNECTED (-106) loading')), 'network')
assert.equal(codeFromUnknown(new Error('Cannot read properties of undefined')), 'unknown')
assert.equal(codeFromUnknown(new CodedError('auth', 'z')), 'auth')
assert.equal(codeFromUnknown(undefined), 'unknown')

console.log('test-errors: all passed')
