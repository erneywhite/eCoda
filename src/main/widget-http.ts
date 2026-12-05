// Local HTTP server for the OBS widget: serves the page and streams the
// now-playing state over Server-Sent Events. Bound to 127.0.0.1 only and
// guarded by an exact Host check (DNS rebinding). No electron imports:
// page assets, font files and the cover lookup are injected, so Node can
// test it directly: node scripts/test-widget-http.mjs
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import type { AddressInfo, Socket } from 'node:net'
import {
  fetchAllowed,
  hostAllowed,
  isVideoIdLike,
  sseFrame,
  statePayload,
  type WidgetNowPlaying,
  type WidgetSettings
} from './widget-logic'

export interface WidgetAssets {
  html: string
  css: string
  js: string
  core: string
  // '/fonts/<name>.woff2' → absolute file path. Only these names are served.
  fonts: Record<string, string>
  // Path of a downloaded track's cached thumbnail (jpeg), or null.
  coverPath: (videoId: string) => string | null
}

export interface WidgetServerOptions {
  assets: WidgetAssets
  // Called whenever the number of open SSE connections changes.
  onClients?: (count: number) => void
  keepAliveMs?: number
}

export type WidgetStartError = 'port-busy' | 'failed'

export interface WidgetServer {
  // Tries each port in order; resolves with the one that worked. Rejects
  // with an Error whose `code` is 'port-busy' (all in use) or 'failed'.
  start: (ports: number[]) => Promise<number>
  stop: () => Promise<void>
  port: () => number | null
  clients: () => number
  setSettings: (s: WidgetSettings & { lang: 'ru' | 'en' }) => void
  setState: (np: WidgetNowPlaying | null, at: number) => void
  sendSpectrum: (bands: number[]) => void
}

export const WIDGET_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:; " +
  "font-src 'self'; connect-src 'self'"

// A client whose unsent output grows past this (a frozen page, a stuck
// OBS browser process) is dropped; EventSource reconnects on its own.
export const SSE_MAX_BUFFER = 256 * 1024

const COMMON_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
}

export function createWidgetServer(opts: WidgetServerOptions): WidgetServer {
  const { assets } = opts
  const keepAliveMs = opts.keepAliveMs ?? 15000
  const sse = new Set<ServerResponse>()
  const sockets = new Set<Socket>()
  let server: Server | null = null
  let port: number | null = null
  let keepAlive: ReturnType<typeof setInterval> | null = null
  let settingsFrame: string | null = null
  let stateFrame: string = sseFrame('state', null)

  const notifyClients = (): void => {
    try {
      opts.onClients?.(sse.size)
    } catch {
      /* listener errors never break the server */
    }
  }

  // `droppable` frames (spectrum) are skipped for a client that hasn't
  // drained the previous ones yet; anything else is queued, and a client
  // over SSE_MAX_BUFFER is cut off (its 'close' handler removes it).
  const broadcast = (frame: string, droppable = false): void => {
    for (const res of sse) {
      if (res.writableEnded || res.destroyed) continue
      if (res.writableLength > SSE_MAX_BUFFER) {
        res.destroy()
        continue
      }
      if (droppable && res.writableNeedDrain) continue
      res.write(frame)
    }
  }

  const syncKeepAlive = (): void => {
    if (sse.size > 0 && !keepAlive) {
      keepAlive = setInterval(() => broadcast(': keep-alive\n\n'), keepAliveMs)
      keepAlive.unref?.()
    } else if (sse.size === 0 && keepAlive) {
      clearInterval(keepAlive)
      keepAlive = null
    }
  }

  const send = (
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    type: string,
    body: string | Buffer,
    extra: Record<string, string> = {}
  ): void => {
    const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body
    res.writeHead(status, {
      ...COMMON_HEADERS,
      'Content-Type': type,
      'Content-Length': String(buf.length),
      ...extra
    })
    res.end(req.method === 'HEAD' ? undefined : buf)
  }

  const plain = (req: IncomingMessage, res: ServerResponse, status: number, msg: string): void =>
    send(req, res, status, 'text/plain; charset=utf-8', msg)

  const openEvents = (req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, {
      ...COMMON_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    res.write('retry: 2000\n\n')
    if (settingsFrame) res.write(settingsFrame)
    res.write(stateFrame)
    sse.add(res)
    syncKeepAlive()
    notifyClients()
    const drop = (): void => {
      if (!sse.delete(res)) return
      syncKeepAlive()
      notifyClients()
    }
    res.on('close', drop)
    req.on('close', drop)
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (port === null || !hostAllowed(req.headers.host, port)) {
      plain(req, res, 403, 'Forbidden')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(req, res, 405, 'text/plain; charset=utf-8', 'Method Not Allowed', { Allow: 'GET, HEAD' })
      return
    }
    // The router ignores the query string; the page reads it itself.
    const path = (req.url ?? '/').split('?')[0].split('#')[0]
    const fetchInfo = {
      site: req.headers['sec-fetch-site'],
      mode: req.headers['sec-fetch-mode'],
      origin: req.headers.origin
    }
    if (!fetchAllowed(path, fetchInfo, port)) {
      plain(req, res, 403, 'Forbidden')
      return
    }
    switch (path) {
      case '/':
        send(req, res, 200, 'text/html; charset=utf-8', assets.html, {
          'Content-Security-Policy': WIDGET_CSP
        })
        return
      case '/widget.css':
        send(req, res, 200, 'text/css; charset=utf-8', assets.css)
        return
      case '/widget.js':
        send(req, res, 200, 'text/javascript; charset=utf-8', assets.js)
        return
      case '/widget-core.js':
        send(req, res, 200, 'text/javascript; charset=utf-8', assets.core)
        return
      case '/events':
        openEvents(req, res)
        return
    }
    const font = /^\/fonts\/([\w-]+)\.woff2$/.exec(path)
    if (font) {
      const file = Object.prototype.hasOwnProperty.call(assets.fonts, font[1])
        ? assets.fonts[font[1]]
        : null
      if (!file) {
        plain(req, res, 404, 'Not Found')
        return
      }
      const data = await readFile(file)
      send(req, res, 200, 'font/woff2', data, { 'Cache-Control': 'max-age=86400' })
      return
    }
    const cover = /^\/cover\/([^/]+)$/.exec(path)
    if (cover && isVideoIdLike(cover[1])) {
      const file = assets.coverPath(cover[1])
      const data = file ? await readFile(file).catch(() => null) : null
      if (!data) {
        plain(req, res, 404, 'Not Found')
        return
      }
      send(req, res, 200, 'image/jpeg', data)
      return
    }
    plain(req, res, 404, 'Not Found')
  }

  const listenOn = (srv: Server, p: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException): void => {
        srv.off('listening', onListening)
        reject(err)
      }
      const onListening = (): void => {
        srv.off('error', onError)
        resolve((srv.address() as AddressInfo).port)
      }
      srv.once('error', onError)
      srv.once('listening', onListening)
      srv.listen(p, '127.0.0.1')
    })

  const start = async (ports: number[]): Promise<number> => {
    if (server) throw Object.assign(new Error('already started'), { code: 'failed' })
    for (const p of ports) {
      const srv = createServer((req, res) => {
        handle(req, res).catch(() => {
          if (!res.headersSent) plain(req, res, 500, 'Internal Server Error')
          else res.destroy()
        })
      })
      srv.on('connection', (sock) => {
        sockets.add(sock)
        sock.on('close', () => sockets.delete(sock))
      })
      try {
        port = await listenOn(srv, p)
        server = srv
        // Errors after a successful listen (rare) must not crash main.
        srv.on('error', (err) => console.warn('[widget] server error:', err.message))
        return port
      } catch (err) {
        srv.close()
        const code = (err as NodeJS.ErrnoException).code
        if (code === 'EADDRINUSE') continue
        port = null
        throw Object.assign(new Error(`listen failed: ${code ?? String(err)}`), { code: 'failed' })
      }
    }
    port = null
    throw Object.assign(new Error('all ports busy'), { code: 'port-busy' })
  }

  const stop = (): Promise<void> => {
    const srv = server
    server = null
    port = null
    if (keepAlive) {
      clearInterval(keepAlive)
      keepAlive = null
    }
    const hadClients = sse.size > 0
    for (const res of sse) res.destroy()
    sse.clear()
    if (hadClients) notifyClients()
    if (!srv) return Promise.resolve()
    return new Promise((resolve) => {
      srv.close(() => resolve())
      srv.closeAllConnections()
      for (const sock of sockets) sock.destroy()
      sockets.clear()
    })
  }

  return {
    start,
    stop,
    port: () => port,
    clients: () => sse.size,
    setSettings: (s) => {
      settingsFrame = sseFrame('settings', s)
      broadcast(settingsFrame)
    },
    setState: (np, at) => {
      stateFrame = sseFrame('state', statePayload(np, at))
      broadcast(stateFrame)
    },
    sendSpectrum: (bands) => {
      if (sse.size > 0) broadcast(sseFrame('spectrum', bands), true)
    }
  }
}
