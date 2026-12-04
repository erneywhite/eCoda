// Pure helpers for the app updater (updater.ts). No imports, so the logic
// can be tested with plain Node: node scripts/test-update-logic.mjs

interface ParsedVersion {
  nums: number[]
  pre: string | null
}

function parseVersion(v: string): ParsedVersion {
  let s = String(v ?? '').trim()
  if (s.startsWith('v') || s.startsWith('V')) s = s.slice(1)
  // Build metadata never affects precedence.
  const plus = s.indexOf('+')
  if (plus >= 0) s = s.slice(0, plus)
  const dash = s.indexOf('-')
  const core = dash >= 0 ? s.slice(0, dash) : s
  const pre = dash >= 0 ? s.slice(dash + 1) : null
  const parts = core.split('.')
  const nums: number[] = []
  for (let i = 0; i < 3; i++) {
    const n = parseInt(parts[i] ?? '0', 10)
    nums.push(Number.isFinite(n) ? n : 0)
  }
  return { nums, pre: pre === '' ? null : pre }
}

function comparePre(a: string, b: string): -1 | 0 | 1 {
  const pa = a.split('.')
  const pb = b.split('.')
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const x = pa[i]
    const y = pb[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      const d = Number(x) - Number(y)
      if (d !== 0) return d < 0 ? -1 : 1
    } else if (xn !== yn) {
      return xn ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

// -1 when a < b, 0 when equal, 1 when a > b. A leading 'v' is ignored; a
// prerelease ranks below its release (1.8.0-beta < 1.8.0).
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] < pb.nums[i] ? -1 : 1
  }
  if (pa.pre === null && pb.pre === null) return 0
  if (pa.pre === null) return 1
  if (pb.pre === null) return -1
  return comparePre(pa.pre, pb.pre)
}

const REASON_MAX = 200

// Reads the annotated tag message. A line `recommended` (any case) marks the
// release as recommended; `recommended: <reason>` adds a reason.
export function parseRecommendation(msg: string | null): {
  recommended: boolean
  reason: string | null
} {
  if (typeof msg !== 'string' || msg === '') return { recommended: false, reason: null }
  const re = /^recommended(?:\s*:\s*(.*))?$/i
  for (const raw of msg.split(/\r?\n/)) {
    const line = raw.trim()
    const m = re.exec(line)
    if (!m) continue
    const reason = (m[1] ?? '').trim()
    return {
      recommended: true,
      reason: reason === '' ? null : reason.slice(0, REASON_MAX)
    }
  }
  return { recommended: false, reason: null }
}

// GitHub refs API answer → URL of the annotated tag object, or null for a
// lightweight tag (object.type 'commit') or anything unexpected.
export function tagObjectUrl(refJson: unknown): string | null {
  if (!refJson || typeof refJson !== 'object') return null
  const obj = (refJson as { object?: unknown }).object
  if (!obj || typeof obj !== 'object') return null
  const { type, url } = obj as { type?: unknown; url?: unknown }
  if (type !== 'tag' || typeof url !== 'string' || url === '') return null
  return url
}

// A version that failed to install once is never installed automatically.
export function mayAutoInstall(version: string, failedVersion: string | null): boolean {
  if (!failedVersion) return true
  return compareVersions(version, failedVersion) !== 0
}

export function willInstallOnQuit(i: {
  platform: string
  phase: string
  autoUpdate: boolean
  failed: boolean
  macStaged: boolean
  suppressed: boolean
}): boolean {
  if (i.suppressed) return false
  if (i.platform === 'darwin') return i.macStaged
  return i.phase === 'downloaded' && i.autoUpdate && !i.failed
}

// What a failed update check does to the state. A 404 means the newest
// release has no latest*.yml yet (assets are uploaded by hand, Mac ones days
// later): nothing newer for now, but a downloaded or staged update must stay.
export function checkFailureOutcome(i: {
  message: string
  manual: boolean
  prevPhase: string
  macStaged: boolean
}): 'up-to-date' | 'error' | 'keep' {
  if (/404|not found/i.test(i.message)) {
    return i.prevPhase === 'downloaded' || i.macStaged ? 'keep' : 'up-to-date'
  }
  if (i.manual && i.prevPhase !== 'downloaded') return 'error'
  return 'keep'
}

export const STARTUP_MIN_AGE_MS = 60000

// Decides what the install marker left by the previous run means. A marker
// for a version newer than the running one, older than minAgeMs, belongs to
// an install that may still be in progress (or a relaunch right after it),
// so it is kept. An older one means the install did not happen.
export function judgeStartup(i: {
  current: string
  marker: { version: string; at: number } | null
  failedVersion: string | null
  now: number
  minAgeMs?: number
}): {
  failedVersion: string | null
  notifyFailed: string | null
  deleteMarker: boolean
  // The version a marker says was being installed, when that is the running
  // version now: the install went through.
  installed: string | null
} {
  const minAge = i.minAgeMs ?? STARTUP_MIN_AGE_MS
  const clearIfOld = (v: string | null): string | null =>
    v !== null && compareVersions(v, i.current) <= 0 ? null : v
  const m = i.marker
  if (m && typeof m.version === 'string' && m.version !== '') {
    if (compareVersions(m.version, i.current) > 0) {
      const age = i.now - (Number.isFinite(m.at) ? m.at : 0)
      if (age >= minAge) {
        return { failedVersion: m.version, notifyFailed: m.version, deleteMarker: true, installed: null }
      }
      return { failedVersion: i.failedVersion, notifyFailed: null, deleteMarker: false, installed: null }
    }
    return {
      failedVersion: clearIfOld(i.failedVersion),
      notifyFailed: null,
      deleteMarker: true,
      installed: compareVersions(m.version, i.current) === 0 ? m.version : null
    }
  }
  return { failedVersion: clearIfOld(i.failedVersion), notifyFailed: null, deleteMarker: false, installed: null }
}

export function addAnnounced(list: string[], v: string, cap = 20): string[] {
  const rest = (Array.isArray(list) ? list : []).filter((x) => x !== v)
  return [v, ...rest].slice(0, cap)
}

export function shouldAnnounce(v: string, list: string[]): boolean {
  return !(Array.isArray(list) && list.includes(v))
}

export function trayUpdateItem(s: {
  phase: string
  version: string | null
  installAfterDownload: boolean
}): { kind: 'update' | 'install' | 'downloading'; version: string; enabled: boolean } | null {
  if (!s.version) return null
  switch (s.phase) {
    case 'available':
    case 'error':
      return { kind: 'update', version: s.version, enabled: true }
    case 'downloaded':
      return { kind: 'install', version: s.version, enabled: true }
    case 'downloading':
      return { kind: 'downloading', version: s.version, enabled: false }
    default:
      return null
  }
}

export const PROGRESS_MIN_INTERVAL_MS = 500

export function progressShouldEmit(
  prevPct: number | null,
  nextPct: number,
  lastAt: number,
  now: number
): boolean {
  if (prevPct === null) return true
  if (Math.floor(prevPct) !== Math.floor(nextPct)) return true
  return now - lastAt >= PROGRESS_MIN_INTERVAL_MS
}

export function updateNotificationText(
  lang: 'ru' | 'en',
  kind: 'recommended' | 'failed',
  version: string,
  reason: string | null,
  autoWillInstall: boolean
): { title: string; body: string } {
  if (lang === 'en') {
    if (kind === 'failed') {
      return {
        title: `Update to ${version} didn't install`,
        body: 'You can install it from About or the tray menu.'
      }
    }
    const tail = autoWillInstall
      ? 'It will install when you quit eCoda.'
      : 'You can update from About or the tray menu.'
    return {
      title: `Recommended update: eCoda ${version}`,
      body: reason ? `${reason}\n${tail}` : tail
    }
  }
  if (kind === 'failed') {
    return {
      title: `Обновление до ${version} не установилось`,
      body: 'Поставить его можно в «О программе» или в меню трея.'
    }
  }
  const tail = autoWillInstall
    ? 'Поставится, когда выйдешь из eCoda.'
    : 'Обновить можно в «О программе» или в меню трея.'
  return {
    title: `Рекомендуется обновить eCoda до ${version}`,
    body: reason ? `${reason}\n${tail}` : tail
  }
}

// True when the running exe sits under a Program Files directory, i.e. the
// app was installed "for all users". A silent update of such an install has
// to run elevated; started without rights, the NSIS installer relaunches
// itself through its UAC plugin and leaves a blank helper window on screen.
export function isPerMachineInstall(
  execPath: string,
  env: Record<string, string | undefined>,
  platform: string = process.platform
): boolean {
  if (platform !== 'win32' || !execPath) return false
  const norm = (p: string): string => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  const exe = norm(execPath)
  for (const key of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
    const dir = env[key]
    if (dir && exe.startsWith(norm(dir) + '\\')) return true
  }
  return false
}
