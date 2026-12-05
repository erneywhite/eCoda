// Coded errors that survive the IPC boundary.
//
// ipcMain.handle drops an Error's class and custom fields: the renderer only
// sees "Error invoking remote method 'x': Error: <message>". So the code is
// carried INSIDE the message as `ECODA_ERR:<code>: <english detail>`, and the
// renderer finds it with /ECODA_ERR:([a-z-]+):/. The detail is for logs only.
//
// Pure module: no relative imports, so Node can load it directly in tests
// (scripts/test-errors.mjs). Other files detect coded errors by the duck-typed
// `code` property, never by instanceof across modules.

export type ErrorCode =
  | 'auth'
  | 'not-connected'
  | 'rate-limited'
  | 'network'
  | 'http'
  | 'unavailable'
  | 'timeout'
  | 'resolve'
  | 'invalid'
  | 'account-gone'
  | 'account-partial'
  | 'unknown'

const CODES: readonly string[] = [
  'auth',
  'not-connected',
  'rate-limited',
  'network',
  'http',
  'unavailable',
  'timeout',
  'resolve',
  'invalid',
  // The picked account is no longer signed in to the browser.
  'account-gone',
  // Account discovery could not finish the list (YouTube rejected a later
  // index), so the selected account may or may not be there.
  'account-partial',
  'unknown'
]

export class CodedError extends Error {
  code: ErrorCode
  constructor(code: ErrorCode, detail: string) {
    super(`ECODA_ERR:${code}: ${detail}`)
    this.code = code
    // `name` stays 'Error': Electron sends a rejection as error.toString(),
    // and the renderer strips only an "Error: " prefix before the tag.
  }
}

export function isCoded(e: unknown): e is { code: ErrorCode; message: string } {
  if (!e || typeof e !== 'object') return false
  const code = (e as { code?: unknown }).code
  return typeof code === 'string' && CODES.includes(code)
}

function includesAny(haystack: string, needles: string[]): boolean {
  return needles.some((n) => haystack.includes(n))
}

// Maps yt-dlp error text (daemon reply or per-call stderr) to a code. Order
// matters: YouTube's temporary throttling ("This content isn't available,
// try again later", HTTP 429) comes first because it is worded as "Video
// unavailable"; then a definite "video unavailable" beats any network noise
// in the same text. "Requested format is not available" stays `resolve`: the
// daemon has already retried it on fresh cookies, and the updater looks at
// `resolve` failures. A bot check ("Sign in to confirm you're not a bot") is
// not a sign-in problem, so it is `resolve` too.
export function classifyYtdlpError(text: string): ErrorCode {
  const t = String(text ?? '').toLowerCase()
  if (
    includesAny(t, [
      'try again later',
      "content isn't available",
      'rate-limited',
      'rate limited',
      'http error 429',
      'too many requests'
    ])
  )
    return 'rate-limited'
  if (includesAny(t, ['not a bot'])) return 'resolve'
  if (
    includesAny(t, [
      'video unavailable',
      'private video',
      'has been removed',
      'not available in your country',
      'this video is not available'
    ])
  )
    return 'unavailable'
  if (includesAny(t, ['sign in to confirm', 'cookies are no longer valid', 'login required']))
    return 'auth'
  if (includesAny(t, ['daemon resolve timed out', 'timed out'])) return 'timeout'
  if (
    includesAny(t, [
      'getaddrinfo',
      'unable to download webpage',
      'urlopen error',
      'connection reset',
      'errno',
      'http error 5'
    ])
  )
    return 'network'
  return 'resolve'
}

// Result of the cookie-based login check (verifyBrowserLogin).
// `read-failed`: the cookies could not be read or the check could not reach
// YouTube, which says nothing about the login. Only `not-logged-in` is
// evidence of a logout.
export type LoginCheck = 'ok' | 'not-logged-in' | 'read-failed'

const LOGIN_READ_FAILED_MARKERS = [
  'could not copy',
  'cookie database',
  'cookies database',
  'database is locked',
  'failed to decrypt',
  'cannot decrypt',
  'could not decrypt',
  'could not find',
  'permission denied',
  'operation not permitted',
  'unable to download',
  'unable to connect',
  'unable to resolve',
  'urlopen error',
  'timed out',
  'getaddrinfo',
  'connection reset',
  'connection refused',
  'http error 429',
  'too many requests',
  'http error 5',
  'not a bot',
  'try again later'
]

// Classifies the yt-dlp output of a failed login check. Anything not
// recognised as a read or network failure counts as a logout (the private
// LL playlist answers "does not exist" / "private" without a login), so a
// real logout still reaches the user.
export function classifyLoginFailure(text: string): Exclude<LoginCheck, 'ok'> {
  const t = String(text ?? '').toLowerCase()
  return includesAny(t, LOGIN_READ_FAILED_MARKERS) ? 'read-failed' : 'not-logged-in'
}

const NETWORK_MARKERS = [
  'ENOTFOUND',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  // Chromium load failures (BrowserWindow.loadURL of the proxy page rejects
  // with "net::ERR_…"): Wi-Fi without internet, a captive portal, a dead
  // proxy. All say "no usable network", the same as the Node codes above.
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NAME_RESOLUTION_FAILED',
  'ERR_NETWORK_CHANGED',
  'ERR_TIMED_OUT',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_CONNECTION_REFUSED',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_PROXY_CONNECTION_FAILED',
  'Failed to fetch',
  'fetch failed'
]

function errorText(err: unknown): string {
  if (err == null) return ''
  if (typeof err === 'string') return err
  if (typeof err === 'object') {
    const e = err as { message?: unknown; code?: unknown; cause?: unknown }
    const parts: string[] = []
    if (typeof e.message === 'string') parts.push(e.message)
    if (typeof e.code === 'string') parts.push(e.code)
    // fetch() wraps the socket error in `cause` ("fetch failed" + ENOTFOUND).
    if (e.cause && typeof e.cause === 'object') {
      const c = e.cause as { message?: unknown; code?: unknown }
      if (typeof c.message === 'string') parts.push(c.message)
      if (typeof c.code === 'string') parts.push(c.code)
    }
    return parts.join(' ')
  }
  return String(err)
}

// Any Chromium net error ("net::ERR_CONNECTION_RESET", "ERR_CERT_…",
// "ERR_SSL_…", "ERR_EMPTY_RESPONSE", "ERR_ABORTED", …), as BrowserWindow
// loadURL and the network stack report them. None of them says anything
// about the request itself: the page or the connection failed to load.
//
// Node uses the same ERR_ prefix for its own codes (ERR_INVALID_URL,
// ERR_INVALID_ARG_TYPE, ERR_STREAM_PREMATURE_CLOSE, …), and those are code
// bugs, not network trouble. So only the Chromium shapes count: the "net::"
// prefix, or Electron's load error message "ERR_X (-N) loading 'url'" with
// its negative net error number (also carried as `errno`). An ERR_ code
// property alone is never enough. The lookbehind keeps our own "ECODA_ERR:"
// tag from matching.
const CHROMIUM_NET_MESSAGE_RE =
  /(?<![A-Za-z0-9_])(?:net::ERR_[A-Z][A-Z0-9_]*|ERR_[A-Z][A-Z0-9_]* \(-\d+\))/

function isChromiumNetError(err: unknown): boolean {
  if (err == null) return false
  if (typeof err === 'string') return CHROMIUM_NET_MESSAGE_RE.test(err)
  if (typeof err !== 'object') return false
  const e = err as { message?: unknown; code?: unknown; errno?: unknown; cause?: unknown }
  if (typeof e.message === 'string' && CHROMIUM_NET_MESSAGE_RE.test(e.message)) return true
  // Electron's loadURL rejection: code 'ERR_X' plus a negative net errno.
  if (
    typeof e.code === 'string' &&
    /^ERR_[A-Z][A-Z0-9_]*$/.test(e.code) &&
    typeof e.errno === 'number' &&
    e.errno < 0
  )
    return true
  if (e.cause && typeof e.cause === 'object') {
    const c = e.cause as { message?: unknown }
    if (typeof c.message === 'string' && CHROMIUM_NET_MESSAGE_RE.test(c.message)) return true
  }
  return false
}

// For youtubei.js / fetch / Electron load errors that carry no code of ours.
export function codeFromUnknown(err: unknown): ErrorCode {
  if (isCoded(err)) return err.code
  const text = errorText(err)
  if (NETWORK_MARKERS.some((m) => text.includes(m))) return 'network'
  return isChromiumNetError(err) ? 'network' : 'unknown'
}

// Passes a coded error through unchanged; wraps anything else.
export function toCoded(err: unknown, fallback: ErrorCode = 'unknown'): CodedError {
  if (err instanceof CodedError) return err
  if (isCoded(err)) {
    const msg = typeof err.message === 'string' ? err.message : ''
    if (msg.includes('ECODA_ERR:')) {
      const wrapped = new CodedError(err.code, '')
      wrapped.message = msg
      return wrapped
    }
    return new CodedError(err.code, msg)
  }
  const detail = errorText(err) || 'unknown error'
  return new CodedError(fallback, detail)
}
