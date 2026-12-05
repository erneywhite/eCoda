import { app, shell, BrowserWindow, ipcMain, protocol, screen, Tray, Menu, nativeImage, session, globalShortcut, systemPreferences, clipboard, powerMonitor } from 'electron'
import { join } from 'path'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { Readable } from 'node:stream'
import icon from '../../resources/icon.png?asset'
import {
  checkBrowserLogin,
  PROFILE_SWITCH_LOGIN_TIMEOUT_MS,
  verifyBrowserLogin,
  startYtdlpDaemon,
  stopYtdlpDaemon,
  initYtdlp,
  checkYtdlpUpdate,
  getYtdlpVersionInfo,
  restartYtdlpDaemonWhenIdle,
  readFirefoxProfileGroups
} from './ytdlp'
import {
  commitProfileChoice,
  decideAndApplyProfile,
  forceProfilesDisconnected,
  getProfileState,
  listProfiles,
  onProfileState,
  previewProfile,
  resetProfilesForDisconnect,
  resolveProfile,
  restoreActiveProfile,
  sameProfile,
  setProfileGroupReader,
  withProfileLock,
  type ProfileState
} from './profiles'
import { getActiveProfile, profileLogLabel, type ProfileDecision } from './browser-profiles'
import {
  detectBrowsers,
  getBrowser,
  getCookiesFilePath,
  setBrowser,
  disconnect,
  ytdlpBrowserArg,
  checkBrowserAccess,
  getDefaultTab,
  setDefaultTab,
  getAutoContinue,
  setAutoContinue,
  getReportHistory,
  setReportHistory,
  getPinnedPlaylists,
  togglePinnedPlaylist,
  updatePinSnapshot,
  getRecentAddPlaylists,
  pushRecentAddPlaylist,
  getLang,
  setLang,
  getAudioQuality,
  setAudioQuality,
  getShuffleMode,
  setShuffleMode,
  getRepeatMode,
  setRepeatMode,
  getCloseAction,
  setCloseAction,
  getMediaKeyMode,
  setMediaKeyMode,
  getAudioOutputDevice,
  setAudioOutputDevice,
  getCrossfadeDuration,
  setCrossfadeDuration,
  getVolume,
  setVolume,
  getEqualizer,
  setEqualizer,
  getPlaylistOverride,
  setPlaylistOverride,
  getWindowState,
  setWindowState,
  getLastSession,
  setLastSession,
  clearLastSession,
  updateLastSessionPosition,
  flushPendingConfigWrite,
  type AudioOutputDevice,
  type AudioQuality,
  type CloseAction,
  type EqualizerState,
  type PlaylistOverride,
  type RepeatMode,
  type Lang,
  type LastSession,
  type MediaKeyMode,
  type PinnedPlaylist,
  type RecentPlaylist,
  type WindowState
} from './auth'
import { installLogger, getLogPath } from './logger'
import { deleteCookieFile, removeStaleCookieDumps, sanitizeCookieFile } from './cookie-file'
import { isVideoId } from './validate'
import { initWidget, stopWidget, widgetLangChanged } from './widget'
import { clampToWorkArea, defaultBounds, minSizeFor, sameRect, type Rect } from './window-bounds'
import {
  searchSongs,
  getHomeSections,
  getPlaylistTracks,
  getLibraryPlaylists,
  getAddablePlaylists,
  addTrackToPlaylist,
  removeTrackFromPlaylist,
  resetInnertube,
  likeTrack,
  getRadioForTrack,
  getArtistView
} from './metadata'
import {
  resolveCached,
  queuePrefetch,
  clearResolverCache,
  dropResolverEntries,
  type ResolveOptions
} from './resolver'
import { CodedError, codeFromUnknown, toCoded } from './errors'
import {
  configureSessionRefresh,
  markSessionHealthy,
  type RefreshOutcome
} from './session-refresh'
import {
  downloadOne,
  downloadMany,
  deleteDownloadedTrack,
  getCachedFilePath,
  getCachedThumbPath,
  getCacheStats,
  clearAllDownloads,
  cancelDownload,
  cancelBulkDownloads,
  getDownloadedStatus,
  listDownloadedTracks,
  getDownloadsAsPlaylist,
  verifyCache,
  getOfflineDir,
  type TrackInfo
} from './downloads'
import { importCookiesToMusicSession, clearMusicSessionCookies, MUSIC_PARTITION } from './library-session'
import { harvestTokens, resetHarvest, browseViaPage, innertubeFetch, setAuthReadyGate } from './token-harvest'
import {
  clearHistoryQueue,
  flushHistoryQueue,
  onSessionRestored,
  reportPlay,
  setHistoryAccountProvider,
  setHistoryAccountRecheck,
  startHistoryScheduler
} from './history'
import { historyTopIds } from './history-logic'
import {
  activeAccountIdentity,
  clearAccountsForProfileSwitch,
  getAccountState,
  onAccountState,
  primeAccountIndex,
  refreshAccounts,
  resolveActiveAccount,
  selectAccount,
  setAutoSelectGate,
  type AccountReason
} from './accounts'
import {
  checkForUpdates,
  installUpdate,
  getUpdateState,
  setAutoUpdateMode,
  startUpdater,
  onUpdateStateChange,
  suppressInstallOnQuit,
  type UpdateState
} from './updater'
import { trayUpdateItem } from './update-logic'

// One eCoda at a time. eCoda usually lives in the tray, so launching it
// again from a shortcut used to start a second copy: double audio, two
// yt-dlp worker pools, and two processes overwriting the same config and
// cookie files. The second copy exits before doing anything and the first
// one brings its window up instead.
if (!app.requestSingleInstanceLock()) {
  app.exit(0)
}
// The window may have been closed (closeAction 'quit' on macOS, or a window
// destroyed for another reason): showAndFocusWindow recreates it.
app.on('second-instance', () => showAndFocusWindow())

let mainWindow: BrowserWindow | null = null
// System tray icon. Lives for the whole app lifetime; the menu items
// proxy back to the renderer via webContents.send('tray:command', cmd).
let tray: Tray | null = null
// Flips true on Cmd+Q / Alt+F4 / tray-Quit / autoUpdater quit, so the
// `close` interceptor lets the window actually close instead of
// hiding it back into the tray. Reset is never needed — once we're
// quitting, we're quitting.
let forceQuit = false
// In-memory mirror of the persisted closeAction. The `close` handler
// fires synchronously and can't `await getCloseAction()` from disk, so
// we load it on startup and re-sync whenever the user toggles the
// Settings UI (via the IPC handler below).
let closeActionCache: CloseAction = 'tray'
// Browser id whose data dir the startup reconnect couldn't read (macOS,
// no Full Disk Access) — null when fine. See checkBrowserAccess in auth.ts.
let needsAccessBrowser: string | null = null

// Privileged custom protocol so the renderer can play offline-cached audio
// without bumping into webSecurity / CSP rules that block bare file://
// URLs from a non-file:// page. Must be registered before app.ready —
// once whenReady() fires we then `protocol.handle('media', ...)` to wire
// up the actual file serving.
// corsEnabled: since Electron 45 (Chromium 156) a fetch() from the file://
// renderer to a custom scheme is blocked by CORS unless the scheme is
// CORS-enabled ("Cross origin requests are only supported for protocol
// schemes: ..."). That fetch is how the cover palette reads offline covers,
// and <audio crossorigin> with the EQ on needs the same for offline tracks.
// The handler already answers with Access-Control-Allow-Origin: *.
// No bypassCSP: the renderer CSP (src/renderer/index.html) lists media:
// explicitly in img-src, media-src and connect-src, so the scheme gets
// exactly those three uses instead of skipping the CSP altogether.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
])

// ---------------------------------------------------------------------------
// MEDIA-KEY MODE (boot-time) — must be decided BEFORE app.ready because
// disabling Chromium's built-in hardware-media-key handling is a command-line
// feature flag. Config reads everywhere else are async (auth.ts), so this one
// spot does a tiny synchronous read of config.json. In 'global' mode WE own
// the media keys via globalShortcut; Chromium's handler must be off or it
// grabs the keys first (through SMTC / Now Playing) and globalShortcut never
// fires. Why this mode exists: with the default 'system' integration,
// Chromium drops/parks the media session after a long pause + browser
// activity, and hardware media keys stop reaching the app (user-reported on
// both Windows and macOS). 'global' makes the keys deterministic while eCoda
// runs. See MediaKeyMode in auth.ts for the trade-offs.
// ---------------------------------------------------------------------------
let mediaKeyModeAtBoot: MediaKeyMode = 'system'
// True when 'global' was configured but couldn't be honoured this launch
// (macOS Accessibility permission missing) — we fell back to 'system' so
// the user keeps SOME media-key path instead of none. Surfaced to the
// renderer via settings:getMediaKeyStatus.
let globalModeFellBack = false
// config.json.bak is the fallback config-store.ts restores from when the
// main file is missing or broken; read it the same way here.
for (const name of ['config.json', 'config.json.bak']) {
  try {
    const rawCfg = readFileSync(join(app.getPath('userData'), name), 'utf8')
    if ((JSON.parse(rawCfg) as { mediaKeyMode?: string }).mediaKeyMode === 'global') {
      mediaKeyModeAtBoot = 'global'
    }
    break
  } catch {
    // first run / unreadable config → try the backup, then default 'system'
  }
}
// macOS: without the Accessibility permission globalShortcut cannot register
// media keys AT ALL. If we still disabled Chromium's handler we'd ship the
// worst of both worlds — no global shortcuts AND no SMTC/Now Playing path =
// zero media-key handling. So check the permission first (a plain C call,
// safe pre-ready) and fall back to 'system' for this launch when missing.
if (mediaKeyModeAtBoot === 'global' && process.platform === 'darwin') {
  try {
    if (!systemPreferences.isTrustedAccessibilityClient(false)) {
      mediaKeyModeAtBoot = 'system'
      globalModeFellBack = true
      console.warn(
        '[media-keys] global mode configured but Accessibility not granted — falling back to system integration for this launch'
      )
    }
  } catch {
    mediaKeyModeAtBoot = 'system'
    globalModeFellBack = true
  }
}
// Disabling Chromium's handler is WINDOWS-ONLY (and Linux, if we ever ship
// it). The HardwareMediaKeyHandling feature is not just key handling — it is
// Chromium's ENTIRE OS media integration: on macOS it registers the app with
// MPNowPlayingInfoCenter/MediaRemote (what Control Center, NotchNook-style
// apps, and AirPods controls read), on Windows it is the SMTC integration
// (media overlay, lockscreen widget). Killing it makes eCoda invisible to
// the OS as a media player.
//
// On macOS we DON'T need to kill it even in 'global' mode: Electron's
// globalShortcut intercepts media keys via a CGEventTap (that's why it needs
// Accessibility), which sits UPSTREAM of the system MediaRemote routing and
// consumes the event — Chromium's Now Playing handler never sees the key, so
// there's no double-trigger. Net result on mac: deterministic keys via the
// event tap AND the app stays registered in Now Playing (visible/controllable
// from NotchNook & co).
//
// On Windows the order is reversed — Chromium's SMTC integration grabs the
// keys first and globalShortcut never fires (verified on the Windows side in
// 1.4.0 dev) — so there the feature flag must stay off in 'global' mode, at
// the cost of SMTC visibility.
if (mediaKeyModeAtBoot === 'global' && process.platform !== 'darwin') {
  app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling')
}

// Registers the OS-global media-key shortcuts ('global' mode only). Clicks
// route through the same tray:command IPC the tray menu uses, so the
// renderer's existing playback handlers stay the single source of truth.
// On macOS this needs the Accessibility permission — without it
// globalShortcut.register silently fails for media keys, so we check and
// log rather than half-work.
// True only when ALL three media keys registered successfully — the renderer
// reads this (settings:getMediaKeyStatus) and warns the user if 'global'
// mode is configured but the keys didn't actually take (e.g. another
// global-hotkey app owns them), because in that state Chromium's handler is
// already disabled and media keys would otherwise be silently dead.
let globalMediaKeysActive = false

function registerGlobalMediaKeys(): void {
  if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) {
    // Normally unreachable (the boot block falls back to 'system' in this
    // case), but kept as a belt-and-braces guard.
    console.warn('[media-keys] Accessibility not granted — keys NOT registered')
    return
  }
  const bindings: Array<[string, 'play-pause' | 'next' | 'prev']> = [
    ['MediaPlayPause', 'play-pause'],
    ['MediaNextTrack', 'next'],
    ['MediaPreviousTrack', 'prev']
  ]
  let allOk = true
  for (const [accelerator, cmd] of bindings) {
    const ok = globalShortcut.register(accelerator, () => sendTrayCommand(cmd))
    allOk = allOk && ok
    console.log(`[media-keys] global register ${accelerator}: ${ok}`)
  }
  globalMediaKeysActive = allOk
}

// Validate saved bounds against the live display layout — a monitor that
// was attached last session may be gone now, in which case the window would
// "open" off-screen and look like it never launched. We require the bounds
// to intersect at least one display's workArea with a 100px overlap so a
// barely-clipped window still counts as on-screen.
function isOnScreen(b: { x: number; y: number; width: number; height: number }): boolean {
  const displays = screen.getAllDisplays()
  for (const d of displays) {
    const wa = d.workArea
    const ix = Math.max(b.x, wa.x)
    const iy = Math.max(b.y, wa.y)
    const ax = Math.min(b.x + b.width, wa.x + wa.width)
    const ay = Math.min(b.y + b.height, wa.y + wa.height)
    if (ax - ix >= 100 && ay - iy >= 100) return true
  }
  return false
}

// Debounced window-state writer. resize/move fire dozens of times per
// second while dragging; we coalesce them into a single config write.
let saveStateTimer: NodeJS.Timeout | null = null
function scheduleSaveWindowState(): void {
  if (saveStateTimer) clearTimeout(saveStateTimer)
  saveStateTimer = setTimeout(() => {
    saveStateTimer = null
    const state = windowStateToSave()
    if (!state) return
    void setWindowState(state).catch((err) => console.warn('[window-state] save failed:', err))
  }, 400)
}

// The geometry worth restoring next launch, or null when there is nothing
// sensible to save. In mini mode the window rect is the mini-player's (a
// 280x320 square would pass the size filter and come back as an 800x520
// window half off-screen), so the normal window's bounds from before mini
// mode are saved instead.
function windowStateToSave(): WindowState | null {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  if (miniActive) {
    if (!preMiniBounds) return null
    // exitMiniMode brings the window back unmaximized, so a launch after
    // quitting from mini mode does the same.
    return { ...preMiniBounds, isMaximized: false }
  }
  // Don't save zero/minimized states — restoring to (0,0,0,0) would
  // make the next launch look broken.
  if (mainWindow.isMinimized()) return null
  const isMaximized = mainWindow.isMaximized()
  // While maximized (or fullscreen), getBounds() returns the screen-sized
  // rect. We want the RESTORED bounds for next-launch sizing.
  const b = isMaximized || mainWindow.isFullScreen() ? mainWindow.getNormalBounds() : mainWindow.getBounds()
  if (b.width < 200 || b.height < 200) return null
  return { x: b.x, y: b.y, width: b.width, height: b.height, isMaximized }
}

// Minimum window size for the display the window (or a rect) is on: the
// designed 800x520, but never larger than that display's work area.
function minWindowSizeFor(b: Rect): { width: number; height: number } {
  return minSizeFor(screen.getDisplayMatching(b).workArea)
}

// After a display change (scaling switched, monitor unplugged, resolution
// changed) the window can end up larger than its work area or partly
// off-screen. Re-apply the minimum for the current display and pull the
// window back inside. Mini mode keeps its fixed size; exitMiniMode applies
// the fresh minimum itself. A maximized window is left to the OS, only its
// minimum is updated.
// Set when a display change hit a maximized/minimized window: its normal
// bounds are fitted on the next unmaximize/restore.
let refitPending = false

function refitMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (miniActive) {
    // The mini-player keeps its fixed size; only bring it back on screen.
    const b = mainWindow.getBounds()
    const wa = screen.getDisplayMatching(b).workArea
    const x = Math.min(Math.max(b.x, wa.x), wa.x + Math.max(0, wa.width - b.width))
    const y = Math.min(Math.max(b.y, wa.y), wa.y + Math.max(0, wa.height - b.height))
    if (x !== b.x || y !== b.y) mainWindow.setBounds({ x, y, width: b.width, height: b.height }, false)
    return
  }
  const normal = mainWindow.isMaximized() ? mainWindow.getNormalBounds() : mainWindow.getBounds()
  const display = screen.getDisplayMatching(normal)
  const wa = display.workArea
  const min = minSizeFor(wa)
  mainWindow.setMinimumSize(min.width, min.height)
  if (mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) {
    refitPending = true
    return
  }
  refitPending = false
  // Only move a window that no longer fits: one left straddling two monitors
  // or partly past an edge on purpose stays where it is.
  const tooBig = normal.width > wa.width || normal.height > wa.height
  if (isOnScreen(normal) && (!tooBig || coveredByDisplays(normal))) return
  const target = isOnScreen(normal) ? clampToWorkArea(normal, wa) : defaultBounds(screen.getPrimaryDisplay().workArea)
  if (!sameRect(target, normal)) mainWindow.setBounds(target, false)
}

// True when the rect lies fully inside the union of the displays' work
// areas (displays don't overlap, so summed intersections = covered area).
// A window stretched across two monitors on purpose counts as fitting.
function coveredByDisplays(r: Rect): boolean {
  let covered = 0
  for (const d of screen.getAllDisplays()) {
    const wa = d.workArea
    const w = Math.min(r.x + r.width, wa.x + wa.width) - Math.max(r.x, wa.x)
    const h = Math.min(r.y + r.height, wa.y + wa.height) - Math.max(r.y, wa.y)
    if (w > 0 && h > 0) covered += w * h
  }
  return covered >= r.width * r.height
}

// The minimum follows the display the window is on (dragging it to a smaller
// screen must not leave a minimum larger than that screen).
function updateMinForCurrentDisplay(): void {
  if (!mainWindow || mainWindow.isDestroyed() || miniActive) return
  const min = minSizeFor(screen.getDisplayMatching(mainWindow.getBounds()).workArea)
  const [w, h] = mainWindow.getMinimumSize()
  if (w !== min.width || h !== min.height) mainWindow.setMinimumSize(min.width, min.height)
}

// macOS natural scrolling (see app:naturalScroll). null until first read.
let naturalScrollCache: boolean | null = null
let naturalScrollRead: Promise<boolean> | null = null
function refreshNaturalScroll(): Promise<boolean> {
  if (naturalScrollRead) return naturalScrollRead
  naturalScrollRead = new Promise<boolean>((resolve) => {
    execFile(
      'defaults',
      ['read', '-g', 'com.apple.swipescrolldirection'],
      { encoding: 'utf8', timeout: 2000 },
      (err, stdout) => {
        // Absent key (defaults exits non-zero) = the macOS default, ON.
        const v = err ? true : String(stdout).trim() !== '0'
        naturalScrollCache = v
        resolve(v)
      }
    )
  }).finally(() => {
    naturalScrollRead = null
  })
  return naturalScrollRead
}

// Single-flight: a second launch or a tray click while the window is being
// made must not make a second one.
let creatingWindow: Promise<void> | null = null
function ensureMainWindow(): Promise<void> {
  if (mainWindow && !mainWindow.isDestroyed()) return Promise.resolve()
  if (!creatingWindow) {
    creatingWindow = createWindow().finally(() => {
      creatingWindow = null
    })
  }
  return creatingWindow
}

async function createWindow(): Promise<void> {
  const saved = await getWindowState().catch(() => null)
  // Start from saved bounds if they exist AND are still on-screen, fitted
  // into the work area of the display they land on (a scaling change since
  // the last run can make them larger than that screen). Otherwise use a
  // first-run size derived from the primary display, centred.
  const savedRect: Rect | null =
    saved && typeof saved.x === 'number' && typeof saved.y === 'number'
      ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
      : null
  // A saved rect below the minimum (an older version saved the square
  // mini-player's 280x320) would be grown to the minimum in place and stick
  // out past the screen edge: fit it like an off-display one.
  const belowMin = (r: Rect): boolean => {
    const min = minWindowSizeFor(r)
    return r.width < min.width || r.height < min.height
  }
  const initial: Rect =
    savedRect && isOnScreen(savedRect)
      ? coveredByDisplays(savedRect) && !belowMin(savedRect)
        ? savedRect
        : clampToWorkArea(savedRect, screen.getDisplayMatching(savedRect).workArea)
      : defaultBounds(screen.getPrimaryDisplay().workArea)
  const initialMin = minWindowSizeFor(initial)

  const isMac = process.platform === 'darwin'
  mainWindow = new BrowserWindow({
    width: initial.width,
    height: initial.height,
    x: initial.x,
    y: initial.y,
    minWidth: initialMin.width,
    minHeight: initialMin.height,
    show: false,
    autoHideMenuBar: true,
    // Frameless on both platforms but with the OS-native window-control
    // affordances:
    //   Windows — 'hidden' (no chrome, our custom min/max/close render
    //             in the header).
    //   macOS   — 'hiddenInset' keeps the traffic lights (red/yellow/
    //             green) at the top-left, positioned to vertically
    //             centre on our 40px-tall header. The renderer hides
    //             our right-side custom window-controls on darwin
    //             since traffic lights cover the same functions.
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    trafficLightPosition: isMac ? { x: 14, y: 16 } : undefined,
    backgroundColor: '#0c0816',
    title: 'eCoda',
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // The preload only needs contextBridge + ipcRenderer, which work in
      // a sandboxed renderer. The sandbox keeps a renderer compromise from
      // reaching Node.
      sandbox: true,
      // DevTools available in dev only — installed users shouldn't be
      // staring at a debugger by default, and disabling them here also
      // blocks Ctrl+Shift+I + the View → Developer Tools menu item.
      devTools: !app.isPackaged,
      // Keep requestAnimationFrame + timers running at full rate when the
      // window is in the background or OCCLUDED by another window.
      // Chromium otherwise throttles rAF to ~0 fps for occluded windows,
      // which stalled the crossfade gain ramp (runFadeAnimation) — the
      // incoming track stayed pinned at gain 0 (silent) while the
      // outgoing track played out and ended, so the next track "switched"
      // in the UI but produced no sound. A music player should never
      // throttle its own audio transitions when buried behind a window.
      backgroundThrottling: false
    }
  })

  // Maximize after creation, not via the BrowserWindow options, so the
  // RESTORED bounds we just passed in stick when the user un-maximizes.
  if (saved?.isMaximized) mainWindow.maximize()

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
    // DevTools open by default in dev only — easier to inspect renderer
    // logs and network without poking Ctrl+Shift+I every launch.
    if (!app.isPackaged) {
      mainWindow?.webContents.openDevTools({ mode: 'detach' })
    }
  })

  // Window geometry persistence: every move/resize/maximize change kicks
  // a debounced write. close() fires AFTER the bounds are zeroed, so we
  // also save on 'close' to capture the very last state explicitly.
  mainWindow.on('resize', scheduleSaveWindowState)
  mainWindow.on('move', scheduleSaveWindowState)
  mainWindow.on('maximize', scheduleSaveWindowState)
  mainWindow.on('unmaximize', scheduleSaveWindowState)
  mainWindow.on('moved', updateMinForCurrentDisplay)
  const refitIfPending = (): void => {
    if (refitPending) refitMainWindow()
  }
  mainWindow.on('unmaximize', refitIfPending)
  mainWindow.on('restore', refitIfPending)
  // Mini-player stays on top. On Windows the topmost flag is lost after a
  // hide()/show() round trip (close-to-tray and back from the tray in mini
  // mode) while isAlwaysOnTop() still reports true, so the mini window
  // drops behind other windows for good. Re-assert it whenever the window
  // shows, restores or loses focus, and when something clears it.
  // Our own off/on below fires always-on-top-changed(false) too; the guard
  // keeps that from re-entering.
  let reassertingTop = false
  const keepMiniOnTop = (why: string): void => {
    if (!mainWindow || mainWindow.isDestroyed() || !miniActive || reassertingTop) return
    reassertingTop = true
    try {
      // Off then on: setAlwaysOnTop(true) is a no-op while Electron believes
      // the flag is already set.
      mainWindow.setAlwaysOnTop(false)
      mainWindow.setAlwaysOnTop(true, TOPMOST_LEVEL)
    } finally {
      reassertingTop = false
    }
    if (why !== 'blur') console.log(`[mini] on top re-asserted (${why})`)
  }
  mainWindow.on('show', () => keepMiniOnTop('show'))
  mainWindow.on('restore', () => keepMiniOnTop('restore'))
  mainWindow.on('blur', () => keepMiniOnTop('blur'))
  mainWindow.on('always-on-top-changed', (_e, isOnTop) => {
    if (!isOnTop && miniActive && !reassertingTop) setImmediate(() => keepMiniOnTop('cleared'))
  })
  mainWindow.on('leave-full-screen', refitIfPending)
  // Renderer warnings and errors go to main.log too: playback recovery
  // (stream errors, re-resolves, skips) is driven from the renderer, and the
  // packaged app has no DevTools to read them from. Event-object form: the
  // positional (event, level, message, ...) arguments are deprecated since
  // Electron 35 and removed in 47; `level` is a string there.
  mainWindow.webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') console.warn('[renderer]', e.message)
  })
  // Push the maximized flag to the renderer so the custom titlebar's
  // maximize/restore button can swap its icon when the user uses Aero
  // snap, the system menu, or a double-click on the drag region —
  // anything that toggles the state without going through our buttons.
  mainWindow.on('maximize', () => mainWindow?.webContents.send('window:maximize-changed', true))
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('window:maximize-changed', false))
  mainWindow.on('close', (event) => {
    // Save the final geometry regardless of whether we're actually
    // closing or just minimising to tray — the user might restart
    // tomorrow having hidden the window today, and the bounds should
    // still survive that.
    if (saveStateTimer) {
      clearTimeout(saveStateTimer)
      saveStateTimer = null
    }
    const finalState = windowStateToSave()
    if (finalState) {
      void setWindowState(finalState).catch((err) => console.warn('[window-state] final save failed:', err))
    }
    // Hide-to-tray interception. `closeActionCache` is the in-memory
    // mirror of config.closeAction; `forceQuit` is true when the user
    // picked Quit (tray menu / Cmd+Q / before-quit fired for any
    // reason), in which case we let the close go through.
    if (closeActionCache === 'tray' && !forceQuit) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })

  // Windows logoff / shutdown: the installer must not start while the
  // session is ending.
  if (process.platform === 'win32') {
    mainWindow.on('session-end', () => suppressInstallOnQuit())
  }

  mainWindow.on('closed', () => {
    mainWindow = null
    // A window made later (second launch, tray, Dock) starts as a normal
    // window; mini mode belonged to this one.
    miniActive = false
    preMiniBounds = null
    pendingMiniLayout = null
    // closeAction 'quit' (the close was not turned into a hide): leave.
    // window-all-closed can't be relied on: the hidden proxy windows of
    // token-harvest keep it from firing, which left a process with a tray
    // icon and no window. macOS keeps the app alive (Dock convention).
    if (process.platform !== 'darwin' && !forceQuit) {
      forceQuit = true
      app.quit()
    }
  })

  // Open external links in the system browser, never in-app. Only https:
  // other schemes (file:, custom protocol handlers) can launch programs.
  mainWindow.webContents.setWindowOpenHandler((details) => {
    try {
      if (new URL(details.url).protocol === 'https:') void shell.openExternal(details.url)
      else console.warn('[window-open] blocked non-https URL:', details.url)
    } catch {
      console.warn('[window-open] blocked malformed URL')
    }
    return { action: 'deny' }
  })
  // The window only ever shows our own UI. Without this, a link or a file
  // dropped onto the window would navigate it, and the preload API would
  // be handed to whatever page loaded.
  mainWindow.webContents.on('will-navigate', (event) => {
    const url = event.url
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.startsWith(devUrl)) return
    event.preventDefault()
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  // Declare a stable Windows AppUserModelID. Without it Windows has no app
  // identity to hang taskbar features on — the thumbnail-toolbar buttons
  // (prev/play/next) silently don't appear, and toast/SMTC grouping is
  // flaky. Must match the NSIS appId so the dev run, the installed app, and
  // its shortcut all share one identity. No-op on macOS/Linux. (In dev the
  // process is electron.exe; this is what makes the thumbnail toolbar show
  // there too, not just in the packaged build.)
  if (process.platform === 'win32') app.setAppUserModelId('com.erneywhite.ecoda')
  // First thing after ready: hook console.log/warn/error into a file at
  // <userData>/main.log. The packaged app has no stdout console visible
  // to the user; without this we'd be flying blind whenever a bug needs
  // diagnosing from a real install.
  installLogger()
  // The YouTube partition never needs camera, mic, notifications or the
  // like; refuse every permission prompt a page there could raise.
  session.fromPartition(MUSIC_PARTITION).setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  // Versions before 1.6.4 kept the browser's whole cookie jar in the
  // cookies file. Strip it down to YouTube/Google before anything reads it.
  try {
    const dropped = sanitizeCookieFile(getCookiesFilePath())
    if (dropped > 0) console.log(`[cookies] removed ${dropped} non-YouTube cookies from the cookies file`)
    const stale = removeStaleCookieDumps(getCookiesFilePath())
    if (stale > 0) console.log(`[cookies] removed ${stale} leftover browser dump file(s)`)
  } catch (err) {
    console.warn('[cookies] could not sanitize the cookies file:', err)
  }
  // Pick the yt-dlp copy to run (bundled vs. a newer download in userData)
  // and schedule the background update checks. Must precede anything that
  // spawns yt-dlp — the startup reconnect below does.
  initYtdlp()
  // Wire up media:// — translates media://<kind>/<videoId> to the file
  // on disk and lets Electron's net module stream it (Range requests,
  // content-type sniffing, the lot). HTML5 <audio>/<img>/background-image
  // talk to it identically to a regular https stream.
  //
  //   media://audio/<videoId>  → cached audio file
  //   media://thumb/<videoId>  → cached cover thumbnail
  //
  // Standard-scheme URLs lowercase their host (per URL spec). The kind
  // labels are all-lowercase so that's fine; the videoId lives in the
  // path which preserves case.
  //
  // We implement Range request handling ourselves rather than delegating
  // to net.fetch(file:// ...). Without proper byte-range support the
  // <audio> element sees `seekable = [0, 0]` and clamps any seek to 0 —
  // the seek bar becomes a "restart" button. 206 Partial Content with
  // Content-Range tells the player it can seek anywhere in the file.
  protocol.handle('media', (request) => {
    const u = new URL(request.url)
    const kind = u.hostname
    const videoId = u.pathname.replace(/^\//, '').trim()
    let path: string | null = null
    // corsEnabled scheme: error responses need ACAO too, or a missing file
    // surfaces as a CORS failure instead of a plain !res.ok.
    const notFound = (): Response =>
      new Response('not found', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } })
    if (!isVideoId(videoId)) return notFound()
    if (kind === 'audio') path = getCachedFilePath(videoId)
    else if (kind === 'thumb') path = getCachedThumbPath(videoId)
    if (!path) {
      console.warn(`[media://] not found ${kind}/${videoId} (url=${request.url})`)
      return notFound()
    }

    let fileSize: number
    try {
      fileSize = statSync(path).size
    } catch (err) {
      console.warn(`[media://] stat failed for ${path}:`, err)
      return notFound()
    }

    // Pick a MIME type the <audio>/<img> element will accept. yt-dlp's
    // bestaudio for Premium is webm/Opus; medium falls back to m4a/AAC.
    // Thumbnails are always saved as .jpg (we don't sniff source format).
    const ext = path.split('.').pop()?.toLowerCase() ?? ''
    const mime = kind === 'thumb'
      ? 'image/jpeg'
      : ext === 'webm' ? 'audio/webm'
      : ext === 'm4a' || ext === 'mp4' ? 'audio/mp4'
      : ext === 'opus' ? 'audio/ogg'
      : ext === 'mp3' ? 'audio/mpeg'
      : 'application/octet-stream'

    // ACAO so the renderer can route this audio through Web Audio
    // (the equalizer). media:// is a different scheme from the app
    // origin → cross-origin → without this header a
    // MediaElementSourceNode built from it would be "tainted" and
    // Web Audio would output silence. Harmless for the <img> thumbs.
    const cors = { 'Access-Control-Allow-Origin': '*' }

    const rangeHeader = request.headers.get('range')
    if (!rangeHeader) {
      // Full-file response, but advertise byte-range support so the
      // first follow-up seek triggers a 206 path.
      return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
        status: 200,
        headers: {
          'Content-Length': String(fileSize),
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          ...cors
        }
      })
    }

    // Range: bytes=START-END (END is optional). HTML5 audio sends these
    // formats; we don't need to support multipart ranges.
    const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim())
    if (!m) {
      return new Response('invalid range', {
        status: 416,
        headers: { 'Content-Range': `bytes */${fileSize}`, 'Access-Control-Allow-Origin': '*' }
      })
    }
    const start = Number(m[1])
    const end = m[2] ? Math.min(Number(m[2]), fileSize - 1) : fileSize - 1
    if (Number.isNaN(start) || start >= fileSize || start > end) {
      return new Response('range not satisfiable', {
        status: 416,
        headers: { 'Content-Range': `bytes */${fileSize}`, 'Access-Control-Allow-Origin': '*' }
      })
    }
    const chunkSize = end - start + 1
    return new Response(
      Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream,
      {
        status: 206,
        headers: {
          'Content-Length': String(chunkSize),
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          ...cors
        }
      }
    )
  })

  // Inject Access-Control-Allow-Origin onto the googlevideo audio
  // responses so the renderer can pipe online streams through Web
  // Audio (the equalizer) without the cross-origin "taint → silence"
  // problem. The <audio> elements carry crossorigin="anonymous"; for
  // that to untaint the MediaElementSourceNode the response must echo
  // an ACAO header, which googlevideo doesn't always send. Scoped to
  // googlevideo only so we don't touch anything else in the session.
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ['*://*.googlevideo.com/*'] },
    (details, callback) => {
      const headers = { ...details.responseHeaders }
      // Strip any existing case-variant to avoid duplicates, then set.
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'access-control-allow-origin') delete headers[k]
      }
      headers['Access-Control-Allow-Origin'] = ['*']
      callback({ responseHeaders: headers })
    }
  )

  ipcMain.handle('auth:browsers', () => detectBrowsers())
  ipcMain.handle('auth:status', () => getBrowser())
  ipcMain.handle('auth:connect', async (_event, browser: string) => {
    // macOS: probe the browser's data dir first. Without Full Disk Access
    // it's EPERM, and yt-dlp would just say "could not find cookies
    // database" — tell the renderer to ask for the permission instead of
    // claiming the user isn't signed in. Must run before ytdlpBrowserArg,
    // which for Firefox forks reads the same dir and returns null on EPERM.
    const myEpoch = ++authEpoch
    connectsInFlight++
    try {
    // A refresh still running for the previous account would write its
    // cookies over this one's: give it a moment to finish (it sees the new
    // epoch and discards its result either way).
    await waitForReconnect()
    if (checkBrowserAccess(browser) === 'denied') {
      console.warn(`[auth:connect] no access to ${browser} data — Full Disk Access needed`)
      return 'needs-access'
    }
    // Read the profile the decision below will pick (the only one, or a
    // saved choice for this browser); with several and none chosen, yt-dlp's
    // default for now, and the renderer asks.
    const preview = await previewProfile(browser)
    const arg = ytdlpBrowserArg(browser, preview.activeId)
    if (!arg) return false
    const ok = await verifyBrowserLogin(arg, () => myEpoch === authEpoch)
    // Overtaken by another Connect or a Disconnect: that one wins.
    if (myEpoch !== authEpoch) return false
    if (ok) {
      needsAccessBrowser = null
      markSessionHealthy()
      await setBrowser(browser)
      // Save and apply the profile decision (re-validated on disk).
      await resolveProfile('connect').catch((err) =>
        console.warn('[auth:connect] profile decision failed:', err)
      )
      if (!sameProfile(getProfileState().activeId, preview.activeId)) {
        // shortcut: the profile folders changed between the preview and the
        // decision (seconds apart), so the cookies just read may come from
        // another profile; the next session refresh or profile pick fixes
        // it. Redo the read here if this ever shows up in logs.
        console.warn('[auth:connect] profile changed during connect; cookies may be from the previous pick')
      }
      // The cookies file was just refreshed by verifyBrowserLogin; force
      // youtubei.js to pick them up on the next request.
      resetInnertube()
      resetHarvest()
      // Find the browser's accounts and point requests at the selected one
      // before the renderer starts loading the library.
      await resolveAccountBounded('connect', () => myEpoch === authEpoch)
      if (myEpoch !== authEpoch) return false
      // Push the same cookies into the persist:music partition so the
      // Library tab's <webview> sees a live YT Music session, then prime
      // the token harvest in the background so Phase B paths are warm.
      void importCookiesToMusicSession()
        .then(() => harvestTokens())
        .catch((err) => console.warn('[auth:connect] post-import flow failed:', err))
      // A reconnect after an expired session: plays held meanwhile go out.
      onSessionRestored()
    }
    return ok
    } finally {
      connectsInFlight--
    }
  })
  ipcMain.handle('auth:disconnect', async () => {
    ++authEpoch
    // A refresh in flight would re-import the old cookies after the wipe
    // below: give it a moment (it sees the new epoch and discards them
    // anyway), but never let Disconnect hang on a slow browser read.
    await waitForReconnect()
    await disconnect()
    // No profile in use any more. The locked reset waits for a profile
    // switch in flight (it sees the new epoch and stops at its next step),
    // but that can take a cookie read plus account discovery: after
    // PROFILE_RESET_WAIT_MS the state is reset directly, and the locked
    // reset still runs after the switch to clear anything it wrote late.
    const lockedReset = resetProfilesForDisconnect().then(
      () => true,
      (err) => {
        console.warn('[auth:disconnect] profile reset failed:', err)
        return true
      }
    )
    let resetTimer: ReturnType<typeof setTimeout> | undefined
    const resetDone = await Promise.race([
      lockedReset,
      new Promise<boolean>((resolve) => {
        resetTimer = setTimeout(() => resolve(false), PROFILE_RESET_WAIT_MS)
      })
    ])
    clearTimeout(resetTimer)
    if (!resetDone) {
      console.warn('[auth:disconnect] profile switch still running; profile state reset without waiting')
      await forceProfilesDisconnected().catch((err) =>
        console.warn('[auth:disconnect] profile reset failed:', err)
      )
    }
    // Back to index 0, selection cleared, renderer told 'not-connected'.
    await resolveActiveAccount('disconnect').catch((err) =>
      console.warn('[auth:disconnect] account reset failed:', err)
    )
    // No session, so nothing is "expired" any more: no stale banner.
    markSessionHealthy()
    resetInnertube()
    resetHarvest()
    clearResolverCache()
    // The resume-banner points at a track the user can no longer resolve
    // without auth. Drop it so we don't surface a dead link next launch.
    await clearLastSession()
    // Plays still waiting belong to the account being disconnected; a later
    // Connect may bring another one.
    await clearHistoryQueue('disconnect').catch((err) =>
      console.warn('[auth:disconnect] history queue reset failed:', err)
    )
    await clearMusicSessionCookies()
    // Without this the old account comes back: the proxy window and
    // youtubei.js re-import whatever the cookies file still holds.
    deleteCookieFile(getCookiesFilePath())
    return true
  })
  // Account picker (Settings → Account and the chooser dialog).
  ipcMain.handle('account:getState', () => getAccountState())
  ipcMain.handle('account:select', async (_event, channelId: unknown) => {
    const r = await selectAccount(channelId)
    if (r.changed) {
      await clearHistoryForAccountChange()
      notifyAccountSwitch()
    }
    return r.ok ? { ok: true } : { ok: false, error: r.error }
  })
  ipcMain.handle('account:refresh', async () => {
    // After any profile switch or refresh already queued: discovery on the
    // cookies of a profile that is about to be replaced would be dropped.
    // The lock is only waited for, not held, so a profile pick made during
    // discovery is not blocked by it.
    await withProfileLock(async () => undefined)
    const r = await refreshAccounts()
    if (r.changed) {
      await clearHistoryForAccountChange()
      notifyAccountSwitch()
    }
    return r.state
  })
  onAccountState((s) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('account:state', s)
  })
  // While the browser profile is unknown (several, none chosen) or the
  // chosen one is gone, cookies come from whichever profile was used last:
  // its only account is not saved as the user's choice.
  setAutoSelectGate(() => {
    const st = getProfileState().status
    return st !== 'needs-choice' && st !== 'missing'
  })
  // Firefox profile-manager names come from SQLite, read by bundled Python.
  setProfileGroupReader(readFirefoxProfileGroups)
  // Browser profile picker (above the account in Settings → Account).
  ipcMain.handle('profile:getState', () => getProfileState())
  ipcMain.handle('profile:select', (_event, id: unknown) =>
    selectBrowserProfile(id).catch((err): { ok: boolean; error?: string } => ({
      ok: false,
      error: toCoded(err, 'unknown').message
    }))
  )
  ipcMain.handle('profile:refresh', () => refreshBrowserProfiles())
  onProfileState((s: ProfileState) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('profile:state', s)
  })
  ipcMain.handle('auth:open-youtube', () => {
    shell.openExternal('https://www.youtube.com/')
    return true
  })
  // Pull side of the startup access check (the push is `auth:needs-access`),
  // so the renderer gets it even if it subscribed after the event fired.
  ipcMain.handle('auth:needs-access-status', () => needsAccessBrowser)
  // Deep-link to System Settings → Privacy & Security → Full Disk Access.
  // There is no API to request FDA with a system prompt, so the best we can
  // do is open the right pane for the user (verified on macOS 27.0.1).
  ipcMain.handle('auth:open-access-settings', () => {
    if (process.platform !== 'darwin') return false
    void shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
    )
    return true
  })
  // A fresh Full Disk Access grant isn't always visible to an already-
  // running process, so after granting the user restarts eCoda from here.
  ipcMain.handle('app:relaunch', () => {
    // A relaunch is not a real quit: a downloaded update must not install
    // here (it would exit without restarting).
    suppressInstallOnQuit()
    forceQuit = true
    app.relaunch()
    app.exit(0)
    return true
  })
  // Metadata rejections carry an ECODA_ERR code (auth / network / http /
  // unknown) in the message, so the renderer can tell "offline" from
  // "session gone" from "YouTube said no". Return shapes are unchanged.
  ipcMain.handle('metadata:search', (_event, query: string) =>
    searchSongs(query).catch(rethrowCoded)
  )
  ipcMain.handle('metadata:home', () => getHomeSections().catch(rethrowCoded))
  ipcMain.handle('metadata:playlist', (_event, id: string) =>
    getPlaylistTracks(id).catch(rethrowCoded)
  )
  // Native library (Phase B) — single section of the user's playlists,
  // fetched via the page-proxy so the server treats us as logged-in.
  ipcMain.handle('metadata:library-playlists', () => getLibraryPlaylists().catch(rethrowCoded))
  // Like / remove like (POST /like/like + /like/removelike via page-proxy).
  // Renderer sends boolean for the desired state; backend returns true if
  // YT accepted the action.
  ipcMain.handle('metadata:like', (_event, videoId: string, like: boolean) =>
    likeTrack(videoId, like)
  )
  // Add-to-playlist: list the user's editable playlists (albums + Liked
  // Music filtered out) so the right-click modal can show them as targets.
  ipcMain.handle('playlist:addable', () => getAddablePlaylists())
  // Recently-used add targets, most-recent-first — the modal's "Recent" row.
  ipcMain.handle('playlist:recent', () => getRecentAddPlaylists())
  // Push a track into a playlist via /browse/edit_playlist. On success we
  // record the playlist (with a title/cover snapshot the renderer passes in)
  // as the most-recent target so it floats to the top of the modal next time.
  ipcMain.handle(
    'playlist:addTrack',
    async (_event, playlist: RecentPlaylist, videoId: string) => {
      const ok = await addTrackToPlaylist(playlist.id, videoId)
      if (ok) await pushRecentAddPlaylist(playlist)
      return ok
    }
  )
  // Remove a track from a playlist via /browse/edit_playlist
  // (ACTION_REMOVE_VIDEO). Needs the row's setVideoId, not just the videoId.
  ipcMain.handle(
    'playlist:removeTrack',
    (_event, playlistId: string, videoId: string, setVideoId: string) =>
      removeTrackFromPlaylist(playlistId, videoId, setVideoId)
  )
  // Radio for a track — yt.music.getUpNext(videoId). Returns the related
  // tracks as a fresh sourceList for the player.
  ipcMain.handle('metadata:radio', (_event, videoId: string) =>
    getRadioForTrack(videoId).catch(rethrowCoded)
  )
  // Artist page — /browse on a channelId. Returns header + top songs +
  // album/single/related carousels for the new artist view.
  ipcMain.handle('metadata:artist', (_event, channelId: string) =>
    getArtistView(channelId).catch(rethrowCoded)
  )
  // Ensures the persist:music partition has fresh YouTube cookies before
  // the renderer mounts the Library <webview>. Idempotent.
  ipcMain.handle('library:prepare', async () => {
    try {
      const n = await importCookiesToMusicSession()
      return { ok: true, cookies: n }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  // Debug-only IPC: raw InnerTube dumps and token harvesting. Never
  // registered in the packaged app.
  if (!app.isPackaged) {
    // Diagnostic — pulls the live ytcfg.data_ from a hidden music.youtube.com
    // window. Phase B groundwork: visitor_data + client info we'll pipe into
    // youtubei.js so it stops being treated as anonymous.
    ipcMain.handle('debug:harvest-tokens', async () => {
      const t = await harvestTokens()
      return t
    })
    // Diagnostic — the first 5 video ids of YouTube Music history (the
    // active account's), to check that history:report landed. From the dev
    // console: await window.api.debug.historyTop()
    ipcMain.handle('debug:historyTop', async () => {
      try {
        const data = await innertubeFetch('/browse', { browseId: 'FEmusic_history' }, { requireAuth: true })
        return { ok: true, ids: historyTopIds(data, 5) }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
    // Diagnostic — dumps a /browse response to userData/debug-<id>.json so
    // we can inspect the raw shape next time YouTube changes the schema.
    ipcMain.handle('debug:save-browse', async (_event, browseId: string) => {
      try {
        const data = await innertubeFetch('/browse', { browseId })
        const file = join(app.getPath('userData'), `debug-${browseId.replace(/[^\w-]/g, '_')}.json`)
        const fs = await import('node:fs')
        fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf-8')
        console.log('[debug] wrote', file)
        return { ok: true, file }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
    // Diagnostic — proxies a /browse call through the hidden window so the
    // request gets signed by the real browser engine. Use to verify whether
    // logged_in flips to 1 this way (it should — the page itself shows
    // logged_in=true).
    ipcMain.handle('debug:browse-via-page', async (_event, browseId: string) => {
      const t0 = Date.now()
      try {
        const data = await browseViaPage(browseId)
        const ms = Date.now() - t0
        const d = data as Record<string, unknown>
        const responseContext = (d.responseContext ?? {}) as Record<string, unknown>
        const params = (responseContext.serviceTrackingParams ?? []) as Array<{
          service: string
          params?: Array<{ key: string; value: string }>
        }>
        const flat: Record<string, string> = {}
        for (const grp of params) {
          for (const p of grp.params ?? []) flat[`${grp.service}.${p.key}`] = p.value
        }
        console.log(
          `[browseViaPage] ${browseId} (${ms}ms) logged_in=${flat['GFEEDBACK.logged_in']} yt_li=${flat['CSI.yt_li']}`
        )
        return { ok: true, ms, loggedIn: flat['GFEEDBACK.logged_in'] === '1', topKeys: Object.keys(d) }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
  }
  // Resolves a single track's stream URL. yt-dlp is the only working path —
  // youtubei.js can't get music streams without po_token (see metadata.ts).
  // Resolves go through resolver.ts so re-clicks and prefetched tracks come
  // back from the in-memory cache instantly.
  //
  // opts.fresh: the renderer's <audio> failed on the URL it got, so never
  // hand a cached one back. opts.skipOffline: the downloaded file itself
  // failed, stream it instead. Rejections carry an ECODA_ERR code.
  ipcMain.handle('audio:resolve', async (_event, input: string, rawOpts?: unknown) => {
    const opts = parseResolveOptions(rawOpts)
    const browser = await getBrowser()
    if (!browser) {
      throw new CodedError('not-connected', 'no browser connected')
    }
    const arg = ytdlpBrowserArg(browser)
    if (!arg) {
      throw new CodedError('not-connected', 'cookies path unresolved')
    }
    // Dev-only failure injection for testing the renderer's recovery:
    // ECODA_DEBUG_FAIL_IDS=id1,id2 npm run dev
    if (
      !app.isPackaged &&
      typeof input === 'string' &&
      process.env.ECODA_DEBUG_FAIL_IDS?.split(',').map((s) => s.trim()).includes(input)
    ) {
      throw new CodedError('resolve', 'debug fail')
    }
    return resolveCached(input, arg, opts).catch((err) => {
      throw toCoded(err, 'resolve')
    })
  })
  // Fire-and-forget — renderer hands off "next N tracks" once playback
  // starts, so by the time the user clicks the next one its URL is ready.
  ipcMain.handle('audio:prefetch', async (_event, ids: string[]) => {
    const browser = await getBrowser()
    if (!browser) return false
    const arg = ytdlpBrowserArg(browser)
    if (!arg) return false
    queuePrefetch(Array.isArray(ids) ? ids : [], arg)
    return true
  })

  // -------- Downloads (Phase 2: offline cache) ---------------------------
  // Returns the subset of provided ids that are already cached on disk.
  ipcMain.handle('downloads:status', (_event, ids: string[]) =>
    getDownloadedStatus(Array.isArray(ids) ? ids : [])
  )
  ipcMain.handle('downloads:list', () => listDownloadedTracks())
  // Downloads a single track. Renderer passes the metadata it already has
  // so we don't fetch it twice. Live progress (0–100) is forwarded as
  // downloads:track-progress events keyed by videoId, so the UI can show
  // a real percentage ring instead of a generic spinner.
  ipcMain.handle('downloads:track', async (event, info: TrackInfo) => {
    const browser = await getBrowser()
    if (!browser) throw new Error('No browser connected')
    const arg = ytdlpBrowserArg(browser)
    if (!arg) throw new Error('Cookies unavailable')
    return downloadOne(info, arg, (percent) => {
      event.sender.send('downloads:track-progress', { videoId: info.videoId, percent })
    })
  })
  // Downloads a whole playlist sequentially. Progress events are streamed
  // back to the renderer so it can show "12 / 95" AND a live percentage on
  // the track that's currently being fetched. Returns a summary of what
  // worked and what failed so the UI can offer Retry-failed.
  ipcMain.handle('downloads:playlist', async (event, tracks: TrackInfo[]) => {
    const browser = await getBrowser()
    if (!browser) throw new Error('No browser connected')
    const arg = ytdlpBrowserArg(browser)
    if (!arg) throw new Error('Cookies unavailable')
    const summary = await downloadMany(
      Array.isArray(tracks) ? tracks : [],
      arg,
      (done, total, current, errored, errorReason) => {
        event.sender.send('downloads:progress', {
          done,
          total,
          videoId: current.videoId,
          title: current.title,
          errored,
          errorReason
        })
      },
      (videoId, percent) => {
        event.sender.send('downloads:track-progress', { videoId, percent })
      }
    )
    return summary
  })
  ipcMain.handle('downloads:delete', (_event, videoId: string) => deleteDownloadedTrack(videoId))
  ipcMain.handle('downloads:stats', () => getCacheStats())
  ipcMain.handle('downloads:clearAll', () => clearAllDownloads())
  // Cancel an in-flight per-track download (clicking ↓ on a track that's
  // currently being fetched). Kills the underlying yt-dlp process; the
  // .part file is swept up in downloadOne's catch block.
  ipcMain.handle('downloads:cancel', (_event, videoId: string) => cancelDownload(videoId))
  // Cancel an in-flight BULK download (the playlist-header progress
  // chip's ✕ button). Cancels the running downloadMany batch(es) and kills
  // only the yt-dlp processes they started; single-track downloads keep
  // going. The cancelled downloads:playlist call resolves right after.
  // Already-completed tracks stay on disk.
  ipcMain.handle('downloads:cancelAll', () => cancelBulkDownloads())
  // Scan the cache directory, reconcile manifest entries with files on
  // disk, and report what was patched up. Surfaced from Settings →
  // Diagnostics so the user can recover from a flaky restart by hand.
  ipcMain.handle('downloads:verify', () => verifyCache())
  // Materialises the offline cache as a synthetic playlist (sorted
  // newest-first, with cover taken from the latest download). Renderer
  // shows it under the "Downloaded" sidebar entry as a normal playlist
  // view, so play/delete UX is identical to any other list.
  ipcMain.handle('downloads:asPlaylist', () => getDownloadsAsPlaylist())

  // App-level info for Settings. logPath lets us surface "Open log file"
  // so the user can ship us the file when investigating bugs.
  ipcMain.handle('app:info', () => ({
    name: app.getName(),
    version: app.getVersion(),
    userData: app.getPath('userData'),
    logPath: getLogPath(),
    offlineDir: getOfflineDir(),
    repoUrl: 'https://github.com/erneywhite/eCoda'
  }))
  // Open one of eCoda's own folders or files in Explorer (Windows) /
  // Finder (macOS). Used by the Settings "Cache" and "Diagnostics" cards.
  // Takes a name, not a path: shell.openPath also launches executables, so
  // the renderer must not be able to point it anywhere it likes.
  ipcMain.handle('app:openLocation', async (_event, which: unknown) => {
    const target =
      which === 'userData'
        ? app.getPath('userData')
        : which === 'offline'
          ? getOfflineDir()
          : which === 'log'
            ? getLogPath()
            : null
    if (!target) return false
    const err = await shell.openPath(target)
    if (err) console.warn('[app:openLocation] failed:', target, err)
    return err === ''
  })
  // Copy text to the OS clipboard. Goes through main's `clipboard` module
  // rather than the renderer's navigator.clipboard so it works regardless of
  // the renderer's secure-context status (file:// in the packaged build).
  // yt-dlp version + manual update check for the Settings "Updates" card.
  // The background checks run on their own (ytdlp-updater.ts); this is the
  // "check now" button, so it ignores the daily schedule.
  ipcMain.handle('ytdlp:info', () => getYtdlpVersionInfo())
  ipcMain.handle('ytdlp:check', async () => {
    const result = await checkYtdlpUpdate()
    return { result, info: getYtdlpVersionInfo() }
  })
  // macOS "natural scrolling": the OS flips the sign of wheel deltaY so
  // content follows the fingers. The renderer needs it to make the volume
  // wheel follow the physical gesture (swipe up / wheel away = louder) the
  // way it does on Windows. Chromium doesn't expose
  // WheelEvent.webkitDirectionInvertedFromDevice (Safari-only, checked on
  // Electron 33), so read the global default. The key is absent until the
  // user toggles the setting, and absent means the macOS default — natural
  // scrolling ON. systemPreferences.getUserDefault can't tell "absent" from
  // "false", hence `defaults read`.
  //
  // The renderer asks on mount and on every window focus. `defaults` runs
  // async (a sync spawn blocked main, and with it IPC and media://, for up
  // to its timeout): the first call waits for it, later calls get the
  // cached value at once and refresh it in the background, so a changed
  // setting shows up on the next focus.
  ipcMain.handle('app:naturalScroll', async () => {
    if (process.platform !== 'darwin') return false
    if (naturalScrollCache === null) return refreshNaturalScroll()
    void refreshNaturalScroll()
    return naturalScrollCache
  })
  // clipboard.writeText returns a Promise since Electron 44: await it so a
  // failed write reports false (and the renderer shows the failure toast)
  // instead of an unhandled rejection behind a "copied" toast.
  ipcMain.handle('app:copyText', async (_event, text: string) => {
    if (typeof text !== 'string' || text === '') return false
    try {
      await clipboard.writeText(text)
      return true
    } catch (err) {
      console.warn('[clipboard] write failed:', err)
      return false
    }
  })
  // Custom-titlebar window controls — the native chrome is hidden, so
  // the renderer's header buttons drive these via IPC. isMaximized is
  // read on mount; maximize-changed is pushed so the icon stays in
  // sync with the OS-side Aero-snap / double-click-titlebar gestures.
  ipcMain.handle('window:minimize', () => mainWindow?.minimize())
  ipcMain.handle('window:toggleMaximize', () => {
    if (!mainWindow) return false
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
    return mainWindow.isMaximized()
  })
  ipcMain.handle('window:close', () => mainWindow?.close())
  ipcMain.handle('window:isMaximized', () => mainWindow?.isMaximized() ?? false)

  // Mini-player. Same BrowserWindow, just resized + always-on-top +
  // its own renderer layout. Two presets: 'compact' (horizontal pill,
  // 420×96) and 'square' (cover-focused, 280×360). preMini bounds
  // are stashed so exit can restore exactly what the user had.
  ipcMain.handle(
    'window:enterMini',
    (_event, layout: 'compact' | 'square') => enterMiniMode(layout)
  )
  ipcMain.handle(
    'window:setMiniLayout',
    (_event, layout: 'compact' | 'square') => setMiniLayout(layout)
  )
  ipcMain.handle('window:exitMini', () => exitMiniMode())
  ipcMain.handle('settings:getDefaultTab', () => getDefaultTab())
  ipcMain.handle('settings:setDefaultTab', (_event, tab: unknown) => setDefaultTab(tab))
  ipcMain.handle('settings:getAutoContinue', () => getAutoContinue())
  ipcMain.handle('settings:setAutoContinue', (_event, on: unknown) => setAutoContinue(on))
  ipcMain.handle('settings:getReportHistory', () => getReportHistory())
  ipcMain.handle('settings:setReportHistory', async (_event, on: unknown) => {
    await setReportHistory(on)
    // Off means nothing more is sent, including plays still waiting. The
    // setting is saved at this point: a failed clear is logged, not
    // reported as a failed save (the renderer would flip the switch back).
    if (!(await getReportHistory())) {
      await clearHistoryQueue('setting off').catch((err) =>
        console.warn('[history] queue clear failed:', codeFromUnknown(err))
      )
    }
  })
  // A counted play (the renderer decides when a track counts). Never
  // rejects for a failed report: main queues or drops it itself.
  ipcMain.handle('history:report', (_event, videoId: unknown, playId: unknown) => reportPlay(videoId, playId))
  // The renderer saw the network come back.
  ipcMain.handle('history:flush', () => flushHistoryQueue('online'))
  ipcMain.handle('settings:getPinned', () => getPinnedPlaylists())
  ipcMain.handle('settings:togglePin', (_event, item: PinnedPlaylist) =>
    togglePinnedPlaylist(item)
  )
  ipcMain.handle('settings:updatePinSnapshot', (_event, item: PinnedPlaylist) =>
    updatePinSnapshot(item)
  )
  ipcMain.handle('settings:getLang', () => getLang())
  ipcMain.handle('settings:setLang', async (_event, lang: Lang) => {
    await setLang(lang)
    // Locale-bound caches must be dropped so the next InnerTube call uses
    // the new hl/gl, not the cached one from the previous language.
    resetInnertube()
    // Rebuild the tray menu — it caches the labels at create time, so
    // the new lang only takes effect after a refresh.
    rebuildTrayMenu(lang)
    // The OBS widget's «Далее»/"Next" follows the app language.
    widgetLangChanged()
  })
  // Audio quality preset for new downloads — see formatSelectorFor() in
  // downloads.ts. Doesn't retroactively re-download anything.
  ipcMain.handle('settings:getAudioQuality', () => getAudioQuality())
  ipcMain.handle('settings:setAudioQuality', (_event, q: AudioQuality) => setAudioQuality(q))
  // Shuffle + repeat persist across launches so the streamer can set
  // them once and not have to flip them every session.
  ipcMain.handle('settings:getShuffleMode', () => getShuffleMode())
  ipcMain.handle('settings:setShuffleMode', (_event, on: boolean) => setShuffleMode(on))
  ipcMain.handle('settings:getRepeatMode', () => getRepeatMode())
  ipcMain.handle('settings:setRepeatMode', (_event, m: RepeatMode) => setRepeatMode(m))
  // Per-playlist override (custom track order + pinned setVideoIds).
  // Lets reshuffle / drag-reorder / pin survive a restart. Saving null
  // deletes the entry — equivalent to "reset to YT's natural order".
  ipcMain.handle('settings:getPlaylistOverride', (_event, id: string) =>
    getPlaylistOverride(id)
  )
  ipcMain.handle(
    'settings:setPlaylistOverride',
    (_event, id: string, override: PlaylistOverride | null) =>
      setPlaylistOverride(id, override)
  )

  // Last-playing track + queue + position. Renderer pushes a full snapshot
  // when the track or the list changes, and the position separately
  // (session:setPosition, cheap: in-memory with a trailing disk write); we
  // restore it on launch as a paused track ready to resume.
  ipcMain.handle('session:get', () => getLastSession())
  ipcMain.handle('session:set', (_event, s: LastSession) => setLastSession(s))
  ipcMain.handle('session:setPosition', (_event, trackId: unknown, time: unknown) => {
    if (typeof trackId !== 'string' || typeof time !== 'number') return
    updateLastSessionPosition(trackId, time)
  })
  ipcMain.handle('session:clear', () => clearLastSession())

  // App update IPC. The full UpdateState is pushed on 'update:state' by
  // the updater module; these return the same snapshot.
  ipcMain.handle('update:getState', () => getUpdateState())
  ipcMain.handle('update:check', () => checkForUpdates('manual'))
  ipcMain.handle('update:install', () => installUpdate())
  ipcMain.handle('update:setAutoUpdate', (_event, on: unknown) => setAutoUpdateMode(on === true))

  // Settings: close-button action (tray vs quit) — Tray section below.
  ipcMain.handle('settings:getCloseAction', () => getCloseAction())
  ipcMain.handle('settings:setCloseAction', async (_event, action: CloseAction) => {
    await setCloseAction(action)
    // Keep the in-memory mirror in sync so the close interceptor uses
    // the new value without a restart.
    closeActionCache = action
  })
  // Media-key mode. Takes effect on the NEXT launch (the Chromium feature
  // flag is boot-time); the renderer shows a "restart to apply" hint. On
  // macOS, enabling 'global' prompts for the Accessibility permission right
  // away so it's already granted when the restart applies the mode.
  ipcMain.handle('settings:getMediaKeyMode', () => getMediaKeyMode())
  ipcMain.handle('settings:setMediaKeyMode', async (_event, mode: MediaKeyMode) => {
    await setMediaKeyMode(mode)
    if (mode === 'global' && process.platform === 'darwin') {
      systemPreferences.isTrustedAccessibilityClient(true)
    }
  })
  // Health of the media-key path THIS launch. Lets the renderer warn when
  // 'global' is configured but didn't take effect (macOS permission fallback,
  // or globalShortcut registration lost to another app) instead of the keys
  // dying silently.
  ipcMain.handle('settings:getMediaKeyStatus', () => ({
    bootMode: mediaKeyModeAtBoot,
    active: globalMediaKeysActive,
    fellBack: globalModeFellBack
  }))
  // Audio output device (deviceId + label snapshot). Enumeration and the
  // actual setSinkId routing happen in the RENDERER (navigator.mediaDevices
  // lives there) — main only persists the choice.
  ipcMain.handle('settings:getAudioOutputDevice', () => getAudioOutputDevice())
  ipcMain.handle('settings:setAudioOutputDevice', (_event, dev: AudioOutputDevice | null) =>
    setAudioOutputDevice(dev)
  )
  // Crossfade duration in seconds — 0 disables. Renderer reads on
  // mount and any time the user moves the Settings slider.
  ipcMain.handle('settings:getCrossfadeDuration', () => getCrossfadeDuration())
  ipcMain.handle('settings:setCrossfadeDuration', (_event, seconds: number) =>
    setCrossfadeDuration(seconds)
  )
  // Master volume slider position (0..1), saved on change, read on mount.
  ipcMain.handle('settings:getVolume', () => getVolume())
  ipcMain.handle('settings:setVolume', (_event, value: number) => setVolume(value))
  // 10-band equalizer state (enabled + preset label + per-band dB gains).
  ipcMain.handle('settings:getEqualizer', () => getEqualizer())
  ipcMain.handle('settings:setEqualizer', (_event, state: EqualizerState) =>
    setEqualizer(state)
  )

  // Seed the in-memory closeAction BEFORE the window is created — the
  // close handler reads from this synchronously and we don't want a
  // first-launch race where the user closes the app before the value
  // landed.
  closeActionCache = await getCloseAction()

  // OBS widget: registers its widget:* IPC synchronously, then starts the
  // local server only if it was left enabled.
  void initWidget(() => mainWindow).catch((err) => console.warn('[widget] init failed:', err))

  await ensureMainWindow()
  // Display scaling changes, resolution changes and unplugged monitors can
  // leave the window larger than its screen; refit after each.
  // Debounced: a scaling switch fires several events in a row, and the OS
  // moves windows off a removed monitor on its own first.
  let refitTimer: NodeJS.Timeout | null = null
  const scheduleRefit = (): void => {
    if (refitTimer) clearTimeout(refitTimer)
    refitTimer = setTimeout(() => {
      refitTimer = null
      refitMainWindow()
    }, 300)
  }
  screen.on('display-metrics-changed', scheduleRefit)
  screen.on('display-removed', scheduleRefit)
  await createTray()
  void startUpdater({
    getWindow: () => mainWindow,
    showWindow: showAndFocusWindow,
    beforeInstall: () => {
      forceQuit = true
    },
    lang: getLang,
    bringToFront: bringWindowToFront
  })
  // 'global' media-key mode: take ownership of the hardware keys (Chromium's
  // own handler was disabled at boot via the feature flag above).
  if (mediaKeyModeAtBoot === 'global') registerGlobalMediaKeys()

  // Dock icon / Launchpad on macOS. Counting windows doesn't work: the
  // hidden proxy windows always count. A window hidden by closeAction
  // 'tray' is not shown by AppKit on its own either.
  app.on('activate', () => showAndFocusWindow())

  // Silent reconnect: the userData carries forward across launches AND
  // across app versions (same appId → same %APPDATA%\ecoda path). But
  // YouTube periodically rotates SAPISID / __Secure-3PSID in the browser,
  // and our youtube-cookies.txt was last dumped on the previous Connect.
  // If the browser's live cookies have rotated since then, the file is
  // stale → persist:music imports stale cookies → page-proxy /browse
  // comes back logged_in=0 → Library is empty. We refresh on every launch
  // so the user never has to manually Disconnect+Connect just because
  // they reopened the app a day later or installed an upgrade.
  //
  // The reconnect is also wired into the auth gate: authenticated InnerTube
  // calls (innertubeFetch / harvestTokens) wait for it before touching the
  // page proxy. Without the gate, a Library default-tab fetch at mount races
  // the cookie import and flashes "No SAPISID cookie in page context" until
  // auth:refreshed heals the view. Raced against a 15s timeout so a hung
  // reconnect (or a first run with no browser) can never wedge the app.
  //
  // The same reconnect runs later on demand, when an authenticated call
  // comes back 401 / logged-out (session-refresh.ts: shared, throttled, one
  // retry). If the browser turns out to be logged out, or the server still
  // rejects the fresh cookies, the renderer gets one `auth:expired`.
  configureSessionRefresh({
    refresher: () => reconnectSession('auth-error'),
    onExpired: (reason) => {
      console.warn(`[session] expired: ${reason}`)
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('auth:expired', { reason })
      }
    },
    // An authenticated call went through after the expiry: same as a
    // successful refresh for the renderer (banner gone, auth caches
    // dropped) and for history (held plays go out).
    onRecovered: () => {
      console.log('[session] authenticated call succeeded: session no longer expired')
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('auth:refreshed', { reason: 'auth-error' })
      }
      onSessionRestored()
    }
  })
  // URLs are bound to the client IP (ip=), and after sleep the network has
  // often changed: drop cached stream URLs so the next play re-resolves.
  powerMonitor.on('resume', () => {
    console.log('[power] resume: dropping cached stream URLs')
    dropResolverEntries()
  })
  const reconnect = silentReconnect()
  setAuthReadyGate(
    Promise.race([
      reconnect.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 15000))
    ]).then(() => undefined)
  )
  // Plays queued in an earlier run go out once the account is resolved
  // (silentReconnect ends after account discovery), then every 10 minutes.
  void reconnect
    .catch(() => undefined)
    .then(() => flushHistoryQueue('startup'))
    .catch((err) => console.warn('[history] startup flush failed:', err))
  startHistoryScheduler()
})

// Queued plays are tagged with, and only sent to, the account they were
// counted under (history.ts).
setHistoryAccountProvider(activeAccountIdentity)
// A flush held by an unknown account (the startup discovery failed offline)
// runs discovery again itself; history.ts throttles it. Never while a
// Connect / profile switch / session refresh rewrites the session: those
// run their own discovery.
setHistoryAccountRecheck(async () => {
  await withProfileLock(async () => undefined)
  if (connectsInFlight > 0 || reconnectInflight) return false
  const epoch = authEpoch
  const changed = await resolveAccountBounded('session-refresh', () => epoch === authEpoch)
  if (changed && epoch === authEpoch) notifyAccountSwitch()
  return true
})

// Rethrows any metadata failure as a CodedError, so the renderer finds an
// ECODA_ERR code in the IPC rejection message.
function rethrowCoded(err: unknown): never {
  throw toCoded(err, codeFromUnknown(err))
}

// audio:resolve options from the renderer: a plain object with boolean
// flags. Anything else is ignored rather than trusted.
function parseResolveOptions(raw: unknown): ResolveOptions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const proto = Object.getPrototypeOf(raw)
  if (proto !== Object.prototype && proto !== null) return {}
  const o = raw as Record<string, unknown>
  return { fresh: o.fresh === true, skipOffline: o.skipOffline === true }
}

// Launch-time refresh. Failures stay silent here (no auth:expired): a
// browser cookie DB locked at launch is not proof of a logout.
async function silentReconnect(): Promise<void> {
  const epoch = authEpoch
  // Before any cookie read: re-validate the saved browser profile (folder
  // still there, cookies database in it) and pick the one yt-dlp reads.
  await resolveProfile('startup').catch((err) => console.warn('[profiles] startup decision failed:', err))
  // Before any page loads: start on the selected account's last index.
  await primeAccountIndex()
  const outcome = await reconnectSession('startup')
  // On success the reconnect already resolved the account. Otherwise the
  // app keeps running on the cookies it has, so the index must still be
  // checked: a wrong one would silently show another account's library.
  // No auth:refreshed follows on this path, and the auth gate has already
  // let the renderer load on the primed index: tell it when that was wrong.
  if (outcome !== 'ok') {
    const changed = await resolveAccountBounded('startup', () => epoch === authEpoch)
    if (changed && epoch === authEpoch) notifyAccountSwitch()
  }
}

// The active account index changed outside a reconnect (account picked in
// Settings, or a slow discovery that finished late): the renderer drops its
// auth-bound caches and reloads, as after any session refresh.
// Plays waiting in the history queue were counted for the person who
// listened; another account (or another person at the same index) must
// not get them. shortcut: the same account moving to another index (the
// browser's accounts reordered) clears them too; tell the two apart by
// channel id if that ever loses plays in practice.
function clearHistoryForAccountChange(): Promise<void> {
  return clearHistoryQueue('account switch').catch((err) =>
    console.warn('[history] queue reset on account switch failed:', err)
  )
}

function notifyAccountSwitch(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('auth:refreshed', { reason: 'account' })
  }
}

// Account discovery normally takes well under a second once the proxy page
// is up; past this the caller moves on and a late index change is announced
// through notifyAccountSwitch instead.
const ACCOUNT_WAIT_MS = 10_000
// Longest Disconnect waits for a profile switch in flight (same bound as
// its wait for a session refresh, see waitForReconnect).
const PROFILE_RESET_WAIT_MS = 3000

// Resolves to true when the active index changed within the bound (the
// caller decides whether its own follow-up already reloads the renderer).
// A change after the bound is announced here through notifyAccountSwitch.
async function resolveAccountBounded(reason: AccountReason, isCurrent: () => boolean): Promise<boolean> {
  let settled = false
  const run = resolveActiveAccount(reason, isCurrent).then(
    async (changed) => {
      if (changed) await clearHistoryForAccountChange()
      if (changed && settled) notifyAccountSwitch()
      return changed
    },
    (err) => {
      console.warn(`[accounts] ${reason}: resolve failed:`, err)
      return false
    }
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  const changed = await Promise.race([
    run,
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ACCOUNT_WAIT_MS)
    })
  ])
  clearTimeout(timer)
  settled = true
  return changed
}

type ProfileResult = { ok: boolean; error?: string }

function profileFail(code: 'invalid' | 'not-connected' | 'auth' | 'unknown', detail: string): ProfileResult {
  return { ok: false, error: new CodedError(code, detail).message }
}

type ProfileSwitch =
  // The user's pick: `commit` saves it and makes it the active profile.
  | { kind: 'select'; targetId: string; commit: () => Promise<void> }
  // profile:refresh found that the profile in use changes (the saved one
  // disappeared or came back, a single new one): `preview` is the decision
  // the disk gives, applied with decideAndApplyProfile.
  | { kind: 'refresh'; preview: ProfileDecision }

// Moves the session to another browser profile: reads that profile's
// cookies (the same dump + filter as Connect), then commits the choice and
// redoes everything bound to the old cookies: youtubei.js, the stream URL
// cache, the yt-dlp daemons, persist:music, the page proxy and harvested
// tokens, and the account (re-discovered among the new profile's accounts).
// Ends with auth:refreshed 'account' so the renderer reloads its views.
//
// The cookies are read BEFORE anything is committed: the active profile is
// what every yt-dlp call reads live (ytdlpBrowserArg), so a profile whose
// cookies could not be read never becomes it. On a refresh that fails the
// read, the new status is still published (the 'missing' warning) while
// yt-dlp keeps reading the profile the session came from.
//
// Runs inside withProfileLock. `entryEpoch` is the auth epoch the caller
// saw when it took the lock, before its first await (listing profiles can
// take seconds): a Connect or Disconnect at any point after that makes the
// switch stop at its next step and report it was superseded.
//
// Bumps authEpoch like Connect does, so a session refresh still reading the
// old profile drops its result. The bump happens only once the new
// profile's cookies have been read AND written to the cookies file (the
// onPromoted hook of checkBrowserLogin): a pick whose read or save fails
// leaves the epoch alone, so the startup reconnect, a session refresh and
// the account resolve they run are not dropped by it.
async function switchProfileCookies(
  browser: string,
  sw: ProfileSwitch,
  entryEpoch: number
): Promise<ProfileResult> {
  let myEpoch = entryEpoch
  const current = (): boolean => myEpoch === authEpoch
  const claimEpoch = (): void => {
    myEpoch = ++authEpoch
  }
  const superseded = (): ProfileResult => profileFail('not-connected', 'superseded by connect/disconnect')
  connectsInFlight++
  try {
    await waitForReconnect()
    if (!current()) return superseded()
    const nextId = sw.kind === 'select' ? sw.targetId : sw.preview.activeId
    const arg = ytdlpBrowserArg(browser, nextId)
    if (!arg) return profileFail('not-connected', 'cookies path unresolved')
    console.log(`[profiles] reading cookies from ${browser} profile ${profileLogLabel(nextId)}`)
    const check = await checkBrowserLogin(arg, current, {
      timeoutMs: PROFILE_SWITCH_LOGIN_TIMEOUT_MS,
      onPromoted: claimEpoch
    })
    if (!current()) return superseded()
    const prevActive = getActiveProfile()
    if (check !== 'ok') {
      console.warn(`[profiles] ${browser} profile ${profileLogLabel(nextId)}: cookie read ${check}`)
      if (sw.kind === 'refresh') {
        await decideAndApplyProfile('refresh')
        restoreActiveProfile(prevActive)
      }
      return check === 'not-logged-in'
        ? profileFail('auth', 'no YouTube login in this profile')
        : profileFail('unknown', 'could not read the cookies of this profile')
    }
    const savedBefore = getProfileState().selectedId
    if (sw.kind === 'select') {
      await sw.commit()
    } else {
      await decideAndApplyProfile('refresh')
      if (!sameProfile(getProfileState().activeId, nextId)) {
        // The folders changed again between the preview and the decision:
        // the cookies just read belong to another profile.
        restoreActiveProfile(prevActive)
        return profileFail('unknown', 'profiles changed during the refresh')
      }
    }
    // A Disconnect during the commit queues its own locked reset, which
    // runs after this returns and clears what was just written.
    if (!current()) return superseded()
    // The saved profile choice is the same (its folder came back, or the
    // fallback while it is missing): the saved account still belongs to it.
    const keepSelection =
      sw.kind === 'refresh' && savedBefore !== null && sameProfile(savedBefore, getProfileState().selectedId)
    // Another browser profile may be another Google login or another
    // person: plays counted on the old one are not sent from the new one.
    await clearHistoryQueue('profile switch').catch((err) =>
      console.warn('[profiles] history queue reset failed:', err)
    )
    markSessionHealthy()
    resetInnertube()
    clearResolverCache()
    restartYtdlpDaemonWhenIdle()
    await clearAccountsForProfileSwitch({ keepSelection })
    if (!current()) return superseded()
    try {
      await importCookiesToMusicSession()
    } catch (err) {
      console.warn('[profiles] importCookiesToMusicSession failed:', err)
    }
    if (!current()) return superseded()
    // After the import, so the next proxy page loads with the new cookies.
    resetHarvest()
    await resolveAccountBounded('profile', current)
    if (!current()) return superseded()
    notifyAccountSwitch()
    return { ok: true }
  } finally {
    connectsInFlight--
  }
}

// profile:select. Only an id from a fresh listing is accepted, never an
// arbitrary path from the renderer.
function selectBrowserProfile(rawId: unknown): Promise<ProfileResult> {
  if (typeof rawId !== 'string' || !rawId || rawId.length > 4096) {
    return Promise.resolve(profileFail('invalid', 'invalid profile id'))
  }
  // Taken when the request arrives, not when the lock frees up: a Connect or
  // Disconnect issued while this pick waited in the queue supersedes it.
  const entryEpoch = authEpoch
  return withProfileLock(async () => {
    const browser = await getBrowser()
    if (!browser) return profileFail('not-connected', 'no browser connected')
    if (connectsInFlight > 0) return profileFail('not-connected', 'connect in progress')
    const { supported, profiles } = await listProfiles(browser)
    if (entryEpoch !== authEpoch) return profileFail('not-connected', 'superseded by connect/disconnect')
    if (!supported) return profileFail('invalid', 'this browser has no profiles')
    const target = profiles.find((p) => sameProfile(p.id, rawId))
    if (!target) return profileFail('invalid', 'profile not found')
    const commit = async (): Promise<void> => {
      await commitProfileChoice(browser, target, profiles)
    }
    const st = getProfileState()
    if (st.browser === browser && st.activeId !== null && sameProfile(st.activeId, target.id)) {
      // Already the one in use: save the pick, no re-import.
      await commit()
      return { ok: true }
    }
    return switchProfileCookies(browser, { kind: 'select', targetId: target.id, commit }, entryEpoch)
  })
}

// profile:refresh: lists the profiles again. When that changes the profile
// in use (the saved one disappeared or came back, a single new one), the
// session moves to it, provided its cookies can be read.
function refreshBrowserProfiles(): Promise<ProfileState> {
  // Taken on arrival, as in selectBrowserProfile.
  const entryEpoch = authEpoch
  return withProfileLock(async () => {
    // A Connect decides the profile itself when it finishes.
    if (connectsInFlight > 0) return getProfileState()
    const browser = await getBrowser()
    const st = getProfileState()
    const preview = browser ? await previewProfile(browser) : null
    // A Connect or Disconnect meanwhile decides (or resets) the profile itself.
    if (entryEpoch !== authEpoch) return getProfileState()
    if (!browser || !preview || (st.browser === browser && sameProfile(st.activeId, preview.activeId))) {
      await decideAndApplyProfile('refresh')
      return getProfileState()
    }
    const r = await switchProfileCookies(browser, { kind: 'refresh', preview }, entryEpoch)
    if (!r.ok) console.warn(`[profiles] refresh: switch failed: ${r.error}`)
    return getProfileState()
  })
}

// Refreshes the cookies file from the currently-installed-and-configured
// browser, then pushes them into persist:music and tears down any cached
// page-proxy state so the next InnerTube call uses the new session. Emits
// `auth:refreshed` with the reason so the renderer can drop any
// logged-in-required caches (Library, Home, current playlist) and re-fetch
// them with the new auth.
//
// Single-flight: an auth error during the startup refresh joins it instead
// of running a second verifyBrowserLogin. Must never call innertubeFetch or
// harvestTokens: those wait on the auth gate and the session refresh, which
// in turn wait on this.
let reconnectInflight: Promise<RefreshOutcome> | null = null
// Bumped by auth:connect and auth:disconnect. A refresh that started under
// an older epoch drops its result instead of importing the old account.
let authEpoch = 0
// Connects running right now. A refresh started meanwhile would read the
// previous browser's cookies and could overwrite the new ones.
let connectsInFlight = 0

// Waits for an in-flight refresh, at most a few seconds.
function waitForReconnect(maxMs = 3000): Promise<void> {
  if (!reconnectInflight) return Promise.resolve()
  return Promise.race([
    reconnectInflight.then(
      () => undefined,
      () => undefined
    ),
    new Promise<void>((resolve) => setTimeout(resolve, maxMs))
  ])
}
function reconnectSession(reason: 'startup' | 'auth-error'): Promise<RefreshOutcome> {
  if (reconnectInflight) return reconnectInflight
  const p = doReconnectSession(reason).finally(() => {
    reconnectInflight = null
  })
  reconnectInflight = p
  return p
}

async function doReconnectSession(reason: 'startup' | 'auth-error'): Promise<RefreshOutcome> {
  const tag = reason === 'startup' ? '[startup-reconnect]' : '[session-refresh]'
  const epoch = authEpoch
  // A Connect / profile switch is rewriting the session: not a failed
  // refresh (never cached, see RefreshOutcome 'busy').
  if (connectsInFlight > 0) return 'busy'
  const browser = await getBrowser()
  if (!browser) return 'no-browser'
  // macOS: no Full Disk Access → the cookie read can't succeed. Say so
  // explicitly and ask the renderer to prompt, instead of logging
  // "cookies may have expired" and leaving the Library silently empty.
  if (checkBrowserAccess(browser) === 'denied') {
    console.warn(`${tag} no access to ${browser} data — Full Disk Access needed`)
    needsAccessBrowser = browser
    const notify = (): void => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('auth:needs-access', browser)
      }
    }
    // The renderer may still be booting; send once it has loaded.
    if (mainWindow && mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', notify)
    } else {
      notify()
    }
    return 'needs-access'
  }
  const arg = ytdlpBrowserArg(browser)
  if (!arg) {
    console.warn(`${tag} cookies path could not be resolved:`, browser)
    return 'error'
  }
  console.log(`${tag} refreshing cookies for`, browser)
  const t0 = Date.now()
  try {
    // An auth-error refresh holds reconnectInflight, which every authenticated
    // call waits on, so it always gets the short bound. Only the macOS startup
    // read keeps the long default (a Keychain prompt for a Chromium browser
    // waits for the user there; startup already sits behind the auth gate).
    const longBound = reason === 'startup' && process.platform === 'darwin'
    const check = await checkBrowserLogin(arg, () => epoch === authEpoch, {
      timeoutMs: longBound ? undefined : PROFILE_SWITCH_LOGIN_TIMEOUT_MS
    })
    if (epoch !== authEpoch) {
      console.warn(`${tag} superseded by connect/disconnect; result dropped`)
      return 'busy'
    }
    if (check === 'read-failed') {
      // Locked cookie DB, decryption error, network, bot check: not proof
      // of a logout, so no "session expired" banner.
      console.warn(
        `${tag} could not read ${browser} cookies in ${Date.now() - t0}ms (locked / decrypt / network)`
      )
      return 'error'
    }
    if (check !== 'ok') {
      console.warn(
        `${tag} verifyBrowserLogin failed in ${Date.now() - t0}ms — cookies may have expired in the browser; user will need to Disconnect+Connect`
      )
      return 'logged-out'
    }
    resetInnertube()
    resetHarvest()
    try {
      await importCookiesToMusicSession()
    } catch (err) {
      console.warn(`${tag} importCookiesToMusicSession failed:`, err)
    }
    if (epoch !== authEpoch) {
      console.warn(`${tag} superseded by connect/disconnect; result dropped`)
      return 'busy'
    }
    markSessionHealthy()
    // Re-resolve the account index on the fresh cookies before telling the
    // renderer to reload, so it reloads on the right account. Discovery
    // uses its own InnerTube path (no auth gate, no refresh-and-retry), so
    // it can't wait on this reconnect.
    const accountChanged = await resolveAccountBounded(
      reason === 'startup' ? 'startup' : 'session-refresh',
      () => epoch === authEpoch
    )
    if (epoch !== authEpoch) {
      console.warn(`${tag} superseded by connect/disconnect; result dropped`)
      return 'busy'
    }
    console.log(`${tag} done in ${Date.now() - t0}ms`)
    if (mainWindow && !mainWindow.isDestroyed()) {
      // 'auth-error' only drops the auth-bound caches in the renderer. When
      // the refresh moved requests to another account index, the views on
      // screen belong to the old account: send 'account' so they reload.
      mainWindow.webContents.send('auth:refreshed', {
        // Any account change reloads like a switch (drops in-flight playlist
        // loads made on the old account), startup included.
        reason: accountChanged ? 'account' : reason
      })
    }
    // Plays held while the session was expired go out now (the startup
    // flush is chained to the startup reconnect instead).
    if (reason === 'auth-error') onSessionRestored()
    // Spin up the yt-dlp daemon pool, at launch only. No warmup — it just
    // queues ahead of user clicks. The first click pays YoutubeDL
    // construction cost (~5-7s) on one daemon; subsequent clicks land on
    // the warm daemon at ~3s.
    if (reason === 'startup') {
      try {
        startYtdlpDaemon()
      } catch (err) {
        console.warn(`${tag} daemon start failed:`, err)
      }
    }
    return 'ok'
  } catch (err) {
    console.warn(`${tag} failed:`, err)
    return 'error'
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// Cmd+Q / Alt+F4-driven app.quit / autoUpdater quit / tray-Quit all
// flow through `before-quit` first. Setting forceQuit lets the close
// handler skip the tray interception so the window actually closes.
app.on('before-quit', () => {
  forceQuit = true
  // Tell the persistent yt-dlp daemon to exit cleanly so it gets a
  // chance to flush its caches; falls through to SIGTERM if it doesn't.
  stopYtdlpDaemon()
  // Close the OBS widget server and its open connections.
  stopWidget()
  // Best effort: a trailing playback-position write may still be pending.
  void flushPendingConfigWrite().catch(() => undefined)
})

// Release the OS-global media-key shortcuts ('global' mode) so other apps
// get them back the moment eCoda exits. No-op when nothing was registered.
app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})

// ---------------------------------------------------------------------------
// SYSTEM TRAY — icon + minimal menu (show / play-pause / prev / next / quit).
// Menu items proxy back to the renderer via `tray:command` so the existing
// playback machinery (which all lives in the renderer) stays the source of
// truth. Tray itself is permanent — even when closeAction='quit', the tray
// is still useful for quick access while the window is minimised.
// ---------------------------------------------------------------------------

// Per-language labels for the tray menu. Tray lives in main, can't reach
// the renderer's i18n.ts; this small mirror is rebuilt on `setLang`.
const TRAY_LABELS = {
  ru: {
    showHide: 'Показать / Скрыть',
    playPause: 'Воспроизвести / Пауза',
    prev: 'Предыдущий трек',
    next: 'Следующий трек',
    quit: 'Выйти',
    updateTo: 'Обновить до {v}',
    installUpdate: 'Установить обновление {v}',
    downloadingUpdate: 'Скачивается обновление {v}'
  },
  en: {
    showHide: 'Show / Hide',
    playPause: 'Play / Pause',
    prev: 'Previous',
    next: 'Next',
    quit: 'Quit',
    updateTo: 'Update to {v}',
    installUpdate: 'Install update {v}',
    downloadingUpdate: 'Downloading update {v}'
  }
} as const

async function createTray(): Promise<void> {
  const isMac = process.platform === 'darwin'
  const trayImage = nativeImage.createFromPath(icon)
  // Tray icon sizing differs per platform:
  //   Windows — system tray expects 16px; resize so the raccoon doesn't
  //             get auto-downscaled with bad filtering.
  //   macOS   — menu bar at standard scaling is 22px; Retina pulls a
  //             2x. setTemplateImage(true) tells AppKit to render the
  //             icon as a monochrome mask that follows the menu-bar
  //             theme (white on dark, black on light) — this matters
  //             because our coloured raccoon would clash with the
  //             user's wallpaper otherwise. The colored icon stays as
  //             the app icon in the Dock + window; the tray gets a
  //             desaturated template variant for the menu bar.
  const resized = trayImage.resize(
    isMac ? { width: 22, height: 22 } : { width: 16, height: 16 }
  )
  if (isMac) resized.setTemplateImage(true)
  tray = new Tray(resized)
  tray.setToolTip('eCoda')
  rebuildTrayMenu(await getLang())
  // Single-click on Windows = show + focus. Double-click is also wired
  // to the same handler so users with old Windows muscle-memory hit the
  // same outcome. On macOS, single click opens the menu by default —
  // we don't override that to stay native-feeling.
  if (!isMac) {
    tray.on('click', showAndFocusWindow)
    tray.on('double-click', showAndFocusWindow)
  }
}

// Language the tray menu was last built in; the update item rebuilds the
// menu without asking config again.
let trayLang: Lang = 'ru'
// Rebuild key of the update item, so progress ticks don't rebuild the menu.
let trayUpdateKey = ''

function trayUpdateKeyOf(s: UpdateState): string {
  return [s.phase, s.version ?? '', s.failed, s.installAfterDownload, s.autoUpdate].join('|')
}

onUpdateStateChange((s) => {
  const key = trayUpdateKeyOf(s)
  if (key === trayUpdateKey) return
  trayUpdateKey = key
  rebuildTrayMenu(trayLang)
})

function rebuildTrayMenu(lang: Lang): void {
  trayLang = lang
  if (!tray) return
  const L = TRAY_LABELS[lang] ?? TRAY_LABELS.ru
  const upd = getUpdateState()
  const item = trayUpdateItem(upd)
  const updateItems: Electron.MenuItemConstructorOptions[] = []
  if (item) {
    const tpl =
      item.kind === 'install'
        ? L.installUpdate
        : item.kind === 'downloading'
          ? L.downloadingUpdate
          : L.updateTo
    updateItems.push(
      {
        label: tpl.replace('{v}', item.version),
        enabled: item.enabled,
        click: () => {
          showAndFocusWindow()
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('update:reveal')
          }
          void installUpdate()
        }
      },
      { type: 'separator' }
    )
  }
  const menu = Menu.buildFromTemplate([
    {
      label: 'eCoda',
      enabled: false
    },
    { type: 'separator' },
    ...updateItems,
    {
      label: L.showHide,
      click: () => {
        if (!mainWindow) {
          showAndFocusWindow()
          return
        }
        if (mainWindow.isVisible() && mainWindow.isFocused()) {
          mainWindow.hide()
        } else {
          showAndFocusWindow()
        }
      }
    },
    { type: 'separator' },
    {
      label: L.playPause,
      click: () => sendTrayCommand('play-pause')
    },
    {
      label: L.prev,
      click: () => sendTrayCommand('prev')
    },
    {
      label: L.next,
      click: () => sendTrayCommand('next')
    },
    { type: 'separator' },
    {
      label: L.quit,
      click: () => {
        forceQuit = true
        app.quit()
      }
    }
  ])
  tray.setContextMenu(menu)
}

// Windows doesn't let a window launched by a background process (the
// installer) take the foreground; a brief always-on-top lifts it anyway.
function bringWindowToFront(): void {
  const lift = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    showAndFocusWindow()
    mainWindow.setAlwaysOnTop(true, TOPMOST_LEVEL)
    mainWindow.focus()
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed() && !miniActive) mainWindow.setAlwaysOnTop(false)
    }, 500)
  }
  if (mainWindow && mainWindow.isVisible()) lift()
  else mainWindow?.once('ready-to-show', () => setTimeout(lift, 100))
}

function showAndFocusWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    // Closed earlier: make a new one (it shows itself on ready-to-show).
    if (app.isReady()) void ensureMainWindow().catch((err) => console.warn('[window] create failed:', err))
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  if (!mainWindow.isVisible()) mainWindow.show()
  mainWindow.focus()
}

function sendTrayCommand(cmd: 'play-pause' | 'next' | 'prev'): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('tray:command', cmd)
}

// ---------------------------------------------------------------------------
// MINI-PLAYER — same BrowserWindow, resized + always-on-top + reskinned by
// the renderer. We stash the pre-mini bounds + minimum-size so exit can
// snap back exactly. Two presets:
//   compact (A): 420×96  — Spotify-style horizontal pill
//   square  (B): 280×360 — cover-focused vertical card
// The renderer switches its template based on a 'window:mini-changed'
// push, so the OS-resize and the layout swap stay in sync.
// ---------------------------------------------------------------------------
const MINI_SIZES = {
  compact: { width: 420, height: 108 },
  // 280×320: 14px seek + 26px top-bar + 180px cover + ~38px meta
  // + ~50px transport row + paddings. Prior 360px window left ~60px
  // of dead space below the transport row.
  square: { width: 280, height: 320 }
} as const

let preMiniBounds: { x: number; y: number; width: number; height: number } | null = null
let miniActive = false
// Mini mode asked for while the window was in native fullscreen: entered
// once the window has left fullscreen (see enterMiniMode).
let pendingMiniLayout: 'compact' | 'square' | null = null

// Level for "always on top". On Windows (checked on Electron 45.6.1) the
// default 'floating' level, like a bare setAlwaysOnTop(true), leaves the
// window NOT topmost (isAlwaysOnTop() false, no WS_EX_TOPMOST): Electron
// treats the macOS-style levels up to 'status' as "behind the taskbar".
// 'screen-saver' sets HWND_TOPMOST. macOS keeps 'floating', the palette
// level the mini-player was tuned for (see CLAUDE.md).
const TOPMOST_LEVEL = process.platform === 'win32' ? 'screen-saver' : 'floating'

function enterMiniMode(layout: 'compact' | 'square'): void {
  if (!mainWindow || miniActive) {
    if (mainWindow && miniActive) setMiniLayout(layout)
    return
  }
  // Native fullscreen (the green button on macOS) ignores setBounds, and its
  // getBounds() is the whole screen. Leave it first and enter mini mode once
  // the window is a normal one again; preMiniBounds then is its real rect.
  if (mainWindow.isFullScreen()) {
    const first = pendingMiniLayout === null
    pendingMiniLayout = layout
    if (!first) return
    const win = mainWindow
    let done = false
    const proceed = (): void => {
      if (done) return
      done = true
      clearTimeout(fallback)
      const next = pendingMiniLayout
      pendingMiniLayout = null
      if (!next || win.isDestroyed() || mainWindow !== win || win.isFullScreen()) return
      enterMiniMode(next)
    }
    // Some setups never report the exit; give up waiting after a while.
    const fallback = setTimeout(proceed, 2000)
    win.once('leave-full-screen', () => setTimeout(proceed, 50))
    win.setFullScreen(false)
    return
  }
  // Unmaximize first so getBounds reports the restored rect (otherwise
  // exit would snap back to the maximised dimensions = same as mini-
  // size, defeating the restore).
  if (mainWindow.isMaximized()) mainWindow.unmaximize()
  preMiniBounds = mainWindow.getBounds()
  // Drop the minimum so the resize below isn't clamped, then place the
  // mini window in the bottom-right corner of the current display.
  mainWindow.setMinimumSize(120, 80)
  const dims = MINI_SIZES[layout]
  const display = screen.getDisplayMatching(preMiniBounds).workArea
  const x = display.x + display.width - dims.width - 24
  const y = display.y + display.height - dims.height - 24
  mainWindow.setBounds({ x, y, width: dims.width, height: dims.height }, false)
  // 'floating' (NSFloatingWindowLevel), NOT 'normal'. On macOS the
  // 'normal' level is the SAME level as regular app windows, so the
  // mini-player would NOT actually stay above other apps — it just
  // looked always-on-top until you clicked another window. 'floating'
  // is the level meant for palettes / mini-players. On Windows the
  // level argument is effectively ignored, so this is safe everywhere.
  mainWindow.setAlwaysOnTop(true, TOPMOST_LEVEL)
  // Keep it visible across Spaces + over fullscreen apps on macOS —
  // otherwise switching to a fullscreen window hides the mini-player.
  // No-op on Windows.
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // Lock the window size — mini-player has two fixed-size presets
  // (compact + square). User-resize would just stretch the layout
  // weirdly, and the resize-edge hit area was eating clicks meant for
  // the top-of-shell seek strip. The toggle button swaps presets.
  mainWindow.setResizable(false)
  miniActive = true
  mainWindow.webContents.send('window:mini-changed', { active: true, layout })
}

function setMiniLayout(layout: 'compact' | 'square'): void {
  if (!mainWindow || !miniActive) return
  const dims = MINI_SIZES[layout]
  // Keep the bottom-right corner anchored when swapping sizes so the
  // mini-player doesn't seem to "jump" across the screen mid-toggle.
  // setBounds works programmatically even when resizable is locked.
  const cur = mainWindow.getBounds()
  const x = cur.x + cur.width - dims.width
  const y = cur.y + cur.height - dims.height
  mainWindow.setBounds({ x, y, width: dims.width, height: dims.height }, false)
  mainWindow.webContents.send('window:mini-changed', { active: true, layout })
}

function exitMiniMode(): void {
  // A mini mode still waiting for fullscreen to end is called off.
  pendingMiniLayout = null
  if (!mainWindow || !miniActive) return
  miniActive = false
  mainWindow.setAlwaysOnTop(false)
  // Undo the cross-Spaces / over-fullscreen visibility we set on enter
  // so the restored full window behaves like a normal window again.
  mainWindow.setVisibleOnAllWorkspaces(false)
  // Restore user-resize before restoring bounds + min size so the
  // window's interactive feel goes back to exactly what it was.
  mainWindow.setResizable(true)
  // Minimum and bounds are computed now, not at enter time: the display
  // setup may have changed while the mini-player was up (scaling switched,
  // monitor unplugged), and the old rect may no longer fit.
  if (preMiniBounds) {
    const wa = screen.getDisplayMatching(preMiniBounds).workArea
    const min = minSizeFor(wa)
    mainWindow.setMinimumSize(min.width, min.height)
    const target = isOnScreen(preMiniBounds)
      ? clampToWorkArea(preMiniBounds, wa)
      : defaultBounds(screen.getPrimaryDisplay().workArea)
    mainWindow.setBounds(target, false)
  } else {
    const min = minWindowSizeFor(mainWindow.getBounds())
    mainWindow.setMinimumSize(min.width, min.height)
  }
  preMiniBounds = null
  mainWindow.webContents.send('window:mini-changed', { active: false, layout: 'compact' })
}
