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
// Logging rule: never a full path (it contains the OS user name) and never an
// email. profileLogLabel gives the folder / directory name only.

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'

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

// Firefox and its forks. Profiles listed in profiles.ini plus any folder
// under Profiles/ that has a cookies database but is missing from the ini.
// Profiles without cookies.sqlite are left out (nothing to read there).
export function enumerateFirefoxProfiles(
  roots: Array<{ iniDir: string; profilesDir: string }>,
  fs: ProfileFs,
  caseInsensitive: boolean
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
    for (const s of sections) {
      if (!/^Profile\d+$/i.test(s.name) || !s.values.Path) continue
      const rel = s.values.IsRelative !== '0'
      listed.push({
        path: iniPath(root.iniDir, s.values.Path, rel),
        name: s.values.Name?.trim() || null,
        legacyDefault: s.values.Default === '1'
      })
    }
    for (const dir of fs.listDirs(root.profilesDir)) {
      const path = resolve(root.profilesDir, dir)
      if (!listed.some((l) => sameProfileId(l.path, path, caseInsensitive))) {
        listed.push({ path, name: null, legacyDefault: false })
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
        name: l.name || firefoxFolderLabel(basename(l.path)),
        email: null,
        // The WAL file changes on every write; the main file only on a
        // checkpoint, so the newer of the two is the real "last used".
        lastUsed: newest(fs, [db, `${db}-wal`]),
        isDefault
      })
    }
  }
  return sortProfiles([...byKey.values()])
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

export function enumerateChromiumProfiles(root: string, fs: ProfileFs): BrowserProfile[] {
  const info = parseLocalState(fs.readText(join(root, 'Local State')))
  const names = new Set<string>([...Object.keys(info), ...fs.listDirs(root)])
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
  caseInsensitive = process.platform === 'win32' || process.platform === 'darwin'
): BrowserProfile[] {
  return source.family === 'firefox'
    ? enumerateFirefoxProfiles(source.roots, fs, caseInsensitive)
    : enumerateChromiumProfiles(source.root, fs)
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
