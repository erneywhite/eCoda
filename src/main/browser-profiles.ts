// Browser profiles: which profile of the connected browser eCoda reads the
// cookies from.
//
// Without a profile yt-dlp takes the Firefox profile whose cookies.sqlite
// changed last (and, for Chromium browsers, the newest Cookies file in any
// profile). With several profiles open at once that flips between them, and
// with them between Google accounts. So the profile is chosen once and passed
// to yt-dlp explicitly (see ytdlpBrowserArg in auth.ts).
//
// Profile ids:
//  - Firefox family: absolute profile directory path
//  - Chromium family: profile directory name inside the user data dir
//    ('Default', 'Profile 1', …)
//
// Pure module: node builtins only, no relative imports, so Node can load it
// directly in tests (scripts/test-browser-profiles.mjs). File access goes
// through a small ProfileFs layer the tests can point at temp dirs.
//
// Logging rule: never a full path (it contains the OS user name), never an
// email and never a profile name. profileLogLabel gives the folder /
// directory name only.

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export interface BrowserProfile {
  id: string
  name: string
  email: string | null
  lastUsed: number | null
  isDefault: boolean
}

export type ProfileStatus =
  | 'loading'
  | 'single'
  | 'chosen'
  | 'needs-choice'
  | 'missing'
  | 'unsupported'
  | 'not-connected'

export interface ProfileState {
  status: ProfileStatus
  browser: string | null
  profiles: BrowserProfile[]
  selectedId: string | null
  selectedName: string | null
  activeId: string | null
}

export type ProfileFamily = 'firefox' | 'chromium'

// Where a browser keeps its profiles. Firefox family: one entry per install
// location (profiles.ini sits in iniDir, profile folders in profilesDir).
export type ProfileSource =
  | { family: 'firefox'; roots: Array<{ iniDir: string; profilesDir: string }> }
  | { family: 'chromium'; root: string }

export interface ProfileFs {
  readText(path: string): string | null
  listDirs(path: string): string[]
  // ms epoch, null when the file does not exist / is unreadable
  mtime(path: string): number | null
}

export const nodeProfileFs: ProfileFs = {
  readText(path) {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  },
  listDirs(path) {
    try {
      return readdirSync(path, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    } catch {
      return []
    }
  },
  mtime(path) {
    try {
      const st = statSync(path)
      return st.isFile() ? st.mtimeMs : null
    } catch {
      return null
    }
  }
}

// ---------------------------------------------------------------------------
// profiles.ini

export interface IniSection {
  name: string
  values: Record<string, string>
}

// Minimal INI reader for Firefox's profiles.ini: [Section] headers and
// key=value lines; comments (; #) and anything else are skipped. Keys are
// case-sensitive as Firefox writes them (Name, Path, IsRelative, Default).
export function parseIni(text: string): IniSection[] {
  const out: IniSection[] = []
  let cur: IniSection | null = null
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith(';') || line.startsWith('#')) continue
    const sec = /^\[(.+)\]$/.exec(line)
    if (sec) {
      cur = { name: sec[1].trim(), values: {} }
      out.push(cur)
      continue
    }
    const eq = line.indexOf('=')
    if (eq <= 0 || !cur) continue
    cur.values[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  return out
}

// 'Ge1Q4wMz.Profile 1' → 'Profile 1'; a folder without a dot keeps its name.
export function firefoxFolderLabel(dirName: string): string {
  const dot = dirName.indexOf('.')
  const tail = dot >= 0 ? dirName.slice(dot + 1).trim() : ''
  return tail || dirName
}

function iniPath(iniDir: string, p: string, isRelative: boolean): string {
  // profiles.ini uses forward slashes on every OS.
  const norm = p.replace(/[\\/]+/g, '/')
  return isRelative || !isAbsolute(norm) ? resolve(iniDir, norm) : resolve(norm)
}

function newest(fs: ProfileFs, paths: string[]): number | null {
  let best: number | null = null
  for (const p of paths) {
    const m = fs.mtime(p)
    if (m !== null && (best === null || m > best)) best = m
  }
  return best
}

export function idKey(id: string, caseInsensitive: boolean): string {
  return caseInsensitive ? id.toLowerCase() : id
}

export function sameProfileId(a: string, b: string, caseInsensitive: boolean): boolean {
  return idKey(a, caseInsensitive) === idKey(b, caseInsensitive)
}

// Firefox's profile manager (Firefox 2025+) keeps the names the user sees
// in `Profile Groups/<StoreID>.sqlite` next to profiles.ini, table
// Profiles(path, name). profiles.ini then lists only some of the profiles
// (each listed one carries StoreID=<id>) and its Name= is stale. Node in
// Electron can't read SQLite, so profiles.ts reads those databases first
// (with the bundled Python, see readFirefoxProfileGroups in ytdlp.ts) and
// passes the rows in here.
export interface GroupProfile {
  // As stored: relative to the profiles.ini dir (backslashes on Windows)
  // or absolute.
  path: string
  name: string
}
// Group database path → its rows; null (or no entry) = could not be read.
export type ProfileGroups = ReadonlyMap<string, readonly GroupProfile[] | null>

const STORE_ID = /^[A-Za-z0-9_-]{1,64}$/

function storeDbPath(iniDir: string, storeId: string): string {
  return join(iniDir, 'Profile Groups', `${storeId}.sqlite`)
}

// Python run with `-I -c <this> <db>...` (readFirefoxProfileGroups in
// ytdlp.ts; tested in scripts/test-browser-profiles.mjs). Firefox keeps the
// database open with its live data in the WAL, so the database and its
// -wal/-shm files are copied to a temp dir and the copy is read. Prints
// {db path: [{path, name}] | null} as UTF-8 JSON.
export const FIREFOX_GROUP_READ_SCRIPT = `
import json, os, shutil, sqlite3, sys, tempfile
sys.stdout.reconfigure(encoding="utf-8")
out = {}
for db in sys.argv[1:]:
    rows = None
    try:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            dst = os.path.join(tmp, "groups.sqlite")
            shutil.copyfile(db, dst)
            for ext in ("-wal", "-shm"):
                if os.path.exists(db + ext):
                    shutil.copyfile(db + ext, dst + ext)
            con = sqlite3.connect(dst)
            try:
                rows = [
                    {"path": p, "name": n}
                    for p, n in con.execute("SELECT path, name FROM Profiles")
                    if isinstance(p, str) and isinstance(n, str)
                ]
            finally:
                con.close()
    except Exception:
        rows = None
    out[db] = rows
sys.stdout.write(json.dumps(out, ensure_ascii=False))
`

// The group databases the roots' profiles.ini files point at.
export function firefoxGroupDbs(roots: Array<{ iniDir: string }>, fs: ProfileFs): string[] {
  const out: string[] = []
  for (const root of roots) {
    const ini = fs.readText(join(root.iniDir, 'profiles.ini'))
    if (!ini) continue
    for (const s of parseIni(ini)) {
      const id = s.values.StoreID?.trim()
      if (!/^Profile\d+$/i.test(s.name) || !id || !STORE_ID.test(id)) continue
      const db = storeDbPath(root.iniDir, id)
      if (!out.includes(db)) out.push(db)
    }
  }
  return out
}

// Firefox and its forks.
//  - profiles.ini present: the profiles it lists plus the ones in its
//    Profile Groups database. Other folders under Profiles/ are leftovers of
//    older installs (with an old cookies.sqlite of their own) and are not
//    offered. Only when a group database the ini names could not be read
//    are unlisted folders kept, so a real profile never goes missing.
//  - no profiles.ini: every folder under Profiles/ with a cookies database.
// Profiles without cookies.sqlite are left out (nothing to read there).
// Labels: the profile manager's name, else the ini Name, else the folder
// name after its random prefix.
export function enumerateFirefoxProfiles(
  roots: Array<{ iniDir: string; profilesDir: string }>,
  fs: ProfileFs,
  caseInsensitive: boolean,
  groups: ProfileGroups = new Map()
): BrowserProfile[] {
  const byKey = new Map<string, BrowserProfile>()
  for (const root of roots) {
    const ini = fs.readText(join(root.iniDir, 'profiles.ini'))
    const sections = ini ? parseIni(ini) : []
    // [Install…] Default= names the profile each install starts with. Older
    // setups have none; then the [Profile…] with Default=1 is the default.
    const installDefaults = new Set<string>()
    for (const s of sections) {
      if (/^Install/i.test(s.name) && s.values.Default) {
        installDefaults.add(idKey(iniPath(root.iniDir, s.values.Default, true), caseInsensitive))
      }
    }
    const listed: Array<{ path: string; name: string | null; legacyDefault: boolean }> = []
    const groupNames = new Map<string, string>()
    let groupMissing = false
    for (const s of sections) {
      if (!/^Profile\d+$/i.test(s.name)) continue
      const id = s.values.StoreID?.trim()
      if (id && STORE_ID.test(id)) {
        const rows = groups.get(storeDbPath(root.iniDir, id))
        if (!rows) groupMissing = true
        for (const r of rows ?? []) {
          if (typeof r.path !== 'string' || !r.path || typeof r.name !== 'string') continue
          const path = iniPath(root.iniDir, r.path, !isAbsolute(r.path.replace(/[\\/]+/g, '/')))
          const key = idKey(path, caseInsensitive)
          if (r.name.trim() && !groupNames.has(key)) groupNames.set(key, r.name.trim())
          if (!listed.some((l) => sameProfileId(l.path, path, caseInsensitive))) {
            listed.push({ path, name: null, legacyDefault: false })
          }
        }
      }
      if (!s.values.Path) continue
      const rel = s.values.IsRelative !== '0'
      const path = iniPath(root.iniDir, s.values.Path, rel)
      const at = listed.findIndex((l) => sameProfileId(l.path, path, caseInsensitive))
      const entry = { path, name: s.values.Name?.trim() || null, legacyDefault: s.values.Default === '1' }
      if (at >= 0) listed[at] = { ...entry, path: listed[at].path }
      else listed.push(entry)
    }
    // A profiles.ini without any [Profile…] section (empty, unreadable)
    // counts as none: fall back to the folder scan.
    if (!sections.some((s) => /^Profile\d+$/i.test(s.name)) || groupMissing) {
      for (const dir of fs.listDirs(root.profilesDir)) {
        const path = resolve(root.profilesDir, dir)
        if (!listed.some((l) => sameProfileId(l.path, path, caseInsensitive))) {
          listed.push({ path, name: null, legacyDefault: false })
        }
      }
    }
    for (const l of listed) {
      const key = idKey(l.path, caseInsensitive)
      if (byKey.has(key)) continue
      const db = join(l.path, 'cookies.sqlite')
      if (fs.mtime(db) === null) continue
      const isDefault = installDefaults.size > 0 ? installDefaults.has(key) : l.legacyDefault
      byKey.set(key, {
        id: l.path,
        name: groupNames.get(key) || l.name || firefoxFolderLabel(basename(l.path)),
        email: null,
        // The WAL file changes on every write; the main file only on a
        // checkpoint, so the newer of the two is the real "last used".
        lastUsed: newest(fs, [db, `${db}-wal`]),
        isDefault
      })
    }
  }
  return sortProfiles(disambiguateLabels([...byKey.values()]))
}

// Two profiles under one label (an ini Name equal to another folder's
// suffix, two installs with a 'default-release'): the folder name is added
// to each, so the user can tell which is which.
function disambiguateLabels(list: BrowserProfile[]): BrowserProfile[] {
  const count = new Map<string, number>()
  for (const p of list) count.set(p.name.toLowerCase(), (count.get(p.name.toLowerCase()) ?? 0) + 1)
  return list.map((p) =>
    (count.get(p.name.toLowerCase()) ?? 0) > 1 ? { ...p, name: `${p.name} (${basename(p.id)})` } : p
  )
}

// ---------------------------------------------------------------------------
// Chromium family

// Not user profiles: the system/guest profiles Chromium keeps next to them.
const CHROMIUM_SKIP = new Set(['system profile', 'guest profile'])

export function isChromiumProfileDir(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 200 &&
    name !== '.' &&
    name !== '..' &&
    !/[\\/:\0]/.test(name)
  )
}

interface InfoCacheEntry {
  name?: unknown
  user_name?: unknown
}

export function parseLocalState(text: string | null): Record<string, InfoCacheEntry> {
  if (!text) return {}
  try {
    const json = JSON.parse(text) as { profile?: { info_cache?: unknown } }
    const cache = json?.profile?.info_cache
    if (cache && typeof cache === 'object' && !Array.isArray(cache)) {
      return cache as Record<string, InfoCacheEntry>
    }
  } catch {
    // corrupt Local State: fall back to the directory scan
  }
  return {}
}

// Profiles named in Local State's info_cache. Chromium drops a deleted
// profile from there at once, while its folder (cookies included) can stay
// on disk until a later start: such folders are not offered. The directory
// scan is only the fallback for a missing or corrupt Local State.
export function enumerateChromiumProfiles(root: string, fs: ProfileFs): BrowserProfile[] {
  const info = parseLocalState(fs.readText(join(root, 'Local State')))
  const cached = Object.keys(info)
  const names = new Set<string>(cached.length > 0 ? cached : fs.listDirs(root))
  const out: BrowserProfile[] = []
  for (const dir of names) {
    if (!isChromiumProfileDir(dir) || CHROMIUM_SKIP.has(dir.toLowerCase())) continue
    const lastUsed = newest(fs, [join(root, dir, 'Network', 'Cookies'), join(root, dir, 'Cookies')])
    if (lastUsed === null) continue
    const entry = info[dir] ?? {}
    const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : dir
    const email =
      typeof entry.user_name === 'string' && entry.user_name.includes('@') ? entry.user_name.trim() : null
    out.push({ id: dir, name, email, lastUsed, isDefault: dir === 'Default' })
  }
  return sortProfiles(out)
}

// Stable order for the UI: the default profile first, then by name. Not by
// last use: those times change every few seconds while browsers run.
export function sortProfiles(list: BrowserProfile[]): BrowserProfile[] {
  return [...list].sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  })
}

export function enumerateProfiles(
  source: ProfileSource,
  fs: ProfileFs = nodeProfileFs,
  caseInsensitive = process.platform === 'win32' || process.platform === 'darwin',
  groups?: ProfileGroups
): BrowserProfile[] {
  return source.family === 'firefox'
    ? enumerateFirefoxProfiles(source.roots, fs, caseInsensitive, groups)
    : enumerateChromiumProfiles(source.root, fs)
}

// ---------------------------------------------------------------------------
// Browser definition → profile source / yt-dlp spec. Pure, so the code that
// turns a stored profile id into the --cookies-from-browser value is tested
// (scripts/test-browser-profiles.mjs) against yt-dlp's own cookie lookup.

export interface SpecBrowser {
  id: string
  // Firefox family: the Profiles directory; Chromium: the user data dir;
  // '' when unknown.
  profileRoot: string
  kind: 'native' | 'firefox-fork'
}

// yt-dlp browsers without profiles: Safari has one cookie store, and yt-dlp
// ignores a profile for Opera (it logs an error and reads the main dir).
const NO_PROFILES = new Set(['safari', 'opera'])

export function isFirefoxFamily(def: SpecBrowser): boolean {
  return def.id === 'firefox' || def.kind === 'firefox-fork'
}

// Where the browser's profiles live; null when it has none to choose from.
export function profileSourceFor(
  def: SpecBrowser,
  env: { isWin: boolean; localAppData: string }
): ProfileSource | null {
  if (!def.profileRoot || NO_PROFILES.has(def.id)) return null
  if (isFirefoxFamily(def)) {
    const roots = [{ iniDir: dirname(def.profileRoot), profilesDir: def.profileRoot }]
    if (env.isWin && def.id === 'firefox' && env.localAppData) {
      // Microsoft Store build: same layout under the package's LocalCache.
      // yt-dlp searches it too when no profile is given.
      const store = join(
        env.localAppData,
        'Packages',
        'Mozilla.Firefox_n80bbvh6b1yt2',
        'LocalCache',
        'Roaming',
        'Mozilla',
        'Firefox'
      )
      roots.push({ iniDir: store, profilesDir: join(store, 'Profiles') })
    }
    return { family: 'firefox', roots }
  }
  return { family: 'chromium', root: def.profileRoot }
}

// The --cookies-from-browser spec for one profile:
//  - Firefox family: firefox:<profile dir> (an absolute path, glob-escaped:
//    yt-dlp turns it into glob patterns)
//  - Chromium: <browser>:<user data dir>/<profile dir>. A path rather than
//    the bare directory name, so yt-dlp reads the same user data dir the
//    picker listed (its built-in one can differ, e.g. Whale on macOS) and
//    takes Local State (the cookie key) from the path's parent.
// null when the id can't belong to this browser.
export function profileSpec(def: SpecBrowser, profileId: string): string | null {
  if (isFirefoxFamily(def)) return isAbsolute(profileId) ? `firefox:${globEscapePath(profileId)}` : null
  if (NO_PROFILES.has(def.id) || !def.profileRoot) return null
  if (!isChromiumProfileDir(profileId)) return null
  return `${def.id}:${join(def.profileRoot, profileId)}`
}

// Spec for a browser with an optional profile. Without one (or with one
// that can't belong to it): yt-dlp's own pick for native browsers, and for
// forks firefox:<the profile `newestFirefoxProfile` names>.
export function browserSpec(
  def: SpecBrowser,
  profileId: string | null,
  newestFirefoxProfile: (profilesDir: string) => string | null
): string | null {
  if (profileId) {
    const spec = profileSpec(def, profileId)
    if (spec) return spec
  }
  if (def.kind === 'native') return def.id
  const profile = newestFirefoxProfile(def.profileRoot)
  return profile ? `firefox:${globEscapePath(profile)}` : null
}

// Folder / directory name only: safe for logs.
export function profileLogLabel(id: string | null | undefined): string {
  if (!id) return 'default'
  return basename(id.replace(/[\\/]+$/, '')) || 'default'
}

// A --cookies-from-browser spec with any profile path cut to its folder name,
// for logs.
export function describeBrowserSpec(spec: string): string {
  const colon = spec.indexOf(':')
  if (colon < 0) return spec
  // Glob-escaped Firefox paths (globEscapePath) shown as the plain name.
  const profile = spec.slice(colon + 1).replace(/\[([[*?])\]/g, '$1')
  return `${spec.slice(0, colon)}:${profileLogLabel(profile)}`
}

// ---------------------------------------------------------------------------
// Status

export interface SavedProfile {
  id: string
  name: string
}

export interface ProfileDecision {
  status: ProfileStatus
  // Profile yt-dlp should use; null = the browser default (most recent).
  activeId: string | null
  // Choice to write to the config (single profile auto-picked, or a fresher
  // label for the saved one); null = leave the config as it is.
  save: BrowserProfile | null
}

// `saved` must already belong to this browser.
export function decideProfileStatus(input: {
  supported: boolean
  profiles: BrowserProfile[]
  saved: SavedProfile | null
  caseInsensitive: boolean
}): ProfileDecision {
  const { supported, profiles, saved, caseInsensitive } = input
  if (!supported) return { status: 'unsupported', activeId: null, save: null }
  if (saved) {
    const hit = profiles.find((p) => sameProfileId(p.id, saved.id, caseInsensitive))
    if (!hit) {
      // Never silent: the renderer warns, yt-dlp meanwhile takes the
      // browser's default profile.
      return { status: 'missing', activeId: null, save: null }
    }
    return {
      status: profiles.length === 1 ? 'single' : 'chosen',
      activeId: hit.id,
      save: hit.name !== saved.name || hit.id !== saved.id ? hit : null
    }
  }
  if (profiles.length === 1) return { status: 'single', activeId: profiles[0].id, save: profiles[0] }
  if (profiles.length > 1) return { status: 'needs-choice', activeId: null, save: null }
  // No profile with a cookies database: nothing to choose, yt-dlp keeps its
  // own lookup (and fails there with its usual message).
  return { status: 'unsupported', activeId: null, save: null }
}

// ---------------------------------------------------------------------------
// Active profile (what ytdlpBrowserArg passes to yt-dlp). Set only by
// profiles.ts after a decision; read synchronously on every yt-dlp call.

let active: { browser: string; id: string } | null = null

export function getActiveProfile(): { browser: string; id: string } | null {
  return active
}

// Returns true when the value changed.
export function storeActiveProfile(
  next: { browser: string; id: string } | null,
  caseInsensitive = process.platform === 'win32' || process.platform === 'darwin'
): boolean {
  const same =
    (next === null && active === null) ||
    (next !== null &&
      active !== null &&
      next.browser === active.browser &&
      sameProfileId(next.id, active.id, caseInsensitive))
  active = next ? { ...next } : null
  return !same
}

// Replaces the home directory (it carries the OS user name) with ~ in text
// bound for the log: yt-dlp names the profile path in its cookie errors.
// Separators match one or more slashes or backslashes, so the other forms
// yt-dlp prints are covered too: repr() of a Windows path doubles every
// backslash (its "could not find firefox cookies database in '…'" message),
// and a path can come with forward slashes.
export function scrubHome(text: string, home: string, platform: string = process.platform): string {
  const parts = (home || '').split(/[\\/]+/).filter((p) => p !== '')
  if (parts.length === 0 || parts.join('').length < 3) return text
  const esc = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  // A leading separator (POSIX root, UNC) is part of the match as well.
  const lead = /^[\\/]/.test(home) ? '[\\\\/]+' : ''
  const re = new RegExp(lead + esc.join('[\\\\/]+'), platform === 'linux' ? 'g' : 'gi')
  return text.replace(re, '~')
}

// glob.escape for a Firefox profile path: yt-dlp builds glob patterns from
// it (cookies.py _firefox_cookie_dbs), so a folder named e.g. 'Work [old]'
// or 'Test?' matched nothing. A bracketed metacharacter matches itself
// literally, and the value still looks like a path to yt-dlp's _is_path.
export function globEscapePath(path: string): string {
  return path.replace(/[[*?]/g, '[$&]')
}
