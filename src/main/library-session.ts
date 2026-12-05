import { session } from 'electron'
import { getCookiesFilePath } from './auth'
import { cookieFileStamp, readYouTubeCookies } from './cookie-file'

// Webview <webview partition="persist:music"> shares this partition.
// Cookies imported here are seen by music.youtube.com when the Library tab
// loads — without that, Google sees the embedded webview as anonymous and
// shows the "Sign in" prompt instead of the user's actual library.
export const MUSIC_PARTITION = 'persist:music'

// Spoof a regular Windows Chrome user agent for music.youtube.com requests
// from the webview partition. Electron's default Chrome-Electron UA used to
// trip Google's "this browser may not be secure" heuristic for embedded
// browsers. We're not signing the user in inside the webview (cookies
// already give us a live session), but a plain Chrome UA still helps avoid
// any client-fingerprinting weirdness.
//
// The Chrome major comes from the bundled Chromium: Sec-CH-UA reports the real
// version, and a UA string frozen at an old major disagrees with it, which
// Google can treat as an outdated browser. Only the major is real; the rest is
// zeroed like Chrome's own reduced UA. Outside Electron (unit tests under plain
// Node) process.versions.chrome is absent, hence the fallback.
const CHROME_MAJOR = (process.versions.chrome ?? '').split('.')[0] || '156'
// The platform token follows the OS for the same reason (Sec-CH-UA-Platform
// reports the real one); Chrome on Apple silicon also says Intel Mac OS X 10_15_7.
const UA_PLATFORM =
  process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'Windows NT 10.0; Win64; x64'
const CHROME_UA = `Mozilla/5.0 (${UA_PLATFORM}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`

// Imports every YouTube/Google cookie from the Netscape file yt-dlp wrote at
// auth:connect into the persist:music session, so the webview-embedded
// music.youtube.com sees us as logged in.
//
// Always wipes the partition first. Without that, leftover cookies from a
// previous (broken) import would block this one — Chrome refuses to let
// programmatic .set overwrite a cookie that's marked HttpOnly, and the
// LSID / GAPS family won't take a domain attribute, so a partial earlier
// state would survive between imports.
//
// Serialized, latest wins: imports (and the Disconnect wipe) run one at a
// time, and a run that a newer call has overtaken stops setting cookies
// and resolves with the newer run's result. Two interleaved clear/set
// loops (a session refresh racing a profile switch) would otherwise leave
// a mix of two sessions' cookies in the partition.
let importGen = 0
let importTail: Promise<unknown> = Promise.resolve()
let latestImport: Promise<number> = Promise.resolve(0)
// Imports queued or running right now.
let importsPending = 0
// The cookies file the partition was last fully imported from (see
// cookieFileStamp) and how many cookies that run set. Reset by a wipe.
let lastImport: { stamp: string; count: number } | null = null

export function importCookiesToMusicSession(): Promise<number> {
  return queueImport(false)
}

// For callers that only need the partition to hold the current cookies
// before they open a page on it (token harvest, the proxy page). The full
// import wipes the partition first, so running it under a live proxy page
// left that page without SAPISID for a moment, and an in-page call landing
// then failed auth and started a whole session refresh; it also put back
// older copies of cookies the page had rotated. So: nothing happens when
// the cookies file is the one last imported and the partition still has
// SAPISID, and an import already queued or running is simply awaited (it
// reads the current file). The auth flows (connect, refresh, profile
// switch) keep calling importCookiesToMusicSession, which always imports.
export function ensureMusicSessionCookies(): Promise<number> {
  if (importsPending > 0) return latestImport
  return queueImport(true)
}

function queueImport(ifChanged: boolean): Promise<number> {
  const gen = ++importGen
  const isLatest = (): boolean => gen === importGen
  importsPending++
  const run = importTail
    .then(() => (isLatest() ? runImport(isLatest, ifChanged) : 0))
    .finally(() => {
      importsPending--
    })
  importTail = run.then(
    () => undefined,
    () => undefined
  )
  // An overtaken run hands its caller the newer result, so "after await,
  // the partition holds the current cookies" stays true for every caller.
  const result: Promise<number> = run.then(
    (n) => (isLatest() ? n : latestImport),
    (err) => {
      if (isLatest()) throw err
      return latestImport
    }
  )
  latestImport = result
  return result
}

async function hasSapisid(ses: Electron.Session): Promise<boolean> {
  try {
    const stored = await ses.cookies.get({ name: 'SAPISID' })
    return stored.some((c) => c.name === 'SAPISID' && !!c.value)
  } catch {
    return false
  }
}

async function runImport(isLatest: () => boolean, ifChanged = false): Promise<number> {
  const path = getCookiesFilePath()
  // Taken before the read: a file rewritten meanwhile gets a new stamp and
  // is imported again next time.
  const stamp = cookieFileStamp(path)
  const ses = session.fromPartition(MUSIC_PARTITION)
  const prev = lastImport
  if (ifChanged && stamp !== null && prev?.stamp === stamp && (await hasSapisid(ses))) return prev.count
  const cookies = readYouTubeCookies(path)
  if (cookies.length === 0) return 0

  ses.setUserAgent(CHROME_UA)

  // Anything that started clearing is no longer the last full import.
  lastImport = null
  await clearAllCookies()

  let imported = 0
  for (const { domain, httpOnly, path: cookiePath, secure, expires, name, value } of cookies) {
    // Overtaken: the newer run clears the partition and imports itself.
    if (!isLatest()) return imported
    // Strip the Netscape leading "." from the domain field — Electron's
    // cookies API normalises it via the `domain` property; the URL just
    // needs a host it can resolve.
    const bareDomain = domain.startsWith('.') ? domain.slice(1) : domain
    const url = `https://${bareDomain}${cookiePath || '/'}`
    const expirationDate = expires

    // __Host- prefixed cookies are host-only by spec — they MUST NOT carry
    // a Domain attribute, MUST be Secure, and MUST have Path=/. yt-dlp's
    // Netscape dump still lists them with a domain field, which Chrome
    // then rejects as "invalid __Host- prefix". Drop the domain so
    // Electron writes them as host-only cookies the way they should be.
    const isHostPrefixed = name.startsWith('__Host-')

    try {
      await ses.cookies.set({
        url,
        name,
        value,
        ...(isHostPrefixed ? {} : { domain }),
        path: isHostPrefixed ? '/' : cookiePath || '/',
        secure: isHostPrefixed ? true : secure,
        httpOnly,
        expirationDate:
          Number.isFinite(expirationDate) && expirationDate > 0 ? expirationDate : undefined,
        // SameSite=None requires Secure per modern Chrome rules. For cookies
        // that aren't secure we leave SameSite at the default (unspecified)
        // so Chrome doesn't reject them outright.
        ...(secure || isHostPrefixed ? { sameSite: 'no_restriction' as const } : {})
      })
      imported++
    } catch (err) {
      console.warn(`[library-session] failed to import cookie ${name}:`, err)
    }
  }
  // Synthetic SOCS/CONSENT cookies so YouTube doesn't redirect us to the
  // GDPR / cookie banner on every visit. The user's Firefox dump can lack
  // these (they're only set after explicitly clicking "Accept all" in the
  // EU consent UI; if the user never clicked it in Firefox they're absent).
  // The values below are the standard "consent accepted" payload widely
  // used by yt-dlp / youtubei.js community.
  await ensureConsentCookies(ses)

  console.log(`[library-session] imported ${imported} cookies into ${MUSIC_PARTITION}`)
  if (stamp !== null && isLatest() && imported > 0) lastImport = { stamp, count: imported }

  // Verification log — what does Electron actually have for youtube.com
  // now? Tells us at a glance whether the most critical auth cookies are
  // present, in case something we set silently got dropped during persist.
  try {
    const stored = await ses.cookies.get({ domain: '.youtube.com' })
    const names = new Set(stored.map((c) => c.name))
    const wanted = ['SAPISID', '__Secure-3PSID', 'LOGIN_INFO', 'SID', '__Secure-1PSID']
    const present = wanted.filter((n) => names.has(n))
    const missing = wanted.filter((n) => !names.has(n))
    console.log(`[library-session] stored .youtube.com cookies: ${stored.length} total`)
    console.log(`[library-session] critical auth present: ${present.join(', ') || '(none)'}`)
    if (missing.length) console.log(`[library-session] critical auth MISSING: ${missing.join(', ')}`)
  } catch (err) {
    console.warn('[library-session] failed to verify stored cookies:', err)
  }
  return imported
}

// Adds SOCS + CONSENT cookies on .youtube.com and .google.com to short-circuit
// the cookie-consent banner that otherwise blocks every navigation.
async function ensureConsentCookies(ses: Electron.Session): Promise<void> {
  // SOCS payload that says "accepted, English, recent" — works regardless
  // of detected region. CONSENT payload says "yes, callback Brian".
  const SOCS_VALUE = 'CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg'
  const CONSENT_VALUE = 'YES+cb.20210328-17-p0.en+FX+667'
  // 13 months from now — Chrome caps cookie max-age at 400 days, but
  // YouTube's own SOCS lives roughly this long.
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 390

  for (const host of ['youtube.com', 'google.com']) {
    for (const [name, value] of [
      ['SOCS', SOCS_VALUE],
      ['CONSENT', CONSENT_VALUE]
    ] as const) {
      try {
        await ses.cookies.set({
          url: `https://${host}/`,
          name,
          value,
          domain: `.${host}`,
          path: '/',
          secure: true,
          httpOnly: false,
          sameSite: 'no_restriction',
          expirationDate: exp
        })
      } catch (err) {
        console.warn(`[library-session] failed to set synthetic ${name} on .${host}:`, err)
      }
    }
  }
}

// Clears every cookie from persist:music — fires on auth:disconnect so a
// later signed-in account can't accidentally see the previous user's library.
// Goes through the same queue as the imports and cancels any still queued
// or running, so none of them writes cookies back after the wipe.
export function clearMusicSessionCookies(): Promise<void> {
  ++importGen
  lastImport = null
  const run = importTail.then(() => clearAllCookies())
  importTail = run.then(
    () => undefined,
    () => undefined
  )
  latestImport = run.then(
    () => 0,
    () => 0
  )
  return run
}

async function clearAllCookies(): Promise<void> {
  const ses = session.fromPartition(MUSIC_PARTITION)
  const cookies = await ses.cookies.get({})
  await Promise.all(
    cookies.map((c) => {
      const bare = c.domain?.startsWith('.') ? c.domain.slice(1) : c.domain
      const url = `https://${bare}${c.path || '/'}`
      return ses.cookies.remove(url, c.name).catch(() => {})
    })
  )
}
