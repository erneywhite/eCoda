import {
  app,
  autoUpdater as nativeUpdater,
  BrowserWindow,
  Notification,
  powerMonitor
} from 'electron'
import { autoUpdater } from 'electron-updater'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  addAnnouncedRecommended,
  flushPendingConfigWrite,
  getAnnouncedRecommended,
  getAutoUpdate,
  getUpdateFailedVersion,
  setAutoUpdate,
  setUpdateFailedVersion
} from './auth'
import { cancelAllDownloads } from './downloads'
import { killYtdlpDaemonNow } from './ytdlp'
import {
  checkFailureOutcome,
  isPerMachineInstall,
  judgeStartup,
  mayAutoInstall,
  parseRecommendation,
  progressShouldEmit,
  shouldAnnounce,
  tagObjectUrl,
  updateNotificationText,
  willInstallOnQuit
} from './update-logic'

// App updates (eCoda itself, not yt-dlp). With «Обновляться автоматически»
// on, a found update downloads in the background and installs when the user
// quits eCoda; otherwise it waits for a click in «О программе» or the tray.
// The renderer gets the whole UpdateState on every change ('update:state').

export type UpdatePhase =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'

export interface UpdateState {
  currentVersion: string
  phase: UpdatePhase
  disabledReason: 'dev' | 'unsupported' | null
  version: string | null
  hasUpdate: boolean
  percent: number | null
  transferred: number | null
  total: number | null
  recommended: boolean
  recommendedReason: string | null
  failed: boolean
  autoUpdate: boolean
  installOnQuit: boolean
  installAfterDownload: boolean
  checkedAt: number | null
  error: string | null
  errorStage: 'check' | 'download' | 'install' | null
  // Set for the first run after an install went through (this version).
  justInstalled: string | null
}

export interface UpdaterHooks {
  getWindow(): BrowserWindow | null
  showWindow(): void
  beforeInstall(): void
  lang(): Promise<'ru' | 'en'>
  // Raise the main window above other windows (after an explicit install).
  bringToFront?(): void
}

const isMac = process.platform === 'darwin'
const FIRST_CHECK_DELAY_MS = 20_000
const CHECK_INTERVAL_MS = 3_600_000
const RESUME_CHECK_DELAY_MS = 10_000
const RESUME_STALE_MS = 3_600_000
const REPO_REFS_URL = 'https://api.github.com/repos/erneywhite/eCoda/git/refs/tags/v'

let state: UpdateState = {
  currentVersion: app.getVersion(),
  phase: 'idle',
  disabledReason: null,
  version: null,
  hasUpdate: false,
  percent: null,
  transferred: null,
  total: null,
  recommended: false,
  recommendedReason: null,
  failed: false,
  autoUpdate: true,
  installOnQuit: false,
  installAfterDownload: false,
  checkedAt: null,
  error: null,
  errorStage: null,
  justInstalled: null
}

// Squirrel.Mac has the update staged: it installs on quit whatever we do.
let macStaged = false
// The version Squirrel staged. state.version can already point at a newer
// release that is still downloading, while ShipIt installs this one on quit.
let macStagedVersion: string | null = null
// Version MacUpdater handed to Squirrel; becomes macStagedVersion once
// Squirrel reports it staged (a later check may move state.version meanwhile).
let macPendingVersion: string | null = null
// Set by app:relaunch and session-end: this quit must not install.
let suppressed = false
let busy: 'check' | 'download' | null = null
// Recommendation per version; only successful lookups are cached.
const recCache = new Map<string, { recommended: boolean; reason: string | null }>()
// One lookup per version at a time; versions already announced this session.
const recInflight = new Map<string, Promise<void>>()
const announcing = new Set<string>()
let failedVersion: string | null = null
// Keeps shown notifications alive: an unreferenced one can be collected and
// its click handler lost. On Windows 'close' also fires when the toast times
// out into Action Center, where it can still be clicked, so it stays here.
const liveNotifications = new Set<Notification>()
const listeners = new Set<(s: UpdateState) => void>()
let hooks: UpdaterHooks | null = null
let started = false
// Progress throttling.
let lastProgressPct: number | null = null
let lastProgressAt = 0

autoUpdater.autoDownload = false
autoUpdater.allowDowngrade = false
autoUpdater.autoRunAppAfterInstall = true
autoUpdater.autoInstallOnAppQuit = false
autoUpdater.logger = {
  info: (...args: unknown[]) => console.log('[updater]', ...args),
  warn: (...args: unknown[]) => console.warn('[updater]', ...args),
  error: (...args: unknown[]) => console.error('[updater]', ...args),
  debug: () => undefined
}

function markerPath(): string {
  return join(app.getPath('userData'), 'update-installing.json')
}

function removeMarker(): void {
  try {
    unlinkSync(markerPath())
  } catch {
    // no marker
  }
}

function writeMarker(version: string, auto: boolean): void {
  writeFileSync(markerPath(), JSON.stringify({ version, at: Date.now(), auto }), 'utf8')
}

function readMarker(): { version: string; at: number; auto: boolean } | null {
  try {
    const raw = JSON.parse(readFileSync(markerPath(), 'utf8')) as unknown
    if (!raw || typeof raw !== 'object') return null
    const { version, at, auto } = raw as { version?: unknown; at?: unknown; auto?: unknown }
    if (typeof version !== 'string' || typeof at !== 'number') return null
    return { version, at, auto: auto === true }
  } catch {
    return null
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function snapshot(): UpdateState {
  return { ...state }
}

function emit(): void {
  state.hasUpdate = state.version !== null
  state.failed = state.version !== null && !mayAutoInstall(state.version, failedVersion)
  state.installOnQuit = willInstallOnQuit({
    platform: process.platform,
    phase: state.phase,
    autoUpdate: state.autoUpdate,
    failed: state.failed,
    macStaged,
    suppressed: false
  })
  const s = snapshot()
  const win = hooks?.getWindow() ?? null
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send('update:state', s)
  }
  for (const cb of listeners) {
    try {
      cb(s)
    } catch (err) {
      console.warn('[updater] listener failed:', err)
    }
  }
}

function setFailedVersion(v: string | null): void {
  if (failedVersion === v) return
  failedVersion = v
  void setUpdateFailedVersion(v).catch((err) =>
    console.warn('[updater] failedVersion save failed:', err)
  )
}

function clearProgress(): void {
  state.percent = null
  state.transferred = null
  state.total = null
  lastProgressPct = null
}

autoUpdater.on('download-progress', (p) => {
  if (state.phase !== 'downloading') return
  const pct = Math.max(0, Math.min(100, Number(p.percent) || 0))
  state.percent = pct
  state.transferred = p.transferred
  state.total = p.total
  const now = Date.now()
  if (progressShouldEmit(lastProgressPct, pct, lastProgressAt, now)) {
    lastProgressPct = pct
    lastProgressAt = now
    emit()
  }
})

// On macOS downloadUpdate() may not resolve until Squirrel finishes staging;
// this event marks the file as ready on every platform.
autoUpdater.on('update-downloaded', (info) => {
  if (isMac && info && typeof info.version === 'string') macPendingVersion = info.version
  if (state.phase === 'downloading') finishDownload()
})

autoUpdater.on('error', (err) => {
  console.warn('[updater] error event:', errMessage(err))
  // quitAndInstall reports a failed installer start only through this
  // event; without it the state would stay on 'installing'.
  if (state.phase === 'installing' && !isMac) {
    removeMarker()
    state.phase = 'error'
    state.errorStage = 'install'
    state.error = errMessage(err)
    emit()
  }
})

if (isMac) {
  nativeUpdater.on('update-downloaded', () => {
    macStaged = true
    // Prefer the version MacUpdater dispatched: state.version can already
    // point at a newer release found by a check while Squirrel was staging.
    macStagedVersion = macPendingVersion ?? state.version
    console.log('[updater] macStaged: Squirrel has the update staged')
    emit()
  })
  nativeUpdater.on('error', (err) => {
    const inFlight =
      busy === 'download' ||
      state.phase === 'installing' ||
      (state.phase === 'downloaded' && !macStaged)
    console.warn('[updater] native error:', errMessage(err))
    if (!inFlight) return
    macStaged = false
    macStagedVersion = null
    if (state.version) setFailedVersion(state.version)
    if (state.phase === 'installing') removeMarker()
    state.phase = 'error'
    state.errorStage = 'install'
    state.error = errMessage(err)
    clearProgress()
    emit()
  })
}

// Emitted only once an explicit install really quits: by BaseUpdater right
// before app.quit() after the installer started (Windows), and by Squirrel's
// quitAndInstall once the update is staged (macOS). Cleanup that must not
// happen for an aborted install lives here, not in installNow.
try {
  nativeUpdater.on('before-quit-for-update', () => {
    hooks?.beforeInstall()
    try {
      killYtdlpDaemonNow()
      cancelAllDownloads()
    } catch (err) {
      console.warn('[updater] pre-install cleanup failed:', err)
    }
  })
} catch (err) {
  console.warn('[updater] before-quit-for-update hook unavailable:', err)
}

export function getUpdateState(): UpdateState {
  return snapshot()
}

export function onUpdateStateChange(cb: (s: UpdateState) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function suppressInstallOnQuit(): void {
  suppressed = true
  if (!isMac) autoUpdater.autoInstallOnAppQuit = false
}

export async function startUpdater(h: UpdaterHooks): Promise<void> {
  if (started) return
  started = true
  hooks = h
  // Registered before any await and before electron-updater's own
  // once('quit') (added when a download finishes), so the install-on-quit
  // flags are final by the time that handler reads them.
  app.on('quit', (_e, code) => onQuit(code))
  detectPerMachineFromRegistry()
  try {
    state.autoUpdate = await getAutoUpdate()
  } catch {
    state.autoUpdate = true
  }
  if (!app.isPackaged) {
    state.phase = 'disabled'
    state.disabledReason = 'dev'
    emit()
    return
  }

  try {
    failedVersion = await getUpdateFailedVersion()
  } catch {
    failedVersion = null
  }
  const marker = readMarker()
  const verdict = judgeStartup({
    current: app.getVersion(),
    marker,
    failedVersion,
    now: Date.now()
  })
  if (verdict.failedVersion !== failedVersion) setFailedVersion(verdict.failedVersion)
  if (verdict.deleteMarker) removeMarker()
  if (verdict.installed) {
    console.log('[updater] update to', verdict.installed, 'installed')
    state.justInstalled = verdict.installed
    // «Установить сейчас» relaunches the app from the installer, a background
    // process: Windows then opens the window behind others. Bring it up.
    if (marker && !marker.auto) h.bringToFront?.()
  }
  if (verdict.notifyFailed) {
    console.warn('[updater] previous install of', verdict.notifyFailed, 'did not happen')
    void showNotification('failed', verdict.notifyFailed, null)
  }
  emit()

  setTimeout(() => void checkForUpdates('background'), FIRST_CHECK_DELAY_MS)
  setInterval(() => void checkForUpdates('background'), CHECK_INTERVAL_MS)
  powerMonitor.on('resume', () => {
    if (state.checkedAt === null || Date.now() - state.checkedAt > RESUME_STALE_MS) {
      setTimeout(() => void checkForUpdates('background'), RESUME_CHECK_DELAY_MS)
    }
  })
}

export async function checkForUpdates(mode: 'manual' | 'background'): Promise<UpdateState> {
  if (
    state.phase === 'disabled' ||
    busy !== null ||
    state.phase === 'downloading' ||
    state.phase === 'installing'
  ) {
    return snapshot()
  }
  const prev = snapshot()
  busy = 'check'
  if (mode === 'manual' || ['idle', 'up-to-date', 'error'].includes(prev.phase)) {
    state.phase = 'checking'
    state.error = null
    state.errorStage = null
    emit()
  }
  try {
    const res = await autoUpdater.checkForUpdates()
    if (!res) {
      state.phase = 'disabled'
      state.disabledReason = 'unsupported'
      state.version = null
      state.recommended = false
      state.recommendedReason = null
      emit()
      return snapshot()
    }
    state.checkedAt = Date.now()
    if (!res.isUpdateAvailable) {
      setUpToDate()
      if (isMac && macStaged) {
        console.log('[updater] no newer release, but a staged update will still install on quit')
      }
      emit()
      return snapshot()
    }
    const v = res.updateInfo.version
    if (v === state.version && prev.phase === 'downloaded') {
      state.phase = 'downloaded'
      emit()
      // A lookup that failed earlier is retried; a cached one costs nothing.
      if (!recCache.has(v)) void resolveRecommendation(v)
      return snapshot()
    }
    if (v !== state.version) {
      state.recommended = false
      state.recommendedReason = null
      state.installAfterDownload = false
    }
    state.phase = 'available'
    state.version = v
    state.error = null
    state.errorStage = null
    clearProgress()
    const failed = !mayAutoInstall(v, failedVersion)
    emit()
    void resolveRecommendation(v)
    if (state.autoUpdate && !failed) {
      busy = null
      void download(false)
    }
    return snapshot()
  } catch (err) {
    const msg = errMessage(err)
    const outcome = checkFailureOutcome({
      message: msg,
      manual: mode === 'manual',
      prevPhase: prev.phase,
      macStaged: isMac && macStaged
    })
    if (/404|not found/i.test(msg)) state.checkedAt = Date.now()
    if (outcome === 'up-to-date') {
      setUpToDate()
    } else if (outcome === 'error') {
      state.phase = 'error'
      state.errorStage = 'check'
      state.error = msg
      state.version = prev.version
    } else {
      // A downloaded update stays installable; a background failure is
      // only logged.
      console.warn(`[updater] ${mode} check failed:`, msg)
      state.phase = prev.phase
      state.error = prev.error
      state.errorStage = prev.errorStage
    }
    emit()
    return snapshot()
  } finally {
    if (busy === 'check') busy = null
  }
}

function setUpToDate(): void {
  state.phase = 'up-to-date'
  state.version = null
  state.recommended = false
  state.recommendedReason = null
  state.installAfterDownload = false
  state.error = null
  state.errorStage = null
  clearProgress()
}

// Bumped on every download start so a late result of an earlier download
// can't touch the state of a newer one.
let downloadToken = 0

async function download(installAfter: boolean): Promise<void> {
  if (busy !== null && busy !== 'check') return
  const token = ++downloadToken
  busy = 'download'
  state.phase = 'downloading'
  state.error = null
  state.errorStage = null
  state.installAfterDownload = installAfter
  clearProgress()
  state.percent = 0
  autoUpdater.autoInstallOnAppQuit = isMac
    ? !installAfter && state.autoUpdate && !state.failed
    : true
  emit()
  try {
    await autoUpdater.downloadUpdate()
    if (token !== downloadToken) return
    if (state.phase === 'downloading') finishDownload()
  } catch (err) {
    if (token !== downloadToken) return
    if (state.phase !== 'downloading' && state.phase !== 'downloaded') return
    console.warn('[updater] download failed:', errMessage(err))
    state.phase = 'error'
    state.errorStage = 'download'
    state.error = errMessage(err)
    clearProgress()
    emit()
  } finally {
    if (token === downloadToken && busy === 'download') busy = null
  }
}

function finishDownload(): void {
  busy = null
  state.phase = 'downloaded'
  clearProgress()
  emit()
  if (state.installAfterDownload) void installNow()
}

async function installNow(): Promise<{ ok: boolean }> {
  const v = state.version
  if (state.phase !== 'downloaded' || !v) return { ok: false }
  // Phase changes before the first await: a second call (double click, tray
  // plus button) is rejected by the check above. Two quitAndInstall calls
  // would reset electron-updater's re-entry guard and start a second
  // installer from its quit handler.
  state.phase = 'installing'
  emit()
  // The explicit install below owns the installer; the quit-time install
  // must never run on top of it.
  if (!isMac) autoUpdater.autoInstallOnAppQuit = false
  // forceQuit, daemon kill and download cancel run on before-quit-for-update,
  // so an install that fails to start leaves the app as it was.
  await flushPendingConfigWrite().catch(() => undefined)
  try {
    writeMarker(v, false)
  } catch (err) {
    console.warn('[updater] marker write failed:', err)
  }
  requireAdminForPerMachine()
  try {
    autoUpdater.quitAndInstall(true, true)
  } catch (err) {
    removeMarker()
    state.phase = 'error'
    state.errorStage = 'install'
    state.error = errMessage(err)
    emit()
  }
  return { ok: true }
}

export async function installUpdate(): Promise<{ ok: boolean }> {
  if (state.phase === 'downloaded') return installNow()
  if (state.phase === 'available' || (state.phase === 'error' && state.version)) {
    if (busy === 'check') return { ok: false }
    void download(true)
    return { ok: true }
  }
  if (state.phase === 'downloading') {
    // On macOS nothing is staged when the download started without the
    // install-on-quit flag; quitAndInstall then has Squirrel fetch it itself.
    state.installAfterDownload = true
    emit()
    return { ok: true }
  }
  return { ok: false }
}

export async function setAutoUpdateMode(on: boolean): Promise<UpdateState> {
  try {
    await setAutoUpdate(on)
  } catch (err) {
    console.warn('[updater] autoUpdate save failed:', err)
  }
  state.autoUpdate = on
  if (isMac && state.phase === 'downloading' && !state.installAfterDownload) {
    // MacUpdater reads the flag only when its download finishes, so a late
    // change still decides whether Squirrel stages the update.
    autoUpdater.autoInstallOnAppQuit = on && !state.failed
  }
  emit()
  if (state.phase === 'disabled') return snapshot()
  if (on && state.phase === 'available' && !state.failed && busy === null) {
    void download(false)
  } else if (isMac && on && state.phase === 'downloaded' && !macStaged && !state.failed && busy === null) {
    // The cached file is reused; this time Squirrel stages it.
    void download(false)
  }
  return snapshot()
}

// A per-machine install updates through elevate.exe, so the installer starts
// with admin rights instead of relaunching itself via its UAC plugin (whose
// helper window showed up as a blank black rectangle during the update).
// The flag normally comes from latest.yml, which is shared with per-user
// installs, so it is set here, for this install only.
// shortcut: writes electron-updater's internal downloadedFileInfo. Verified
// against 6.8.12 (protected downloadedUpdateHelper, its downloadedFileInfo
// getter, BaseUpdater.install reading isAdminRightsRequired); re-check on 7.x.
// The NSIS installer itself decides "per machine" from HKLM\SOFTWARE\<app
// GUID>\InstallLocation; an all-users install in a custom folder (not under
// Program Files) is caught here. Read once, asynchronously, at start.
const APP_GUID = 'a86629d4-7681-5e34-8c12-616df683f704'
let perMachineByRegistry = false
function detectPerMachineFromRegistry(): void {
  if (process.platform !== 'win32' || !app.isPackaged) return
  execFile(
    'reg',
    ['query', `HKLM\\SOFTWARE\\${APP_GUID}`, '/v', 'InstallLocation', '/reg:64'],
    { windowsHide: true, timeout: 5000 },
    (err, stdout) => {
      if (err) return
      const m = /InstallLocation\s+REG_\w+\s+(.+)/i.exec(String(stdout))
      const loc = m ? m[1].trim().replace(/[\\/]+$/, '').toLowerCase() : ''
      const here = dirname(process.execPath).replace(/[\\/]+$/, '').toLowerCase()
      perMachineByRegistry = loc !== '' && loc === here
    }
  )
}

function requireAdminForPerMachine(): void {
  if (!perMachineByRegistry && !isPerMachineInstall(process.execPath, process.env)) return
  // Without elevate.exe the flag would make electron-updater fail to start
  // any installer; the self-elevating path (with its blank window) still works.
  if (!existsSync(join(process.resourcesPath, 'elevate.exe'))) {
    console.warn('[updater] per-machine install but elevate.exe is missing; installer elevates itself')
    return
  }
  const helper = (autoUpdater as unknown as { downloadedUpdateHelper?: { downloadedFileInfo?: unknown } })
    .downloadedUpdateHelper
  const info = helper?.downloadedFileInfo as { isAdminRightsRequired?: boolean } | null | undefined
  if (info && typeof info === 'object') {
    info.isAdminRightsRequired = true
    console.log('[updater] per-machine install: running the installer elevated')
  } else {
    console.warn('[updater] per-machine install: downloaded file info not found, installer elevates itself')
  }
}

function onQuit(code: number): void {
  if (state.phase === 'installing') {
    // The explicit quitAndInstall already started the installer.
    if (!isMac) autoUpdater.autoInstallOnAppQuit = false
    return
  }
  const will =
    code === 0 &&
    willInstallOnQuit({
      platform: process.platform,
      phase: state.phase,
      autoUpdate: state.autoUpdate,
      failed: state.failed,
      macStaged,
      suppressed
    })
  if (!isMac) autoUpdater.autoInstallOnAppQuit = will
  if (!will) return
  requireAdminForPerMachine()
  try {
    killYtdlpDaemonNow()
    cancelAllDownloads()
  } catch (err) {
    console.warn('[updater] pre-install cleanup failed:', err)
  }
  // macOS installs what Squirrel staged, not necessarily state.version.
  const markerVersion = isMac ? macStagedVersion : state.version
  if (!markerVersion) return
  try {
    writeMarker(markerVersion, true)
  } catch (err) {
    console.warn('[updater] marker write failed:', err)
  }
}

function resolveRecommendation(v: string): Promise<void> {
  const running = recInflight.get(v)
  if (running) return running
  const p = lookupRecommendation(v).finally(() => recInflight.delete(v))
  recInflight.set(v, p)
  return p
}

async function lookupRecommendation(v: string): Promise<void> {
  let rec = recCache.get(v)
  if (!rec) {
    try {
      const refRes = await fetch(REPO_REFS_URL + encodeURIComponent(v), {
        signal: AbortSignal.timeout(5000),
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'eCoda' }
      })
      if (!refRes.ok) throw new Error(`refs HTTP ${refRes.status}`)
      const url = tagObjectUrl(await refRes.json())
      if (!url) throw new Error('lightweight or missing tag')
      const tagRes = await fetch(url, {
        signal: AbortSignal.timeout(5000),
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'eCoda' }
      })
      if (!tagRes.ok) throw new Error(`tag HTTP ${tagRes.status}`)
      const tagJson = (await tagRes.json()) as { message?: unknown }
      rec = parseRecommendation(typeof tagJson.message === 'string' ? tagJson.message : null)
      recCache.set(v, rec)
    } catch (err) {
      console.log('[updater] recommendation lookup for', v, 'skipped:', errMessage(err))
      return
    }
  }
  if (state.version === v) {
    state.recommended = rec.recommended
    state.recommendedReason = rec.reason
    emit()
  }
  if (!rec.recommended) return
  // Marked before any await, so overlapping calls announce once.
  if (announcing.has(v)) return
  announcing.add(v)
  let announced: string[] = []
  try {
    announced = await getAnnouncedRecommended()
  } catch {
    announced = []
  }
  if (!shouldAnnounce(v, announced)) return
  await showNotification('recommended', v, rec.reason)
  await addAnnouncedRecommended(v).catch((err) =>
    console.warn('[updater] announced save failed:', err)
  )
}

async function showNotification(
  kind: 'recommended' | 'failed',
  version: string,
  reason: string | null
): Promise<void> {
  try {
    if (!Notification.isSupported()) return
    const lang = hooks ? await hooks.lang() : 'ru'
    const text = updateNotificationText(
      lang === 'en' ? 'en' : 'ru',
      kind,
      version,
      reason,
      state.autoUpdate && !state.failed
    )
    const n = new Notification({ title: text.title, body: text.body })
    n.on('click', () => {
      liveNotifications.delete(n)
      hooks?.showWindow()
      const win = hooks?.getWindow() ?? null
      if (win && !win.isDestroyed()) win.webContents.send('update:reveal')
    })
    n.on('close', () => {
      if (process.platform !== 'win32') liveNotifications.delete(n)
    })
    n.on('failed', () => liveNotifications.delete(n))
    liveNotifications.add(n)
    n.show()
  } catch (err) {
    console.warn('[updater] notification failed:', err)
  }
}
