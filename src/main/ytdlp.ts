import { app } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname, delimiter, join } from 'node:path'
import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { FIREFOX_GROUP_READ_SCRIPT, describeBrowserSpec, scrubHome } from './browser-profiles'
import { getCookiesFilePath } from './auth'
import { NETSCAPE_HEADER, promoteCookieDump, scratchDumpPath } from './cookie-file'
import { YtdlpDaemon, YtdlpDaemonPool } from './ytdlp-daemon'
import { getActiveAuthUser } from './auth-user'
import {
  CodedError,
  classifyLoginFailure,
  classifyYtdlpError,
  isCoded,
  type LoginCheck
} from './errors'
import {
  checkYtdlpUpdateAfterFailure,
  getActiveYtdlpPath,
  initYtdlpUpdater,
  scheduleYtdlpUpdates
} from './ytdlp-updater'
export { checkYtdlpUpdate, getYtdlpVersionInfo } from './ytdlp-updater'

// Cross-platform binary paths. Resolved at runtime so the build
// machine doesn't need both .exe and bare binaries present. See
// downloads.ts for the same pattern + the asar gotcha.
const isWin = process.platform === 'win32'
const isMac = process.platform === 'darwin'
const binDir = app.isPackaged
  ? join(process.resourcesPath, 'app.asar.unpacked', 'resources')
  : join(app.getAppPath(), 'resources')
// On macOS we ship the Python zipapp (a single executable Python script
// archive) instead of the `yt-dlp_macos` PyInstaller binary. The
// PyInstaller bundle extracts ~100 internal .so files at every launch
// and amfid validates each one (~150ms each) → 12-15s cold startup.
// The zipapp imports modules from the system Python install (all
// Apple-signed) → no amfid overhead, ~0.05s startup. Trade-off: macOS
// users need Python 3.10+ installed (Homebrew or python.org). See
// macPython3Path() below for the search order.
// Both platforms now ship the yt-dlp Python zipapp (no `.exe` /
// `_macos` suffix — same file on every OS). The daemon imports
// `yt_dlp` from it via zipimport; per-call fallback runs it through
// bundled standalone Python.
// This is the copy shipped with the installer. The one we actually run
// may be a newer download from <userData>/yt-dlp/ — always go through
// getActiveYtdlpPath() (see ytdlp-updater.ts).
const bundledYtdlpPath = join(binDir, 'yt-dlp')
const denoPath = join(binDir, isWin ? 'deno.exe' : 'deno')

const run = promisify(execFile)

// Finds a usable Python 3.10+ interpreter. We always prefer the
// bundled standalone Python (python-build-standalone) shipped in the
// installer — it's the same release on Mac and Windows for lock-step
// behaviour. Homebrew paths are a dev fallback for the rare case where
// the postinstall fetch was skipped on a development machine.
//
// `/usr/bin/python3` on macOS is excluded because Apple's stub is
// Python 3.9 on every supported macOS version, and yt-dlp requires
// 3.10+. On Windows there's no system-Python fallback — bundled is
// required.
const MAC_PYTHON_CANDIDATES = [
  join(binDir, 'python-mac', 'bin', 'python3'),
  '/opt/homebrew/bin/python3',
  '/opt/homebrew/opt/python@3.13/bin/python3',
  '/opt/homebrew/opt/python@3.14/bin/python3',
  '/usr/local/bin/python3',
  '/usr/local/opt/python@3.13/bin/python3',
  '/usr/local/opt/python@3.14/bin/python3'
]
// Windows layout from python-build-standalone is flat: python.exe sits
// at the top level of the extracted folder (NOT under bin/). pythonw
// is the windowed variant — fine for our use but we prefer console
// python for clearer stderr in dev.
const WIN_PYTHON_CANDIDATES = [join(binDir, 'python-win', 'python.exe')]
let cachedPython3: string | null = null
function bundledPython3Path(): string {
  if (cachedPython3) return cachedPython3
  const candidates = isWin ? WIN_PYTHON_CANDIDATES : MAC_PYTHON_CANDIDATES
  for (const p of candidates) {
    if (existsSync(p)) {
      cachedPython3 = p
      return p
    }
  }
  throw new Error(
    `Bundled Python missing at resources/python-${isWin ? 'win' : 'mac'}/. Re-run \`npm install\` to fetch it.`
  )
}

// Reads Firefox profile-manager databases (Profile Groups/<StoreID>.sqlite,
// table Profiles(path, name)) for the profile picker's labels. Node in
// Electron has no SQLite, the bundled Python does. Firefox keeps the
// database open with its live data in the WAL, so the script copies the
// database with its -wal/-shm files to a temp dir and reads the copy
// (FIREFOX_GROUP_READ_SCRIPT in browser-profiles.ts).
// Result: db path → rows, null for a database that could not be read.
// Bounded (GROUP_READ_TIMEOUT_MS); the caller falls back to profiles.ini
// names on any failure. Names are never logged.
const GROUP_READ_TIMEOUT_MS = 8000
// Keyed by db path; reused while neither the db nor its WAL changed.
const groupCache = new Map<string, { stamp: string; rows: Array<{ path: string; name: string }> | null }>()

function fileStamp(path: string): string {
  try {
    const a = statSync(path)
    let b = ''
    try {
      const w = statSync(`${path}-wal`)
      b = `${w.mtimeMs}:${w.size}`
    } catch {
      // no WAL file
    }
    return `${a.mtimeMs}:${a.size}|${b}`
  } catch {
    return ''
  }
}

function isMissingFile(path: string): boolean {
  try {
    statSync(path)
    return false
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    return code === 'ENOENT' || code === 'ENOTDIR'
  }
}

export async function readFirefoxProfileGroups(
  dbPaths: string[]
): Promise<Record<string, Array<{ path: string; name: string }> | null>> {
  const out: Record<string, Array<{ path: string; name: string }> | null> = {}
  const todo: string[] = []
  const stamps = new Map<string, string>()
  for (const db of dbPaths) {
    const stamp = fileStamp(db)
    stamps.set(db, stamp)
    if (!stamp) {
      // Absent (a stale StoreID after the profile manager was reset) means
      // no group rows; only a database that exists but can't be read counts
      // as unreadable, which brings unlisted folders back as a precaution.
      out[db] = isMissingFile(db) ? [] : null
      continue
    }
    const hit = groupCache.get(db)
    if (hit && hit.stamp === stamp) out[db] = hit.rows
    else todo.push(db)
  }
  if (todo.length === 0) return out
  try {
    const { stdout } = await run(bundledPython3Path(), ['-I', '-c', FIREFOX_GROUP_READ_SCRIPT, ...todo], {
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      timeout: GROUP_READ_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      windowsHide: true
    })
    const parsed = JSON.parse(stdout) as Record<string, unknown>
    for (const db of todo) {
      const raw = parsed?.[db]
      const rows = Array.isArray(raw)
        ? raw
            .filter(
              (r): r is { path: string; name: string } =>
                !!r && typeof r === 'object' && typeof r.path === 'string' && typeof r.name === 'string'
            )
            .map((r) => ({ path: r.path, name: r.name }))
        : null
      out[db] = rows
      // Only good reads are cached: a failed one is retried next time.
      if (rows) groupCache.set(db, { stamp: stamps.get(db) ?? '', rows })
    }
  } catch (err) {
    const e = err as { killed?: boolean; name?: string }
    console.warn(`[profiles] profile group read failed (${e.killed ? 'timeout' : (e.name ?? 'error')})`)
    for (const db of todo) out[db] = null
  }
  return out
}

// Per-call launcher that applies the account patch before running yt-dlp
// (resources/yt-dlp-run.py, index from env ECODA_AUTHUSER).
const runScriptPath = join(binDir, 'yt-dlp-run.py')

// Returns the [command, args, extraEnv] tuple to spawn yt-dlp with the given
// user-supplied args: bundled Python + the launcher + the zipapp. `extraEnv`
// must be merged into the spawn env; it carries the Google account index
// (default: the active one), so a spawn keeps the index it started with even
// if the user switches accounts meanwhile.
export function ytdlpInvocation(
  userArgs: string[],
  authUser: number = getActiveAuthUser()
): [string, string[], Record<string, string>] {
  const python = bundledPython3Path()
  const zipapp = getActiveYtdlpPath()
  if (!existsSync(runScriptPath)) {
    // shortcut: a checkout without the launcher runs on the browser's default
    // account; drop this fallback once every build ships yt-dlp-run.py.
    return [python, [zipapp, ...userArgs], {}]
  }
  return [python, [runScriptPath, zipapp, ...userArgs], { ECODA_AUTHUSER: String(authUser) }]
}

// Whether the daemon could install the account patch: null until a daemon
// has started and said so. false means audio follows the browser's default
// account whatever account is selected.
let audioPatchOk: boolean | null = null
const patchListeners = new Set<(ok: boolean | null) => void>()

export function getAudioPatchStatus(): boolean | null {
  return audioPatchOk
}

export function onAudioPatchStatus(cb: (ok: boolean | null) => void): () => void {
  patchListeners.add(cb)
  return () => patchListeners.delete(cb)
}

function setAudioPatchStatus(ok: boolean): void {
  if (audioPatchOk === ok) return
  audioPatchOk = ok
  if (!ok) console.warn('[ytdlp] account patch not applied: audio uses the browser default account')
  for (const cb of patchListeners) {
    try {
      cb(ok)
    } catch {
      // a listener failure must not affect the daemon
    }
  }
}

// Persistent yt-dlp worker pool. Same code path on macOS and Windows
// now — both ship the zipapp + bundled Python, both benefit from
// amortising Python interpreter init (~1.5-2s) and YoutubeDL
// construction (~2-3s) across the lifetime of the app. Cold-resolve
// benchmark on Windows 0.0.48 (per-call spawn): ~6.8s; with the pool
// after first click: ~3s.
//
// POOL_SIZE = 2: enough to keep one foreground user click and one
// background prefetch running concurrently without queueing. Bumping
// higher mostly burns RAM (~70 MB per daemon) without improving
// perceived latency for the music-app traffic pattern.
const POOL_SIZE = 2
let daemonPool: YtdlpDaemonPool | null = null
function getYtdlpDaemonPool(): YtdlpDaemonPool | null {
  if (daemonPool) return daemonPool
  const daemonScript = join(binDir, 'yt-dlp-daemon.py')
  if (!existsSync(daemonScript)) {
    console.warn('[ytdlp] daemon script missing, falling back to per-call spawn')
    return null
  }
  let python: string
  try {
    python = bundledPython3Path()
  } catch (err) {
    console.warn('[ytdlp] no bundled Python available, daemon disabled:', err)
    return null
  }
  daemonPool = new YtdlpDaemonPool(
    POOL_SIZE,
    // The zipapp getter itself, not its current value: a daemon restarted
    // after a yt-dlp update must spawn on the new file.
    () =>
      new YtdlpDaemon(python, daemonScript, getActiveYtdlpPath, ytdlpEnv, {
        onHello: setAudioPatchStatus,
        // Second layer behind the worker's own scrub: Python tracebacks and
        // import errors carry full paths under the home directory.
        logFilter: (text) => scrubHome(text, homedir())
      })
  )
  daemonPool.start()
  return daemonPool
}

// Called from app startup. Just spins up the pool — no warmup resolve.
// The first user-click pays the YoutubeDL construction cost (~5-7s) on
// one daemon while the other stays cold for background prefetches; the
// second click typically lands on the warmed daemon at ~3s.
//
// (Earlier signature took a `browser` arg for a planned warmup; we
// dropped the warmup because it queued ahead of the user's first click
// and hurt latency — so the param is gone too.)
export function startYtdlpDaemon(): void {
  getYtdlpDaemonPool()
}

// Pools stopped gracefully (before-quit, the idle swap after a yt-dlp
// update). Their daemons may still be finishing a resolve; the hard kill
// before an install must reach them too. Old entries are long gone, so only
// the last few are kept.
let retiredPools: YtdlpDaemonPool[] = []

export function stopYtdlpDaemon(): void {
  if (daemonPool) {
    daemonPool.stop()
    retiredPools = [...retiredPools.slice(-3), daemonPool]
  }
  daemonPool = null
}

// Synchronous hard kill of the daemon pool, for the moment before the app
// installer starts. Covers pools already stopped by before-quit.
export function killYtdlpDaemonNow(): void {
  daemonPool?.killNow()
  daemonPool = null
  for (const p of retiredPools) p.killNow()
  retiredPools = []
}

// A newer yt-dlp was just installed. Daemons have the old zipapp imported,
// so they need a restart — but killing one mid-resolve would fail the
// user's click. Wait until the pool is idle, then drop it; the next
// resolve lazily builds a fresh pool on the new zipapp. Per-call spawns
// (downloads, login check) pick up the new path immediately.
let swapTimer: ReturnType<typeof setInterval> | null = null
function swapDaemonPoolWhenIdle(why = 'on the updated yt-dlp'): void {
  if (swapTimer) return
  const trySwap = (): boolean => {
    if (!daemonPool) return true
    if (daemonPool.pendingCount() > 0) return false
    console.log(`[ytdlp] restarting daemon pool ${why}`)
    stopYtdlpDaemon()
    return true
  }
  if (trySwap()) return
  swapTimer = setInterval(() => {
    if (trySwap() && swapTimer) {
      clearInterval(swapTimer)
      swapTimer = null
    }
  }, 2000)
}

// The browser profile changed. Daemon instances are keyed by the browser
// spec, so new requests read the new profile right away; the restart frees
// the old profile's instances (and their copy of its cookies) once idle.
export function restartYtdlpDaemonWhenIdle(): void {
  swapDaemonPoolWhenIdle('for the new browser profile')
}

// Called once from app startup, before anything resolves.
export function initYtdlp(): void {
  initYtdlpUpdater({
    bundledZipapp: bundledYtdlpPath,
    pythonPath: bundledPython3Path,
    onUpdated: () => swapDaemonPoolWhenIdle()
  })
  scheduleYtdlpUpdates()
}

// yt-dlp solves YouTube's signature/nsig JS challenges with a JS runtime it
// finds on PATH. We ship our own Deno and put it on PATH for the child
// process, so extraction never depends on a system-wide install.
//
// PYTHONIOENCODING is critical on Windows: yt-dlp is a Python program,
// and Python defaults to the active code page (cp1251 in RU locale) for
// stdout. Track names with Cyrillic/CJK/emoji come back mojibake'd when
// Node decodes those bytes as UTF-8. Forcing UTF-8 fixes the player bar
// title and any other %(title)s output we read back.
const ytdlpEnv = {
  ...process.env,
  PATH: `${dirname(denoPath)}${delimiter}${process.env.PATH ?? ''}`,
  PYTHONIOENCODING: 'utf-8',
  PYTHONUTF8: '1'
}

export interface ResolvedAudio {
  title: string
  format: string
  streamUrl: string
}

// Pulls the 11-char videoId out of either a bare id, a music.youtube
// URL, or a youtu.be link. Returns null if it can't find one. Watch URLs
// are always rebuilt on the music.youtube.com host: some tracks (Premium-
// only remixes, region-fenced auto-uploads) are "Video unavailable" via
// plain youtube.com but resolve fine in the YT Music context.
function extractVideoId(input: string): string | null {
  const trimmed = input.trim()
  if (/^[\w-]{11}$/.test(trimmed)) return trimmed
  const queryMatch = /[?&]v=([\w-]{11})/.exec(trimmed)
  if (queryMatch) return queryMatch[1]
  const shortMatch = /youtu\.be\/([\w-]{11})/.exec(trimmed)
  if (shortMatch) return shortMatch[1]
  return null
}

// Resolves a track's title and audio stream URL. `browser` is the browser
// yt-dlp reads the YouTube login cookies from — that authenticated session
// unlocks Premium quality and gets past YouTube's bot check.
//
// extractor-args player_client=web_music,mweb tells yt-dlp to try the YT
// Music client first (sees Music-specific availability), then fall back
// to mobile web. Some tracks are only resolvable via the music client; mweb
// keeps working when YouTube demands a PO token from web_music (see the
// comment in resources/yt-dlp-daemon.py).
//
// A failed resolve is the typical symptom of YouTube breaking yt-dlp, so it
// also nudges the updater to look for a fresh release.
export async function resolveAudio(input: string, browser: string): Promise<ResolvedAudio> {
  try {
    return await resolveAudioInner(input, browser)
  } catch (err) {
    // Only failures that can mean "yt-dlp is outdated". A dead network, a
    // removed video or a hung request say nothing about the extractor.
    const code = isCoded(err) ? err.code : 'resolve'
    if (code === 'resolve' || code === 'auth') checkYtdlpUpdateAfterFailure()
    throw err
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function resolveAudioInner(input: string, browser: string): Promise<ResolvedAudio> {
  // Route through the persistent daemon (saves ~2s of Python+extractor
  // init per call vs a fresh spawn). Per-call spawn stays as a fallback
  // if the daemon couldn't be started or is restarting / broken.
  // Only a video id ever reaches yt-dlp, never the raw renderer string
  // (which could be an arbitrary URL or an option like --config-locations).
  const videoId = extractVideoId(input)
  if (!videoId) throw new CodedError('invalid', 'Invalid video id')
  // One index for the whole resolve, daemon and spawn fallback alike.
  const authUser = getActiveAuthUser()
  const pool = getYtdlpDaemonPool()
  if (pool) {
    try {
      const result = await pool.resolve(videoId, browser, denoPath, authUser)
      return { title: result.title, format: result.ext, streamUrl: result.url }
    } catch (err) {
      const msg = errorMessage(err)
      // ok:false from yt-dlp is a real extraction error. The daemon already
      // retried it on a fresh instance (fresh cookies), so a spawn would
      // only repeat the same failure seconds later.
      if ((err as { transport?: boolean }).transport !== true) {
        throw new CodedError(classifyYtdlpError(msg), msg)
      }
      // A hung daemon almost always means a stalled network: a fresh spawn
      // would wait on it for another 60 s. Report the timeout instead.
      if ((err as { timedOut?: boolean }).timedOut === true) {
        throw new CodedError('timeout', msg)
      }
      console.warn('[ytdlp] daemon transport error, falling back to per-call spawn:', msg)
    }
  }

  const [cmd, args, extraEnv] = ytdlpInvocation([
    '-f',
    'bestaudio',
    '--no-playlist',
    '--no-warnings',
    '--extractor-args',
    'youtube:player_client=web_music,mweb',
    '--cookies-from-browser',
    browser,
    // yt-dlp 2026.x no longer auto-discovers JS runtimes on PATH on
    // macOS; without an explicit --js-runtimes it falls back to a slow
    // path that retries on n-challenge failures. Pointing it directly
    // at our bundled Deno keeps cold resolve under 5s.
    '--js-runtimes',
    `deno:${denoPath}`,
    '--print',
    '%(title)s',
    '--print',
    '%(ext)s',
    '--print',
    '%(url)s',
    '--',
    `https://music.youtube.com/watch?v=${videoId}`
  ], authUser)
  let stdout: string
  try {
    ;({ stdout } = await run(cmd, args, {
      maxBuffer: 10 * 1024 * 1024,
      env: { ...ytdlpEnv, ...extraEnv },
      timeout: 60_000,
      killSignal: 'SIGKILL'
    }))
  } catch (err) {
    const e = err as { stderr?: unknown; message?: string; killed?: boolean; signal?: string | null }
    const detail = scrubHome(String(e.stderr || e.message || err), homedir())
      .trim()
      .split(/\r?\n/)
      .slice(-3)
      .join(' | ')
    if (e.killed || e.signal === 'SIGKILL') {
      throw new CodedError('timeout', `yt-dlp spawn timed out: ${detail}`)
    }
    throw new CodedError(classifyYtdlpError(detail), detail)
  }
  const [title, format, streamUrl] = stdout.trim().split(/\r?\n/)
  if (!streamUrl) {
    throw new CodedError('resolve', 'yt-dlp did not return a stream URL')
  }
  return { title, format, streamUrl }
}

// Checks whether a browser has a usable YouTube login by trying to reach the
// user's private "Liked videos" playlist (LL), which requires authentication.
// Side effect: refreshes the cookies file the library session and
// youtubei.js read (YouTube/Google cookies only, see cookie-file.ts).
//
// `stillCurrent` is asked right before the cookies file is replaced (and
// only then, only on a successful read): a check overtaken by
// Connect/Disconnect must not write the old account's cookies back.
export async function verifyBrowserLogin(
  browser: string,
  stillCurrent: () => boolean = () => true
): Promise<boolean> {
  return (await checkBrowserLogin(browser, stillCurrent)) === 'ok'
}

// Longest a login check / cookie dump may take by default. A normal one is
// a few seconds, but on macOS a Chromium-family browser makes yt-dlp ask
// the Keychain for its Safe Storage key, and that dialog waits for the
// user: Connect and session refreshes must leave time to answer it. Past
// the bound the read is killed and reported as 'read-failed'.
export const LOGIN_CHECK_TIMEOUT_MS = 5 * 60_000
// Bound for a profile switch, which holds the profile lock across the read
// (Connect and every refresh queue behind it).
export const PROFILE_SWITCH_LOGIN_TIMEOUT_MS = 60_000

export interface LoginCheckOptions {
  // Kill the read after this long (default LOGIN_CHECK_TIMEOUT_MS).
  timeoutMs?: number
  // Called synchronously right after the cookies file was replaced, in the
  // same tick as the successful stillCurrent check. A profile switch claims
  // the session here (bumps the auth epoch), so a promote that fails never
  // claims it.
  onPromoted?: () => void
}

// Same check with the reason for a failure: 'read-failed' (cookie DB
// locked, decryption error, network, bot check) says nothing about the
// login, only 'not-logged-in' does.
export async function checkBrowserLogin(
  browser: string,
  stillCurrent: () => boolean = () => true,
  opts: LoginCheckOptions = {}
): Promise<LoginCheck> {
  const timeoutMs = opts.timeoutMs ?? LOGIN_CHECK_TIMEOUT_MS
  const cookieFile = getCookiesFilePath()
  // yt-dlp dumps the browser's WHOLE jar, so it writes to a scratch file
  // that is filtered and deleted below. The scratch file starts empty: with
  // --cookies <file> present yt-dlp merges its contents with
  // --cookies-from-browser, and stale rotated cookies in it would fail auth.
  // The real file is replaced only on success, so a failed read (browser
  // DB locked, decryption error) keeps the last working session.
  const dumpFile = scratchDumpPath(cookieFile)
  try {
    writeFileSync(dumpFile, NETSCAPE_HEADER, { encoding: 'utf-8', mode: 0o600 })
  } catch (err) {
    console.warn('[verifyBrowserLogin] could not create the scratch cookies file:', err)
    return 'read-failed'
  }
  try {
    const [cmd, args, extraEnv] = ytdlpInvocation([
      '--cookies-from-browser',
      browser,
      '--cookies',
      dumpFile,
      '--flat-playlist',
      '--playlist-items',
      '1',
      '--simulate',
      '--no-warnings',
      'https://www.youtube.com/playlist?list=LL'
      // Account 0 on purpose: the check only asks whether the browser is
      // signed in at all, and the LL page is fetched without the account
      // patch, so any other index would mix two accounts in one request.
    ], 0)
    // Bounded: a stalled yt-dlp (half-open network after sleep) would
    // otherwise hang the caller forever. A profile switch passes a shorter
    // bound because it holds the profile lock across this read.
    await run(cmd, args, {
      maxBuffer: 10 * 1024 * 1024,
      env: { ...ytdlpEnv, ...extraEnv },
      timeout: timeoutMs,
      killSignal: 'SIGKILL'
    })
    if (!stillCurrent()) {
      console.warn('[verifyBrowserLogin] superseded by connect/disconnect; cookies not saved')
      return 'read-failed'
    }
    let promoted: { kept: number; dropped: number }
    try {
      promoted = promoteCookieDump(dumpFile, cookieFile)
    } catch (err) {
      // Disk full, a file locked by an antivirus: the read worked but the
      // last working cookies file stays in place.
      console.warn('[verifyBrowserLogin] could not save the cookies file:', (err as Error)?.message ?? err)
      return 'read-failed'
    }
    opts.onPromoted?.()
    console.log(
      `[verifyBrowserLogin] kept ${promoted.kept} YouTube/Google cookies, discarded ${promoted.dropped} others`
    )
    return 'ok'
  } catch (err) {
    // Surface the actual yt-dlp stderr so we can tell whether the failure
    // is "Firefox profile is locked, close the browser", "no YouTube login
    // in this browser", or something else. Otherwise the user just sees a
    // generic "not signed in" UI message and has nothing to act on.
    const e = err as { stderr?: string; stdout?: string; message?: string; killed?: boolean; signal?: string | null }
    if (e.killed || e.signal === 'SIGKILL') {
      // Says nothing about the login: no "logged out" banner for it.
      console.warn(
        `[verifyBrowserLogin] yt-dlp timed out after ${timeoutMs / 1000}s for browser=${describeBrowserSpec(browser)}`
      )
      return 'read-failed'
    }
    const full = (e.stderr ?? e.stdout ?? e.message ?? '').toString()
    const detail = scrubHome(full, homedir())
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .slice(-5)
      .join('\n')
    const result = classifyLoginFailure(`${full}\n${e.message ?? ''}`)
    console.warn(`[verifyBrowserLogin] yt-dlp failed for browser=${describeBrowserSpec(browser)} (${result}):\n${detail}`)
    return result
  } finally {
    rmSync(dumpFile, { force: true })
  }
}
