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
  | 'network'
  | 'http'
  | 'unavailable'
  | 'timeout'
  | 'resolve'
  | 'invalid'
  | 'unknown'

const CODES: readonly string[] = [
  'auth',
  'network',
  'http',
  'unavailable',
  'timeout',
  'resolve',
  'invalid',
  'unknown'
]

export class CodedError extends Error {
  code: ErrorCode
  constructor(code: ErrorCode, detail: string) {
    super(`ECODA_ERR:${code}: ${detail}`)
    this.code = code
    this.name = 'CodedError'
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
// matters: a definite "video unavailable" beats any network noise in the
// same text. "Requested format is not available" stays `resolve`: the daemon
// has already retried it on fresh cookies, and the updater looks at
// `resolve` failures.
export function classifyYtdlpError(text: string): ErrorCode {
  const t = String(text ?? '').toLowerCase()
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

const NETWORK_MARKERS = [
  'ENOTFOUND',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NETWORK_CHANGED',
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

// For youtubei.js / fetch / Electron load errors that carry no code of ours.
export function codeFromUnknown(err: unknown): ErrorCode {
  if (isCoded(err)) return err.code
  const text = errorText(err)
  return NETWORK_MARKERS.some((m) => text.includes(m)) ? 'network' : 'unknown'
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
