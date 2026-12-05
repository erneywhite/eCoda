// Reading and writing the Netscape cookies file. No Electron imports, so
// scripts/test-cookie-file.mjs can exercise it directly.
//
// yt-dlp's `--cookies-from-browser X --cookies <file>` dumps EVERY cookie
// of the browser profile, not just YouTube's. The browser keeps them
// encrypted; a plain-text copy of the whole jar on disk is exactly what a
// stealer looks for. So the dump goes to a scratch file, only the
// YouTube/Google lines are kept in the real file, and the scratch file is
// deleted right away.

import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export const NETSCAPE_HEADER = '# Netscape HTTP Cookie File\n'

export interface NetscapeCookie {
  domain: string
  httpOnly: boolean
  path: string
  secure: boolean
  expires: number
  name: string
  value: string
}

// Exact host or a subdomain of youtube.com / google.com. A substring test
// (`includes('google.com')`) would also let through notgoogle.com or
// google.com.evil.example.
export function isYouTubeAuthDomain(domain: string): boolean {
  const host = domain.trim().toLowerCase().replace(/^\./, '')
  return ['youtube.com', 'google.com'].some((d) => host === d || host.endsWith(`.${d}`))
}

// yt-dlp prefixes HttpOnly cookies with "#HttpOnly_" — and the important
// auth cookies (__Secure-3PSID, SAPISID, LOGIN_INFO) all come through that
// way, so "lines starting with # are comments" alone would drop them.
export function parseNetscapeLine(rawLine: string): NetscapeCookie | null {
  let line = rawLine.replace(/\r$/, '')
  let httpOnly = false
  if (line.startsWith('#HttpOnly_')) {
    httpOnly = true
    line = line.slice('#HttpOnly_'.length)
  } else if (line.trimStart().startsWith('#') || !line.trim()) {
    return null
  }
  const parts = line.split('\t')
  if (parts.length < 7) return null
  const [domain, , path, secureFlag, expires, name, value] = parts
  // Header validation rejects control characters in a Cookie header.
  if (/[\r\n\0]/.test(name) || /[\r\n\0]/.test(value)) return null
  return {
    domain,
    httpOnly,
    path: path || '/',
    secure: secureFlag === 'TRUE',
    expires: Number(expires),
    name,
    value
  }
}

// YouTube/Google cookies from a cookies file. Empty if it doesn't exist.
// Identity of the cookies file as written: path + mtime + size. null when
// the file is missing or unreadable.
export function cookieFileStamp(path: string): string | null {
  try {
    const st = statSync(path)
    return `${path}|${st.mtimeMs}|${st.size}`
  } catch {
    return null
  }
}

export function readYouTubeCookies(path: string): NetscapeCookie[] {
  if (!existsSync(path)) return []
  const out: NetscapeCookie[] = []
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    const c = parseNetscapeLine(line)
    if (c && isYouTubeAuthDomain(c.domain)) out.push(c)
  }
  return out
}

// Keeps the header and the YouTube/Google lines of a Netscape dump.
export function filterCookieText(text: string): { text: string; kept: number; dropped: number } {
  const keptLines: string[] = []
  let dropped = 0
  for (const line of text.split('\n')) {
    const c = parseNetscapeLine(line)
    if (!c) continue
    if (isYouTubeAuthDomain(c.domain)) keptLines.push(line.replace(/\r$/, ''))
    else dropped++
  }
  return {
    text: NETSCAPE_HEADER + keptLines.map((l) => `${l}\n`).join(''),
    kept: keptLines.length,
    dropped
  }
}

// Writes the filtered text atomically (temp file → rename), readable only
// by the owner where the OS supports it.
export function writeCookieFileAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, text, { encoding: 'utf-8', mode: 0o600 })
  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows ignores POSIX modes; the file lives in the user's profile.
  }
  renameSync(tmp, path)
}

// Turns a full-jar dump into the real cookies file and deletes the dump.
// Returns how many lines were kept and dropped.
export function promoteCookieDump(dumpPath: string, path: string): { kept: number; dropped: number } {
  try {
    const { text, kept, dropped } = filterCookieText(readFileSync(dumpPath, 'utf-8'))
    writeCookieFileAtomic(path, text)
    return { kept, dropped }
  } finally {
    rmSync(dumpPath, { force: true })
  }
}

// Older versions kept the whole jar in the real file. Strips it down in
// place; a no-op when the file is already clean or missing.
export function sanitizeCookieFile(path: string): number {
  if (!existsSync(path)) return 0
  const { text, dropped } = filterCookieText(readFileSync(path, 'utf-8'))
  if (dropped > 0) writeCookieFileAtomic(path, text)
  return dropped
}

// A scratch name for one browser dump. Each read gets its own file: two
// reads can overlap (a session refresh still running when a profile switch
// starts), and with one shared name one read's header write or cleanup
// truncated or deleted the other's dump.
let dumpCounter = 0
export function scratchDumpPath(path: string): string {
  dumpCounter = (dumpCounter + 1) % 1_000_000
  return `${path}.${process.pid}.${dumpCounter}.dump`
}

// Dumps left by a crash or a kill mid-read hold the whole browser jar;
// removed at startup. Also covers the old single `<path>.dump` name.
export function removeStaleCookieDumps(path: string): number {
  const dir = dirname(path)
  const prefix = `${basename(path)}.`
  let removed = 0
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return 0
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.dump')) continue
    try {
      rmSync(join(dir, name), { force: true })
      removed++
    } catch {
      // still open somewhere; the next start tries again
    }
  }
  return removed
}

export function deleteCookieFile(path: string): void {
  rmSync(path, { force: true })
  rmSync(`${path}.tmp`, { force: true })
}
