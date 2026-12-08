import { BrowserWindow } from 'electron'
import { MUSIC_PARTITION, ensureMusicSessionCookies } from './library-session'
import { isYouTubeAuthDomain } from './cookie-file'
import { getLocale } from './auth'
import { CodedError, codeFromUnknown } from './errors'
import { classifyInnertubeResponse, loggedInFlag } from './innertube-response'
import { authCallStarted, noteAuthSuccess, withAuthRetry } from './session-refresh'
import {
  delegationFor,
  getActiveIdentity,
  normalizeAuthUser,
  normalizePageId,
  sameIdentity,
  storeActiveIdentity,
  type Identity
} from './auth-user'
import { buildPlaybackPingUrl } from './history-logic'

// music.youtube.com for the given account index. ?authuser=N makes the page
// bootstrap (ytcfg: DATASYNC_ID, SESSION_INDEX) for that account; index 0
// keeps the plain URL.
function musicUrl(authUser: number): string {
  return authUser > 0 ? `https://music.youtube.com/?authuser=${authUser}` : 'https://music.youtube.com/'
}

// Switches every later YouTube request to another identity: a Google
// account index and, for a brand channel of it, the channel's pageId.
// Harvested tokens and the proxy page belong to the old identity, so both
// are dropped (calls already running on the old page finish first, see
// retireProxyWindow). Returns true when either part actually changed.
export function setActiveIdentity(authUser: number, pageId: string | null): boolean {
  if (!storeActiveIdentity(authUser, pageId)) return false
  cache = null
  harvestGen++
  // Later callers must not join a harvest running for the old index.
  inflight = null
  retireProxyWindow()
  return true
}

// In-page client config that the real YT Music web app uses for every
// InnerTube call. Once we have these we can mint our own InnerTube
// requests that the server treats as logged-in.
export interface HarvestedTokens {
  visitorData: string | null
  innertubeApiKey: string | null
  innertubeClientName: string | null
  innertubeClientVersion: string | null
  loggedIn: boolean
}

const TTL_MS = 30 * 60 * 1000
let cache: { tokens: HarvestedTokens; at: number } | null = null
let inflight: Promise<HarvestedTokens | null> | null = null
// Bumped whenever the session behind the tokens changes (resetHarvest,
// setActiveIdentity): a harvest that started earlier read the old page and
// its result is returned to its callers but never cached.
let harvestGen = 0

// Launch gate: authenticated InnerTube traffic awaits this before touching
// the page proxy. index.ts points it at the startup silentReconnect, so the
// renderer's very FIRST Library/Home fetch doesn't race the cookie refresh —
// without the gate the proxy window loads music.youtube.com logged-out and
// the call dies with "No SAPISID cookie in page context" (a transient error
// screen the user sees until auth:refreshed heals the view a few seconds
// later). The gate must NEVER reject and NEVER block forever — index.ts
// races it against a timeout.
let authReadyGate: Promise<void> = Promise.resolve()
export function setAuthReadyGate(gate: Promise<void>): void {
  authReadyGate = gate
}

// Harvests tokens by loading music.youtube.com in an off-screen Electron
// window on the persist:music partition (which already has our auth
// cookies after importCookiesToMusicSession). After the page loads we
// pull window.ytcfg.data_ via executeJavaScript and destroy the window.
//
// Cached for 30 minutes — visitor_data has a long life but YT rotates
// it occasionally; periodic refresh is cheap (one page load).
export async function harvestTokens(): Promise<HarvestedTokens | null> {
  await authReadyGate
  if (cache && Date.now() - cache.at < TTL_MS) return cache.tokens
  if (inflight) return inflight
  const identity = getActiveIdentity()
  const authUser = identity.authUser
  const gen = harvestGen
  const p = doHarvest(authUser)
  inflight = p
  try {
    const r = await p
    // Tokens harvested for an identity or a session that is no longer
    // active are not kept.
    if (r && gen === harvestGen && sameIdentity(identity, getActiveIdentity())) cache = { tokens: r, at: Date.now() }
    return r
  } finally {
    // An account switch may have started a newer harvest meanwhile: leave
    // that one in place for the callers joining it.
    if (inflight === p) inflight = null
  }
}

async function doHarvest(authUser: number): Promise<HarvestedTokens | null> {
  // Make sure cookies are loaded into the partition before we open a
  // window on it. A no-op when they already are (no wipe under a live
  // proxy page, see ensureMusicSessionCookies).
  await ensureMusicSessionCookies().catch(() => undefined)

  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 768,
    webPreferences: {
      partition: MUSIC_PARTITION,
      // No preload, so nothing needs Node: keep the remote page sandboxed.
      sandbox: true,
      contextIsolation: true
    }
  })
  lockToYouTube(win)

  try {
    const t0 = Date.now()
    // Use a small page that still bootstraps ytcfg — the explore page
    // loads faster than the heavy "Home" feed.
    await win.loadURL(musicUrl(authUser), { userAgent: undefined })

    // ytcfg is populated synchronously by an inline <script> in the
    // initial HTML, so by did-finish-load it's there. Read it.
    const tokens: HarvestedTokens = await win.webContents.executeJavaScript(
      `(() => {
        const cfg = (window).ytcfg && (window).ytcfg.data_ ? (window).ytcfg.data_ : {};
        const ctx = cfg.INNERTUBE_CONTEXT || {};
        const client = ctx.client || {};
        return {
          visitorData: cfg.VISITOR_DATA || client.visitorData || null,
          innertubeApiKey: cfg.INNERTUBE_API_KEY || null,
          innertubeClientName: cfg.INNERTUBE_CLIENT_NAME || client.clientName || null,
          innertubeClientVersion: cfg.INNERTUBE_CLIENT_VERSION || client.clientVersion || null,
          loggedIn: cfg.LOGGED_IN === true
        };
      })()`
    )
    const ms = Date.now() - t0
    console.log(
      `[token-harvest] (${ms}ms) loggedIn=${tokens.loggedIn} client=${tokens.innertubeClientName}/${tokens.innertubeClientVersion}`
    )

    if (!tokens.visitorData) {
      console.warn('[token-harvest] no visitor_data on page — page probably did not load logged-in')
      return null
    }
    return tokens
  } catch (err) {
    console.warn('[token-harvest] failed:', err)
    return null
  } finally {
    // destroy() unconditionally; we never want the harvest window to linger.
    win.destroy()
  }
}

// Force a fresh harvest on the next call. Called from auth flows when
// the underlying session might have changed. Also retires the long-lived
// proxy window so the next request gets a fresh page; calls already
// running on the old page finish first (see retireProxyWindow).
export function resetHarvest(): void {
  cache = null
  harvestGen++
  // Later callers must not join a harvest of the old session's page.
  inflight = null
  retireProxyWindow()
}

// Long-lived hidden music.youtube.com page reused for every InnerTube call.
// loadURL is expensive (~2-3s) but once the page is up subsequent requests
// are just a single executeJavaScript round trip (~50-150ms). It is retired
// on auth changes via resetHarvest.
let proxyWindow: BrowserWindow | null = null
let proxyReady: Promise<BrowserWindow> | null = null
// Bumped on every retire, so a window still loading when the session
// changed is never adopted as the current proxy.
let proxyGen = 0
// InnerTube calls currently using each proxy window. A retired window is
// destroyed only once its own count drops to 0: destroying it under a running
// call failed that call with "Object has been destroyed" (a background
// session refresh used to kill concurrent library loads that way). Counted
// per window, so one stuck call can pin only its own window.
const proxyInFlight = new Map<BrowserWindow, number>()
// Identity (account index + brand pageId) each proxy window's page was
// loaded for. A call without an explicit index sends this one, so the
// headers always name the same account as the page's ytcfg, even if the
// active identity changed between handing out the window and building the
// request.
const proxyIdentity = new WeakMap<BrowserWindow, Identity>()
const retiringWindows = new Set<BrowserWindow>()
let sweepScheduled = false
// Upper bound for one proxied call. The in-page fetch aborts a bit earlier,
// so normally the page itself reports the timeout.
const PROXY_CALL_TIMEOUT_MS = 30_000
const PROXY_FETCH_TIMEOUT_MS = 25_000

// The hidden windows exist only to run YouTube Music's own page. They may
// follow redirects within youtube.com / google.com (consent, accounts) but
// never open popups or wander to other sites.
function lockToYouTube(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => {
    try {
      const u = new URL(event.url)
      if (u.protocol === 'https:' && isYouTubeAuthDomain(u.hostname)) return
    } catch {
      // fall through
    }
    event.preventDefault()
  })
}

async function getProxyWindow(): Promise<BrowserWindow> {
  if (proxyWindow && !proxyWindow.isDestroyed()) return proxyWindow
  if (proxyReady) return proxyReady
  const gen = proxyGen
  // An identity change retires the proxy (bumping proxyGen), so a page
  // loaded for the old identity is never adopted.
  const identity = getActiveIdentity()
  const authUser = identity.authUser
  const ready = (async () => {
    await ensureMusicSessionCookies().catch(() => undefined)
    const win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      webPreferences: {
        partition: MUSIC_PARTITION,
        sandbox: true,
        contextIsolation: true
      }
    })
    lockToYouTube(win)
    try {
      proxyIdentity.set(win, identity)
      await win.loadURL(musicUrl(authUser))
    } catch (err) {
      win.destroy()
      // Same generation: proxyReady is still this attempt, drop it so the
      // next call tries again.
      if (gen === proxyGen) proxyReady = null
      const msg = err instanceof Error ? err.message : String(err)
      throw new CodedError(codeFromUnknown(err), `proxy page failed to load: ${msg}`)
    }
    if (gen !== proxyGen) {
      // Retired while loading: serve the calls already waiting on it, then
      // let the sweep destroy it.
      retiringWindows.add(win)
      scheduleRetireSweep()
      return win
    }
    proxyWindow = win
    return win
  })()
  proxyReady = ready
  return ready
}

function retireProxyWindow(): void {
  proxyGen++
  const old = proxyWindow
  proxyWindow = null
  proxyReady = null
  if (old && !old.isDestroyed()) retiringWindows.add(old)
  scheduleRetireSweep()
}

// Destroys retired windows that no call is using. Runs as a separate task,
// not synchronously: a call that has just been handed a window takes its
// count in a microtask, which always runs before this.
function scheduleRetireSweep(): void {
  if (sweepScheduled) return
  sweepScheduled = true
  setTimeout(() => {
    sweepScheduled = false
    for (const w of retiringWindows) {
      if (w.isDestroyed()) {
        retiringWindows.delete(w)
        proxyInFlight.delete(w)
      } else if ((proxyInFlight.get(w) ?? 0) === 0) {
        retiringWindows.delete(w)
        proxyInFlight.delete(w)
        w.destroy()
      }
    }
  }, 0)
}

function releaseProxyWindow(win: BrowserWindow): void {
  const n = (proxyInFlight.get(win) ?? 1) - 1
  if (n > 0) {
    proxyInFlight.set(win, n)
    return
  }
  proxyInFlight.delete(win)
  if (retiringWindows.has(win)) scheduleRetireSweep()
}

export interface InnertubeFetchOptions {
  // The call only makes sense for a logged-in session (library, likes,
  // playlist edits): a response flagged logged_in=0 counts as an auth error.
  requireAuth?: boolean
  // Account discovery only: send X-Goog-AuthUser for this index instead of
  // the active one. Such calls skip the launch auth gate and the
  // refresh-and-retry on auth errors: discovery itself runs inside the
  // reconnect that the gate and the refresh wait on, and probing an index
  // must never trigger a session refresh.
  authUser?: number
  // Run on this pinned page instead of the current proxy (see
  // pinProxyWindow). A pinned page that turns out broken is retired and the
  // call fails with PinnedBrokenError; it is never swapped for another page
  // mid-sequence. After a session refresh a pinned call is not retried in
  // place either: it fails with SessionRefreshedError (session-refresh.ts)
  // and the caller starts over on a fresh pin.
  pin?: ProxyPin
  // With `pin`: the caller already replaced one broken pinned page, so a
  // broken page now counts as a logged-out proxy ('auth'), which runs the
  // usual session refresh, like the second broken page of an unpinned call.
  brokenPinIsAuth?: boolean
}

// A proxy page held for a sequence of calls that must go out from the same
// page and account (history: /player, then the playback ping). The page
// stays alive until release(), even if it is retired meanwhile.
export interface ProxyPin {
  readonly win: BrowserWindow
  // Account index the page was loaded for.
  readonly authUser: number
  // Brand channel the page's calls act for; null = the Google account.
  readonly pageId: string | null
  release(): void
}

export async function pinProxyWindow(): Promise<ProxyPin> {
  await authReadyGate
  const win = await getProxyWindow()
  proxyInFlight.set(win, (proxyInFlight.get(win) ?? 0) + 1)
  const { authUser, pageId } = proxyIdentity.get(win) ?? getActiveIdentity()
  let released = false
  return {
    win,
    authUser,
    pageId,
    release(): void {
      if (released) return
      released = true
      releaseProxyWindow(win)
    }
  }
}

// Page-side error: the proxy loaded something without a usable ytcfg (a
// consent or sign-in interstitial). Rebuilding the page usually helps.
class BrokenProxyError extends Error {}

// A pinned page turned out broken (see BrokenProxyError). It has been
// retired, so the next pinProxyWindow builds a fresh page. Coded 'network'
// for callers that don't look at `pinnedBroken`.
export class PinnedBrokenError extends CodedError {
  readonly pinnedBroken = true
  constructor(endpoint: string) {
    super('network', `${endpoint}: pinned proxy page has no usable ytcfg`)
  }
}

export function isPinnedBroken(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { pinnedBroken?: unknown }).pinnedBroken === true
}

function isBrokenProxyMessage(msg: string): boolean {
  return msg.includes('ytcfg') || msg.includes('Cannot read properties of undefined')
}

// Runs an authenticated InnerTube call by routing it through the live page
// context. The page computes SAPISIDHASH from document.cookie and attaches
// all the X-Goog-* / X-YouTube-* headers Google expects; Chrome adds the
// cookies for free. Server treats the call as logged_in.
//
// Failures reject with a CodedError (auth / network / http). An auth
// failure triggers one shared, throttled session refresh and one retry
// (withAuthRetry), so callers see at most one retry.
export async function innertubeFetch(
  endpoint: string,
  body: object,
  opts: InnertubeFetchOptions = {}
): Promise<unknown> {
  const requireAuth = opts.requireAuth === true
  const pin = opts.pin ?? null
  const brokenPinIsAuth = opts.brokenPinIsAuth === true
  if (opts.authUser !== undefined) {
    return fetchWithProxyRecovery(endpoint, body, requireAuth, normalizeAuthUser(opts.authUser), pin, brokenPinIsAuth)
  }
  // Hold authenticated calls until the launch-time cookie refresh lands —
  // see setAuthReadyGate above. Resolved (or timed out) within seconds.
  await authReadyGate
  const startedAt = authCallStarted()
  const result = await withAuthRetry(
    () => fetchWithProxyRecovery(endpoint, body, requireAuth, null, pin, brokenPinIsAuth),
    // A pinned page is retired by the refresh: never retry on it.
    pin ? { retryInPlace: false } : {}
  )
  // A logged-in answer proves the session works (clears a stale "expired").
  // Only one that says so: a response without the logged_in flag (some
  // non-browse endpoints) passed the check without proving anything, and
  // clearing "expired" on it made the banner flap and reloaded the views.
  if (requireAuth && loggedInFlag(result) === '1') noteAuthSuccess(startedAt)
  return result
}

async function fetchWithProxyRecovery(
  endpoint: string,
  body: object,
  requireAuth: boolean,
  authUserOverride: number | null,
  pin: ProxyPin | null,
  brokenPinIsAuth = false
): Promise<unknown> {
  try {
    return await attemptInnertube(endpoint, body, requireAuth, authUserOverride, pin)
  } catch (err) {
    if (!(err instanceof BrokenProxyError)) throw err
    console.warn(`[innertube] ${endpoint}: proxy page has no usable ytcfg, rebuilding it`)
    if (pin) {
      // The pinned page can't be swapped: retire it for later callers and
      // let the caller retry the whole sequence on a fresh page. A second
      // broken page in a row means the proxy is logged out.
      if (pin.win === proxyWindow) retireProxyWindow()
      if (brokenPinIsAuth) throw new CodedError('auth', 'proxy-not-logged-in')
      throw new PinnedBrokenError(endpoint)
    }
    retireProxyWindow()
    try {
      return await attemptInnertube(endpoint, body, requireAuth, authUserOverride, null)
    } catch (err2) {
      if (err2 instanceof BrokenProxyError) {
        throw new CodedError('auth', 'proxy-not-logged-in')
      }
      throw err2
    }
  }
}

async function attemptInnertube(
  endpoint: string,
  body: object,
  requireAuth: boolean,
  authUserOverride: number | null,
  pin: ProxyPin | null
): Promise<unknown> {
  let res: { status: number; text: string }
  const win = pin ? pin.win : await getProxyWindow()
  if (win.isDestroyed()) throw new CodedError('network', `${endpoint}: pinned proxy page is gone`)
  // The page's own identity (see proxyIdentity), not the global one.
  const pageIdentity = proxyIdentity.get(win) ?? getActiveIdentity()
  const authUser = authUserOverride ?? pageIdentity.authUser
  // The page's ytcfg context carries whatever brand channel the browser has
  // active for that index (onBehalfOfUser and friends). It is always
  // stripped in the page; the call then acts for the brand eCoda chose, if
  // any. Discovery probes (explicit index) never act for a brand.
  const { onBehalfOfUser } = delegationFor({ callAuthUser: authUserOverride, windowIdentity: pageIdentity })
  proxyInFlight.set(win, (proxyInFlight.get(win) ?? 0) + 1)
  try {
    const bodyJson = JSON.stringify(body)
    const locale = await getLocale()
    const localeJson = JSON.stringify(locale)
    // SAPISIDHASH-signed POST runs in the page context, so cookies are
    // attached natively and we synthesise the auth header from
    // document.cookie + crypto.subtle. The caller's body is merged with the
    // page's own ytcfg context so we don't have to maintain client_name /
    // client_version separately.
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const call = win.webContents.executeJavaScript(
        `(async (endpoint, bodyJson, localeJson, fetchTimeoutMs, authUser, onBehalfOfUser) => {
          const cfg = (window).ytcfg.data_;
          const ctx = cfg.INNERTUBE_CONTEXT;
          const visitorData = cfg.VISITOR_DATA || (ctx.client && ctx.client.visitorData);
          const clientName = cfg.INNERTUBE_CONTEXT_CLIENT_NAME || '67';
          const clientVersion = cfg.INNERTUBE_CONTEXT_CLIENT_VERSION || (ctx.client && ctx.client.clientVersion);
          const cookies = Object.fromEntries(
            document.cookie.split('; ').map(c => {
              const eq = c.indexOf('=');
              return [c.slice(0, eq), c.slice(eq + 1)];
            })
          );
          const sapisid = cookies['__Secure-3PAPISID'] || cookies['SAPISID'];
          if (!sapisid) throw new Error('No SAPISID cookie in page context');
          const ts = Math.floor(Date.now() / 1000);
          const origin = 'https://music.youtube.com';
          const data = new TextEncoder().encode(ts + ' ' + sapisid + ' ' + origin);
          const hashBuf = await crypto.subtle.digest('SHA-1', data);
          const hashHex = Array.from(new Uint8Array(hashBuf))
            .map(b => b.toString(16).padStart(2, '0')).join('');
          const auth =
            'SAPISIDHASH ' + ts + '_' + hashHex +
            ' SAPISID1PHASH ' + ts + '_' + hashHex +
            ' SAPISID3PHASH ' + ts + '_' + hashHex;
          // Force the locale picked in Settings so InnerTube text (section
          // titles, playlist metadata, auto-playlist names, "N tracks")
          // comes back in the expected language, instead of whatever the
          // embedded music.youtube.com page loaded with.
          const locale = JSON.parse(localeJson);
          const contextForBody = Object.assign({}, ctx, {
            client: Object.assign({}, ctx.client, locale)
          });
          if (ctx.user || onBehalfOfUser) {
            const user = Object.assign({}, ctx.user || {});
            delete user.onBehalfOfUser;
            delete user.delegationContext;
            delete user.serializedDelegationContext;
            if (onBehalfOfUser) user.onBehalfOfUser = onBehalfOfUser;
            contextForBody.user = user;
          }
          const callerBody = JSON.parse(bodyJson);
          const finalBody = Object.assign({}, callerBody, { context: contextForBody });
          const headers = {
            'content-type': 'application/json',
            'Authorization': auth,
            'X-Origin': origin,
            'X-Goog-AuthUser': String(authUser),
            'X-Goog-Visitor-Id': visitorData || '',
            'X-YouTube-Client-Name': String(clientName),
            'X-YouTube-Client-Version': String(clientVersion || '')
          };
          if (onBehalfOfUser) headers['X-Goog-PageId'] = onBehalfOfUser;
          const r = await fetch('/youtubei/v1' + endpoint + '?prettyPrint=false', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify(finalBody),
            signal: AbortSignal.timeout(fetchTimeoutMs)
          });
          return { status: r.status, text: await r.text() };
        })(${JSON.stringify(endpoint)}, ${JSON.stringify(bodyJson)}, ${JSON.stringify(localeJson)}, ${PROXY_FETCH_TIMEOUT_MS}, ${authUser}, ${JSON.stringify(onBehalfOfUser)})`
      )
      // A stalled page (half-open connection after sleep, frozen renderer)
      // must not hold the call, and with it this window, forever.
      // If the timer below wins, the abandoned call may still reject later
      // (e.g. when its window is destroyed); keep that out of the log.
      call.catch(() => undefined)
      res = await Promise.race([
        call,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new CodedError('timeout', `${endpoint}: proxy call timed out`)),
            PROXY_CALL_TIMEOUT_MS
          )
        })
      ])
    } catch (err) {
      if (err instanceof CodedError) {
        // A frozen proxy page would make every later call wait the full
        // timeout too: replace it.
        if (err.code === 'timeout' && win === proxyWindow) retireProxyWindow()
        throw err
      }
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('TimeoutError') || msg.includes('signal timed out')) {
        throw new CodedError('timeout', `${endpoint}: ${msg}`)
      }
      if (msg.includes('No SAPISID cookie')) throw new CodedError('auth', 'no-sapisid')
      if (msg.includes('Failed to fetch')) throw new CodedError('network', `${endpoint}: ${msg}`)
      if (isBrokenProxyMessage(msg)) throw new BrokenProxyError(msg)
      throw new CodedError(codeFromUnknown(err), `${endpoint}: ${msg}`)
    } finally {
      clearTimeout(timer)
    }
  } finally {
    releaseProxyWindow(win)
  }

  const c = classifyInnertubeResponse(res.status, res.text, requireAuth)
  switch (c.kind) {
    case 'ok':
      return c.json
    case 'auth':
      console.warn(`[innertube] ${endpoint}: auth error (${c.reason})`)
      throw new CodedError('auth', `${endpoint}: ${c.reason}`)
    case 'http':
      throw new CodedError(
        c.status === 429 ? 'rate-limited' : 'http',
        `${endpoint}: HTTP ${c.status} ${c.message}`
      )
    case 'bad-json':
      throw new CodedError('http', `${endpoint}: non-JSON response (HTTP ${c.status})`)
  }
}

// Convenience wrapper for the /browse endpoint. Old name kept for the
// debug IPC handler.
export async function browseViaPage(browseId: string): Promise<unknown> {
  return innertubeFetch('/browse', { browseId })
}

// Sends the playback ping that puts a track into YouTube Music history
// (history.ts). Runs on the proxy page so the request carries the page's
// cookies and goes out for the page's account (see buildPlaybackPingUrl for
// authuser). First try: music.youtube.com, same origin as the page, so the
// status is readable and X-Goog-AuthUser can be sent. If that host answers
// 404 or the request cannot be made, the original tracking host
// (s.youtube.com) gets it in no-cors mode, where the reply is opaque.
// Resolves with the route used; rejects with a CodedError.
//
// Both fetches share one in-page deadline (PING_BUDGET_MS), shorter than
// the outer PROXY_CALL_TIMEOUT_MS: a slow first attempt followed by the
// fallback never runs into the outer timer, which would retire a page that
// works and leave an opaque fallback request in flight (the play would be
// queued and sent twice). The fallback is skipped when less than
// PING_MIN_FALLBACK_MS is left.
//
// `pin`: the page /player ran on (history.ts), so the tracking URL and the
// ping belong to the same page and account. For a brand channel the same-origin
// ping also sends X-Goog-PageId; the no-cors fallback cannot carry custom
// headers.
// shortcut: whether the ping needs X-Goog-PageId to land in a brand's
// history is not verified live; check FEmusic_history (debug:historyTop)
// for a brand and drop the header if it turns out irrelevant.
const PING_BUDGET_MS = PROXY_CALL_TIMEOUT_MS - 3000
const PING_MIN_FALLBACK_MS = 5000

export async function sendPlaybackPing(baseUrl: string, cpn: string, pin: ProxyPin): Promise<'music' | 'original'> {
  const win = pin.win
  if (win.isDestroyed()) throw new CodedError('network', 'playback ping: pinned proxy page is gone')
  const authUser = pin.authUser
  const pageId = normalizePageId(pin.pageId)
  const sameOrigin = buildPlaybackPingUrl(baseUrl, cpn, authUser, 'music')
  const original = buildPlaybackPingUrl(baseUrl, cpn, authUser, 'original')
  if (!sameOrigin || !original) throw new CodedError('invalid', 'unexpected playback tracking URL')
  proxyInFlight.set(win, (proxyInFlight.get(win) ?? 0) + 1)
  let res: { via: 'music' | 'original'; status: number }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const call = win.webContents.executeJavaScript(
      `(async (sameOrigin, original, authUser, pageId, budgetMs, minFallbackMs) => {
        const deadline = Date.now() + budgetMs;
        const isTimeout = (e) => e && (e.name === 'TimeoutError' || e.name === 'AbortError');
        try {
          const headers = { 'X-Goog-AuthUser': String(authUser) };
          if (pageId) headers['X-Goog-PageId'] = pageId;
          const r = await fetch(sameOrigin, {
            credentials: 'include',
            headers,
            signal: AbortSignal.timeout(budgetMs - minFallbackMs)
          });
          if (r.status !== 404) return { via: 'music', status: r.status };
        } catch (e) {
          if (isTimeout(e)) throw e;
        }
        const left = deadline - Date.now();
        if (left < minFallbackMs) throw new Error('TimeoutError: no time left for the fallback');
        await fetch(original, {
          mode: 'no-cors',
          credentials: 'include',
          signal: AbortSignal.timeout(left)
        });
        return { via: 'original', status: 0 };
      })(${JSON.stringify(sameOrigin)}, ${JSON.stringify(original)}, ${authUser}, ${JSON.stringify(pageId)}, ${PING_BUDGET_MS}, ${PING_MIN_FALLBACK_MS})`
    )
    // Keep a late rejection of an abandoned call out of the log.
    call.catch(() => undefined)
    res = await Promise.race([
      call,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new CodedError('timeout', 'playback ping: proxy call timed out')),
          PROXY_CALL_TIMEOUT_MS
        )
      })
    ])
  } catch (err) {
    if (err instanceof CodedError) {
      if (err.code === 'timeout' && win === proxyWindow) retireProxyWindow()
      throw err
    }
    // Messages are not passed on: they could quote the URL.
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('TimeoutError') || msg.includes('signal timed out')) {
      throw new CodedError('timeout', 'playback ping timed out')
    }
    if (msg.includes('Failed to fetch')) throw new CodedError('network', 'playback ping: failed to fetch')
    throw new CodedError(codeFromUnknown(err), 'playback ping failed')
  } finally {
    clearTimeout(timer)
    releaseProxyWindow(win)
  }
  if (res.via === 'original' || (res.status >= 200 && res.status < 300)) return res.via
  if (res.status === 401 || res.status === 403) throw new CodedError('auth', `playback ping: HTTP ${res.status}`)
  if (res.status === 429) throw new CodedError('rate-limited', 'playback ping: HTTP 429')
  throw new CodedError('http', `playback ping: HTTP ${res.status}`)
}
