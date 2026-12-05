// Tests for src/main/errors.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-errors.mjs
import assert from 'node:assert/strict'
import {
  CodedError,
  classifyLoginFailure,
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
// A bot check is not a sign-in problem.
assert.equal(classifyYtdlpError("Sign in to confirm you're not a bot"), 'resolve')
assert.equal(classifyYtdlpError('Sign in to confirm your age'), 'auth')
// YouTube's temporary throttling is worded as "Video unavailable".
assert.equal(
  classifyYtdlpError(
    "ERROR: [youtube] abc: Video unavailable. This content isn't available, try again later."
  ),
  'rate-limited'
)
assert.equal(classifyYtdlpError('HTTP Error 429: Too Many Requests'), 'rate-limited')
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

// Login check failures: only a real logout is 'not-logged-in'.
assert.equal(
  classifyLoginFailure('ERROR: Could not copy Chrome cookie database. See https://...'),
  'read-failed'
)
assert.equal(classifyLoginFailure('sqlite3.OperationalError: database is locked'), 'read-failed')
assert.equal(classifyLoginFailure('ERROR: Failed to decrypt with DPAPI'), 'read-failed')
assert.equal(
  classifyLoginFailure(
    'ERROR: [youtube:tab] LL: Unable to download API page: <urlopen error [Errno 11001] getaddrinfo failed>'
  ),
  'read-failed'
)
assert.equal(
  classifyLoginFailure("ERROR: [youtube] Sign in to confirm you're not a bot"),
  'read-failed'
)
assert.equal(
  classifyLoginFailure('ERROR: [youtube:tab] LL: The playlist does not exist.'),
  'not-logged-in'
)
assert.equal(
  classifyLoginFailure('ERROR: [youtube:tab] LL: This playlist is private'),
  'not-logged-in'
)
assert.equal(classifyLoginFailure(''), 'not-logged-in')

// New codes are recognised.
assert.equal(isCoded({ code: 'not-connected' }), true)
assert.equal(isCoded({ code: 'rate-limited' }), true)

// The code survives in the message, also behind Electron's IPC prefix.
const ce = new CodedError('auth', 'x')
// Electron rejects with error.toString(): it must read "Error: ECODA_ERR:...".
assert.equal(ce.toString(), 'Error: ECODA_ERR:auth: x')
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
// Chromium load failures of the proxy page (no internet behind Wi-Fi, a
// captive portal, a dead proxy).
for (const e of [
  'ERR_TIMED_OUT (-7)',
  'ERR_CONNECTION_TIMED_OUT (-118)',
  'ERR_CONNECTION_REFUSED (-102)',
  'ERR_ADDRESS_UNREACHABLE (-109)',
  'ERR_NAME_RESOLUTION_FAILED (-137)',
  'ERR_NAME_NOT_RESOLVED (-105)',
  'ERR_PROXY_CONNECTION_FAILED (-130)',
  'ERR_NETWORK_CHANGED (-21)'
]) {
  assert.equal(codeFromUnknown(new Error(`${e} loading 'https://music.youtube.com/'`)), 'network', e)
}
// Every other Chromium net error is a failed load too, not something about
// the request: a captive portal's certificate, a reset connection, resume
// from sleep, a firewall block, an aborted load.
for (const e of [
  "ERR_ABORTED (-3) loading 'https://music.youtube.com/'",
  'ERR_CERT_AUTHORITY_INVALID (-202)',
  'net::ERR_CONNECTION_RESET',
  'ERR_CONNECTION_CLOSED (-100)',
  'ERR_NETWORK_IO_SUSPENDED (-12)',
  'ERR_NETWORK_ACCESS_DENIED (-138)',
  'ERR_SSL_PROTOCOL_ERROR (-107)',
  'ERR_EMPTY_RESPONSE (-324)',
  'ERR_TUNNEL_CONNECTION_FAILED (-111)'
]) {
  assert.equal(codeFromUnknown(new Error(e)), 'network', e)
}
// Electron's loadURL rejection carries the code + negative errno too.
assert.equal(
  codeFromUnknown(Object.assign(new Error('load failed'), { code: 'ERR_FAILED', errno: -2 })),
  'network'
)
// Node's own ERR_ codes are code bugs, not network trouble.
let nodeErr
try {
  new URL('x')
} catch (e) {
  nodeErr = e
}
assert.equal(nodeErr.code, 'ERR_INVALID_URL')
assert.equal(codeFromUnknown(nodeErr), 'unknown')
try {
  Buffer.from(5)
} catch (e) {
  nodeErr = e
}
assert.equal(nodeErr.code, 'ERR_INVALID_ARG_TYPE')
assert.equal(codeFromUnknown(nodeErr), 'unknown')
assert.equal(
  codeFromUnknown(Object.assign(new Error('Premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' })),
  'unknown'
)
assert.equal(codeFromUnknown(new Error('bad ERR_STREAM_DESTROYED here')), 'unknown')
// Our own tag is not a Chromium code.
assert.equal(codeFromUnknown(new Error('ECODA_ERR_SOMETHING happened')), 'unknown')
assert.equal(codeFromUnknown(new Error('XERR_FOO')), 'unknown')
assert.equal(codeFromUnknown(new Error('Cannot read properties of undefined')), 'unknown')
assert.equal(codeFromUnknown(new CodedError('auth', 'z')), 'auth')
assert.equal(codeFromUnknown(undefined), 'unknown')

console.log('test-errors: all passed')
