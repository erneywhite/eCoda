// OBS widget: settings, IPC and the lifecycle of the local HTTP server
// (widget-http.ts). Off by default; while off there is no listener at all.
// The renderer pushes the now-playing state and the spectrum; this module
// fans them out to the widget page(s) over SSE.
import { ipcMain, type BrowserWindow } from 'electron'
import { randomBytes } from 'node:crypto'
import widgetHtml from './widget/widget.html?raw'
import widgetCss from './widget/widget.css?raw'
import widgetJs from './widget/widget.js?raw'
import widgetCoreJs from './widget/widget-core.js?raw'
import onestLatin from '@fontsource-variable/onest/files/onest-latin-wght-normal.woff2?asset'
import onestCyrillic from '@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2?asset'
import unboundedLatin from '@fontsource-variable/unbounded/files/unbounded-latin-wght-normal.woff2?asset'
import unboundedCyrillic from '@fontsource-variable/unbounded/files/unbounded-cyrillic-wght-normal.woff2?asset'
import {
  getLang,
  getWidgetPort,
  getWidgetPresets,
  getWidgetSettings,
  setWidgetPort,
  setWidgetPresets,
  setWidgetSettings
} from './auth'
import { getCachedThumbPath, getDownloadedThumbnailUrl } from './downloads'
import { createWidgetServer, type WidgetServer } from './widget-http'
import {
  applyLook,
  deletePresetIn,
  isPresetId,
  mergeWidgetSettings,
  portCandidates,
  renamePresetIn,
  savePresetIn,
  resolveWidgetCovers,
  sanitizeNowPlaying,
  sanitizeSpectrum,
  WIDGET_BASE_SIZES,
  WIDGET_CANVAS,
  WIDGET_DEFAULTS,
  widgetUrl,
  type WidgetNowPlaying,
  type WidgetPreset,
  type WidgetSettings,
  type WidgetStateIn,
  type WidgetView
} from './widget-logic'

export interface WidgetStatus {
  running: boolean
  port: number | null
  url: string | null
  clients: number
  error: 'port-busy' | 'failed' | null
  baseSizes: Record<WidgetView, { w: number; h: number }>
  canvas: { w: number; h: number }
}

let getWindow: () => BrowserWindow | null = () => null
let settings: WidgetSettings = { ...WIDGET_DEFAULTS }
let presets: WidgetPreset[] = []
// Settings and presets are saved one write at a time: two read-modify-
// write saves of config.json running side by side could drop one change.
let saveChain: Promise<void> = Promise.resolve()

function persist(what: string, save: () => Promise<void>): Promise<void> {
  const run = saveChain.then(save).catch((err) => console.warn(`[widget] saving ${what} failed:`, err))
  saveChain = run
  return run
}

const presetRand = (): string => randomBytes(6).toString('base64url')
let server: WidgetServer | null = null
let lastError: WidgetStatus['error'] = null
// Latest state from the renderer and when main received it; new SSE
// clients get it on connect (widget-http keeps the frame).
let latestState: WidgetStateIn | null = null
let latestAt = 0
// The manifest lookup behind the covers runs once per (track, cover), not
// on every heartbeat. shortcut: a download that finishes mid-track gets
// its local fallback only from the next track on; key on the downloads
// state too if that ever matters.
let coverMemo: { key: string; np: WidgetStateIn } | null = null

function withCovers(np: WidgetNowPlaying | null): WidgetStateIn | null {
  if (!np) return null
  const key = `${np.id}|${np.cover}`
  if (coverMemo?.key !== key) {
    const resolved = resolveWidgetCovers(np, (id) => ({
      original: getDownloadedThumbnailUrl(id),
      hasThumb: getCachedThumbPath(id) !== null
    }))
    coverMemo = { key, np: resolved }
  }
  return { ...np, cover: coverMemo.np.cover, coverFallback: coverMemo.np.coverFallback }
}
// Start/stop run one at a time so a quick on/off/on can't leave two
// servers or a server for a disabled widget.
let chain: Promise<void> = Promise.resolve()
let quitting = false

function status(): WidgetStatus {
  const port = server?.port() ?? null
  return {
    running: port !== null,
    port,
    url: port !== null ? widgetUrl(port) : null,
    clients: server?.clients() ?? 0,
    error: lastError,
    baseSizes: WIDGET_BASE_SIZES,
    canvas: WIDGET_CANVAS
  }
}

function pushStatus(): void {
  const win = getWindow()
  if (win && !win.isDestroyed()) win.webContents.send('widget:status', status())
}

async function broadcastSettings(): Promise<void> {
  if (!server) return
  const lang = await getLang().catch(() => 'ru' as const)
  server?.setSettings({ ...settings, lang })
}

// Bring the server in line with `settings.enabled`.
async function reconcile(): Promise<void> {
  const want = settings.enabled && !quitting
  if (want && !server) {
    const srv = createWidgetServer({
      assets: {
        html: widgetHtml,
        css: widgetCss,
        js: widgetJs,
        core: widgetCoreJs,
        fonts: {
          'onest-latin': onestLatin,
          'onest-cyrillic': onestCyrillic,
          'unbounded-latin': unboundedLatin,
          'unbounded-cyrillic': unboundedCyrillic
        },
        coverPath: (id) => getCachedThumbPath(id)
      },
      onClients: () => {
        if (server === srv) pushStatus()
      }
    })
    try {
      const saved = await getWidgetPort()
      const port = await srv.start(portCandidates(saved))
      if (quitting) {
        await srv.stop()
        return
      }
      server = srv
      lastError = null
      console.log(`[widget] listening on 127.0.0.1:${port}`)
      if (port !== saved) await setWidgetPort(port).catch(() => undefined)
      await broadcastSettings()
      srv.setState(latestState, latestAt)
    } catch (err) {
      const code = (err as { code?: string }).code
      lastError = code === 'port-busy' ? 'port-busy' : 'failed'
      console.warn('[widget] start failed:', err instanceof Error ? err.message : String(err))
    }
  } else if (!want && server) {
    const srv = server
    server = null
    await srv.stop()
    console.log('[widget] stopped')
  }
  if (!want) lastError = null
}

function enqueue(): Promise<void> {
  chain = chain
    .then(reconcile)
    .catch((err) => console.warn('[widget] reconcile failed:', err))
    .then(() => pushStatus())
  return chain
}

function fromMainWindow(sender: Electron.WebContents): boolean {
  const win = getWindow()
  return !!win && !win.isDestroyed() && win.webContents === sender
}

export async function initWidget(getMainWindow: () => BrowserWindow | null): Promise<void> {
  getWindow = getMainWindow
  // Handlers are registered before the saved settings are read (the window
  // may already be asking); they wait for the read instead of answering
  // with defaults.
  const loaded = Promise.all([
    getWidgetSettings().catch(() => ({ ...WIDGET_DEFAULTS })),
    getWidgetPresets().catch(() => [] as WidgetPreset[])
  ]).then(([s, p]) => {
    settings = s
    presets = p
  })

  ipcMain.handle('widget:getSettings', async () => {
    await loaded
    return { ...settings }
  })
  ipcMain.handle('widget:setSettings', async (_event, patch: unknown) => {
    await loaded
    const prev = settings
    settings = mergeWidgetSettings(settings, patch)
    const snapshot = settings
    await persist('settings', () => setWidgetSettings(snapshot))
    if (prev.enabled !== settings.enabled) await enqueue()
    else await broadcastSettings()
    return { ...settings }
  })
  // Presets: every handler changes the in-memory list synchronously (no
  // await between reading and replacing it), then saves.
  const savePresets = async (): Promise<WidgetPreset[]> => {
    const snapshot = presets
    await persist('presets', () => setWidgetPresets(snapshot))
    return presets.map((p) => ({ ...p, look: { ...p.look } }))
  }
  ipcMain.handle('widget:getPresets', async () => {
    await loaded
    return presets.map((p) => ({ ...p, look: { ...p.look } }))
  })
  ipcMain.handle('widget:savePreset', async (_event, name: unknown, id?: unknown) => {
    await loaded
    if (id !== undefined && id !== null && !isPresetId(id)) throw new Error('bad preset id')
    presets = savePresetIn(presets, settings, name, id, presetRand)
    return savePresets()
  })
  ipcMain.handle('widget:renamePreset', async (_event, id: unknown, name: unknown) => {
    await loaded
    presets = renamePresetIn(presets, id, name)
    return savePresets()
  })
  ipcMain.handle('widget:deletePreset', async (_event, id: unknown) => {
    await loaded
    presets = deletePresetIn(presets, id)
    return savePresets()
  })
  ipcMain.handle('widget:applyPreset', async (_event, id: unknown) => {
    await loaded
    const preset = presets.find((p) => p.id === id)
    if (preset) {
      settings = applyLook(settings, preset.look)
      const snapshot = settings
      await persist('settings', () => setWidgetSettings(snapshot))
      await broadcastSettings()
    }
    return { ...settings }
  })
  ipcMain.handle('widget:getStatus', async () => {
    await loaded
    return status()
  })
  ipcMain.handle('widget:retry', async () => {
    await loaded
    if (settings.enabled && !server) await enqueue()
    return status()
  })
  ipcMain.on('widget:state', (event, raw: unknown) => {
    if (!fromMainWindow(event.sender)) return
    latestState = withCovers(sanitizeNowPlaying(raw))
    latestAt = Date.now()
    server?.setState(latestState, latestAt)
  })
  ipcMain.on('widget:spectrum', (event, raw: unknown) => {
    if (!server || !settings.visualizer || server.clients() === 0) return
    if (!fromMainWindow(event.sender)) return
    const bands = sanitizeSpectrum(raw)
    if (bands) server.sendSpectrum(bands)
  })

  await loaded
  if (settings.enabled) await enqueue()
}

// The app language changed: «Далее»/"Next" on the page follows it.
export function widgetLangChanged(): void {
  void broadcastSettings()
}

// before-quit: close the server and every open connection.
export function stopWidget(): void {
  quitting = true
  const srv = server
  server = null
  if (srv) {
    void srv.stop().then(() => console.log('[widget] stopped'))
  }
}
