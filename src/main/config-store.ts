// Reading and writing config.json without ever losing it (auth.ts keeps the
// in-memory cache and the write chain; this module only touches the disk).
//
// Pure module: only node:fs and node:path, so Node can test it directly
// (scripts/test-config-store.mjs).
//
// Why: any failed read used to become `{}`, and the next setter (window
// bounds on move, which always happens) wrote `{ windowState }` over the
// file: browser, profile, account, pins, playlist orders and EQ gone. Now:
//  - missing file (fresh install): `{}`;
//  - locked file (EBUSY / EPERM / EACCES, antivirus or a backup tool):
//    retried a few times; if it stays locked, `{}` is used in memory but
//    writes are held back (`writable: false`) so the file is never replaced
//    by a config built from nothing;
//  - unparsable file (zero-length after a power loss, torn write): moved
//    aside as config.corrupt-<ts>.json, then config.json.bak (a copy of the
//    last good file, made before every write) is used if it parses;
//  - writes: temp file, fsync, backup copy of the previous good file,
//    rename (atomic on the same volume).

import { copyFile, open, readFile, rename } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export interface ConfigLoad {
  config: Record<string, unknown>
  // How the config was obtained.
  source: 'file' | 'missing' | 'backup' | 'reset' | 'unreadable'
  // false: an existing file could not be read; writing now would replace it
  // with a config built from nothing.
  writable: boolean
  // The file is a good config we may copy to .bak before the next write.
  diskGood: boolean
}

export interface LoadOptions {
  retries?: number
  delayMs?: number
  now?: () => number
  log?: (msg: string) => void
}

const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE', 'EAGAIN'])

function errCode(err: unknown): string {
  return err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : ''
}

function parseObject(text: string): Record<string, unknown> | null {
  if (!text.trim()) return null
  try {
    const v = JSON.parse(text) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function backupPath(path: string): string {
  return `${path}.bak`
}

export function corruptPath(path: string, ts: number): string {
  const base = basename(path).replace(/\.json$/i, '')
  return join(dirname(path), `${base}.corrupt-${ts}.json`)
}

// Reads the file, retrying while it is locked. Returns the text, null for
// a missing file, or throws the last error.
async function readWithRetry(path: string, retries: number, delayMs: number): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readFile(path, 'utf8')
    } catch (err) {
      const code = errCode(err)
      if (code === 'ENOENT') return null
      if (!RETRYABLE.has(code) || attempt >= retries) throw err
      await new Promise((r) => setTimeout(r, delayMs * (attempt + 1)))
    }
  }
}

export async function loadConfigFile(path: string, opts: LoadOptions = {}): Promise<ConfigLoad> {
  const retries = opts.retries ?? 4
  const delayMs = opts.delayMs ?? 150
  const now = opts.now ?? Date.now
  const log = opts.log ?? ((m: string) => console.warn(m))

  let text: string | null
  try {
    text = await readWithRetry(path, retries, delayMs)
  } catch (err) {
    log(`[config] ${basename(path)} unreadable (${errCode(err) || 'error'}): using defaults, not saving over it`)
    return { config: {}, source: 'unreadable', writable: false, diskGood: false }
  }
  if (text === null) return { config: {}, source: 'missing', writable: true, diskGood: false }
  const parsed = parseObject(text)
  if (parsed) return { config: parsed, source: 'file', writable: true, diskGood: true }

  // Broken file: keep it for a look later, never write over it.
  const aside = corruptPath(path, now())
  try {
    await rename(path, aside)
    log(`[config] ${basename(path)} could not be parsed, moved to ${basename(aside)}`)
  } catch (err) {
    log(`[config] ${basename(path)} could not be parsed nor moved aside (${errCode(err) || 'error'}): not saving over it`)
    return { config: {}, source: 'unreadable', writable: false, diskGood: false }
  }
  try {
    const bak = parseObject(await readFile(backupPath(path), 'utf8'))
    if (bak) {
      log(`[config] restored from ${basename(backupPath(path))}`)
      // The backup is the only good copy until the next write recreates
      // config.json: don't overwrite it from the (now missing) main file.
      return { config: bak, source: 'backup', writable: true, diskGood: false }
    }
  } catch {
    // No backup.
  }
  log('[config] no usable backup: starting from defaults')
  return { config: {}, source: 'reset', writable: true, diskGood: false }
}

// Writes atomically. `backupFirst`: the current file is a good config; copy
// it to .bak before replacing it.
export async function writeConfigFile(path: string, data: string, backupFirst: boolean): Promise<void> {
  const tmp = `${path}.tmp`
  const fh = await open(tmp, 'w')
  try {
    await fh.writeFile(data, 'utf8')
    // Without it NTFS can leave a zero-length file after a power loss right
    // after the rename.
    await fh.sync()
  } finally {
    await fh.close()
  }
  if (backupFirst) {
    await copyFile(path, backupPath(path)).catch((err) => {
      if (errCode(err) !== 'ENOENT') console.warn('[config] backup copy failed:', errCode(err) || err)
    })
  }
  await rename(tmp, path)
}

// config.json was unreadable at load and is readable again: the file keeps
// what it holds, and only the keys changed in memory meanwhile (`touched`)
// are laid over it; a touched key missing from memory was deleted there and
// is deleted from the result too.
export function mergeRecoveredConfig(
  file: Record<string, unknown>,
  memory: Record<string, unknown>,
  touched: Iterable<string>
): Record<string, unknown> {
  const merged = { ...file }
  for (const k of touched) {
    if (Object.prototype.hasOwnProperty.call(memory, k)) merged[k] = memory[k]
    else delete merged[k]
  }
  return merged
}
