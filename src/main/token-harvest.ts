import { BrowserWindow } from 'electron'
import { MUSIC_PARTITION, importCookiesToMusicSession } from './library-session'
import { isYouTubeAuthDomain } from './cookie-file'
import { getLocale } from './auth'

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
  inflight = doHarvest()
  try {
    const r = await inflight
    if (r) cache = { tokens: r, at: Date.now() }
    return r
  } finally {
    inflight = null
  }
}

async function doHarvest(): Promise<HarvestedTokens | null> {
  // Make sure cookies are loaded into the partition before we open a
  // window on it. Idempotent and cheap if they're already there.
  await importCookiesToMusicSession().catch(() => undefined)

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
    await win.loadURL('https://music.youtube.com/', { userAgent: undefined })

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
// the underlying session might have changed. Also tears down the
// long-lived proxy window so the next request gets a fresh page.
export function resetHarvest(): void {
  cache = null
  destroyProxyWindow()
}

// Long-lived hidden music.youtube.com page reused for every InnerTube call.
// loadURL is expensive (~2-3s) but once the page is up subsequent requests
// are just a single executeJavaScript round trip (~50-150ms). We tear the
// window down on auth:disconnect via resetHarvest.
let proxyWindow: BrowserWindow | null = null
let proxyReady: Promise<BrowserWindow> | null = null

// The hidden windows exist only to run YouTube Music's own page. They may
// follow redirects within youtube.com / google.com (consent, accounts) but
// never open popups or wander to other sites.
function lockToYouTube(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    try {
      const u = new URL(url)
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
  proxyReady = (async () => {
    await importCookiesToMusicSession().catch(() => undefined)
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
      await win.loadURL('https://music.youtube.com/')
      proxyWindow = win
      return win
    } catch (err) {
      win.destroy()
      proxyReady = null
      throw err
    }
  })()
  return proxyReady
}

function destroyProxyWindow(): void {
  if (proxyWindow && !proxyWindow.isDestroyed()) proxyWindow.destroy()
  proxyWindow = null
  proxyReady = null
}

// Runs an authenticated InnerTube call by routing it through the live page
// context. The page computes SAPISIDHASH from document.cookie and attaches
// all the X-Goog-* / X-YouTube-* headers Google expects; Chrome adds the
// cookies for free. Server treats the call as logged_in.
//
// clientOverride lets the caller swap context.client for the request — used
// by the streaming fast path to ask /player on the ANDROID_MUSIC client,
// which returns direct stream URLs without signatureCipher (Android can't
// run JS decipher anyway).
export interface ClientOverride {
  clientName: string
  clientVersion: string
  clientNameId?: number
  androidSdkVersion?: number
  osName?: string
  osVersion?: string
}

export async function innertubeFetch(
  endpoint: string,
  body: object,
  clientOverride?: ClientOverride
): Promise<unknown> {
  // Hold authenticated calls until the launch-time cookie refresh lands —
  // see setAuthReadyGate above. Resolved (or timed out) within seconds.
  await authReadyGate
  const win = await getProxyWindow()
  const bodyJson = JSON.stringify(body)
  const overrideJson = JSON.stringify(clientOverride ?? null)
  const locale = await getLocale()
  const localeJson = JSON.stringify(locale)
  // SAPISIDHASH-signed POST runs in the page context, so cookies are
  // attached natively and we synthesise the auth header from
  // document.cookie + crypto.subtle. clientBody is merged with the page's
  // own ytcfg context so we don't have to maintain client_name /
  // client_version separately.
  const json = await win.webContents.executeJavaScript(
    `(async (endpoint, bodyJson, overrideJson, localeJson) => {
      const cfg = (window).ytcfg.data_;
      const ctx = cfg.INNERTUBE_CONTEXT;
      const override = JSON.parse(overrideJson);
      // When called for the streaming fast path with an ANDROID_MUSIC
      // override, we splice that client into context.client. Visitor data
      // / experiments still come from the page's own ctx.client so the
      // request looks like a normal authenticated session.
      const clientForBody = override
        ? Object.assign({}, ctx.client, override)
        : ctx.client;
      const contextForBody = Object.assign({}, ctx, { client: clientForBody });
      // Header values use ctx.client (web), not the override — Google
      // tolerates the body claiming a different client than the request
      // headers, and matching headers to override breaks SAPISIDHASH.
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
      // Force the locale the user picked in Settings so InnerTube text
      // (section titles, playlist metadata, auto-playlist names, "N
      // tracks") comes back in the language they expect, instead of
      // whatever the embedded music.youtube.com page loaded with.
      const locale = JSON.parse(localeJson);
      contextForBody.client = Object.assign({}, contextForBody.client, locale);
      const callerBody = JSON.parse(bodyJson);
      const finalBody = Object.assign({}, callerBody, { context: contextForBody });
      const r = await fetch('/youtubei/v1' + endpoint + '?prettyPrint=false', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'content-type': 'application/json',
          'Authorization': auth,
          'X-Origin': origin,
          'X-Goog-AuthUser': '0',
          'X-Goog-Visitor-Id': visitorData || '',
          'X-YouTube-Client-Name': String(clientName),
          'X-YouTube-Client-Version': String(clientVersion || '')
        },
        body: JSON.stringify(finalBody)
      });
      return await r.text();
    })(${JSON.stringify(endpoint)}, ${JSON.stringify(bodyJson)}, ${JSON.stringify(overrideJson)}, ${JSON.stringify(localeJson)})`
  )
  return JSON.parse(json)
}

// Convenience wrapper for the /browse endpoint. Old name kept for the
// debug IPC handler.
export async function browseViaPage(browseId: string): Promise<unknown> {
  return innertubeFetch('/browse', { browseId })
}
