// Turns raw error text (IPC rejections, yt-dlp output, fetch failures)
// into a small set of kinds the UI can explain in plain words. The raw
// text is kept for the log; only 'unknown' shows a short detail.

export type ErrorContext =
  | 'playback'
  | 'home'
  | 'library'
  | 'search'
  | 'playlist'
  | 'artist'
  | 'updater'
  | 'download'
  | 'ytdlp'
  | 'account'

export type ErrorKind =
  | 'auth'
  | 'notConnected'
  | 'noAudio'
  | 'unavailable'
  | 'rateLimited'
  | 'offline'
  | 'timeout'
  | 'accountGone'
  | 'accountPartial'
  | 'noPremium'
  | 'unknown'

export interface HumanError {
  context: ErrorContext
  kind: ErrorKind
  detail: string
  raw: string
}

export const ERROR_CONTEXTS: readonly ErrorContext[] = [
  'playback',
  'home',
  'library',
  'search',
  'playlist',
  'artist',
  'updater',
  'download',
  'ytdlp',
  'account'
]

export const ERROR_KINDS: readonly ErrorKind[] = [
  'auth',
  'notConnected',
  'noAudio',
  'unavailable',
  'rateLimited',
  'offline',
  'timeout',
  'accountGone',
  'accountPartial',
  'noPremium',
  'unknown'
]

const IPC_WRAPPER = /^Error invoking remote method '[^']*':\s*/
// Electron's IPC rejection carries error.toString(), so the class name
// comes through as written in main ('CodedError: …').
const ERROR_PREFIX = /^\w*Error:\s*/
// Main tags its rejections with a machine-readable code. Electron puts its
// own prefix in front, so the tag is searched, not anchored.
const ECODA_CODE = /ECODA_ERR:([a-z-]+):/
const ECODA_PREFIX = /ECODA_ERR:[a-z-]+:\s*/

// Codes without an entry here ('http', 'invalid', 'unknown') fall through
// to the text rules.
const CODE_KINDS: Record<string, ErrorKind> = {
  'not-connected': 'notConnected',
  'rate-limited': 'rateLimited',
  auth: 'auth',
  network: 'offline',
  timeout: 'timeout',
  unavailable: 'unavailable',
  resolve: 'noAudio',
  'account-gone': 'accountGone',
  'account-partial': 'accountPartial'
}

// Checked before the code: main codes these texts with a broader code
// ('auth' for a missing browser or a bot check, 'http'/'resolve' for a 429).
const OVERRIDES: [ErrorKind, RegExp][] = [
  [
    'notConnected',
    /No browser connected|cookies path unresolved|Could not resolve cookies|No SAPISID cookie|no-sapisid/i
  ],
  ['noAudio', /not a bot/i],
  ['rateLimited', /HTTP Error 429|HTTP 429|Too Many Requests/i]
]

// First match wins.
const RULES: [ErrorKind, RegExp][] = [
  ['auth', /\bAuthError\b|\bHTTP 40[13]\b|status(?: code)?:? 40[13]\b/i],
  [
    'notConnected',
    /No browser connected|Cookies unavailable|Could not resolve cookies|No SAPISID cookie/i
  ],
  [
    'noAudio',
    /Requested format is not available|cookies are no longer valid|Sign in to confirm|not a bot|Only images are available|n challenge solving failed|did not return a stream URL/i
  ],
  [
    'unavailable',
    /Video unavailable|Private video|This video is not available|has been removed|not available in your country|members[- ]only|playlist does not exist|This playlist is private/i
  ],
  ['rateLimited', /HTTP Error 429|\b429\b|Too Many Requests/i],
  [
    'offline',
    /net::ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|ADDRESS_UNREACHABLE|CONNECTION_(RESET|REFUSED|CLOSED|ABORTED|FAILED)|PROXY_CONNECTION_FAILED)|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|getaddrinfo|Failed to fetch|fetch failed|NetworkError|Unable to download (webpage|API page)|urlopen error/i
  ],
  ['timeout', /timed? ?out|ETIMEDOUT|ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT|daemon exited/i]
]

function messageOf(e: unknown): string {
  try {
    if (e === null || e === undefined) return ''
    if (typeof e === 'string') return e
    const m = (e as { message?: unknown }).message
    if (m !== undefined && m !== null) return String(m)
    return String(e)
  } catch {
    return ''
  }
}

export function rawErrorText(e: unknown): string {
  return messageOf(e)
    .replace(IPC_WRAPPER, '')
    .replace(ERROR_PREFIX, '')
    .replace(ECODA_PREFIX, '')
    .trim()
}

// Without Premium YouTube asks third-party clients for a PO token before it
// hands out audio, and yt-dlp then finds no usable format. With a known
// non-Premium account that failure gets its own plain explanation.
const NO_PREMIUM_HINT = /Requested format is not available|PO Token/i

export interface ClassifyOptions {
  online?: boolean
  // The active account's Premium status; null/undefined = unknown.
  premium?: boolean | null
}

export function classifyError(raw: string, opts?: ClassifyOptions): ErrorKind {
  const kind = classifyBase(raw, opts)
  if (kind === 'noAudio' && opts?.premium === false && NO_PREMIUM_HINT.test(raw)) return 'noPremium'
  return kind
}

function classifyBase(raw: string, opts?: ClassifyOptions): ErrorKind {
  if (opts?.online === false) return 'offline'
  for (const [kind, re] of OVERRIDES) if (re.test(raw)) return kind
  const code = ECODA_CODE.exec(raw)
  const mapped = code && Object.hasOwn(CODE_KINDS, code[1]) ? CODE_KINDS[code[1]] : undefined
  if (mapped) return mapped
  for (const [kind, re] of RULES) if (re.test(raw)) return kind
  return 'unknown'
}

const DETAIL_MAX = 120

export function humanizeError(
  e: unknown,
  context: ErrorContext,
  opts?: ClassifyOptions
): HumanError {
  // Classify on the full message: the ECODA_ERR tag is stripped from `raw`.
  const kind = classifyError(messageOf(e), opts)
  const raw = rawErrorText(e)
  const line = (raw.split(/\r?\n/)[0] ?? '').replace(/\s+/g, ' ').trim()
  const detail = line.length > DETAIL_MAX ? line.slice(0, DETAIL_MAX) + '…' : line
  return { context, kind, detail, raw }
}

export function errorKeys(h: HumanError): { lead: string; reason: string } {
  return { lead: `err.lead.${h.context}`, reason: `err.reason.${h.kind}` }
}
