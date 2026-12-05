// Synchronous durable save / load for small JSON files that must survive a
// power loss (the offline library's manifest.json; config.json has the async
// counterpart in config-store.ts, and the same rules).
//
//  - save: temp file, fsync, copy of the previous good file to <file>.bak,
//    rename (atomic on the same volume). Without the fsync NTFS can leave a
//    zero-length file after a power loss right after the rename.
//  - load: a file that does not parse is moved aside as
//    <name>.corrupt-<ts>.json (never written over), then <file>.bak is used
//    if it parses and is written back at once. A missing file with a good
//    .bak (the write-back never happened) uses the .bak too; a fresh start
//    has no .bak.
//
// Pure module: only node:fs and node:path, so Node can test it directly
// (scripts/test-durable-file.mjs).

import { closeSync, copyFileSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export type DurableSource = 'file' | 'missing' | 'backup' | 'reset' | 'unreadable'

export interface DurableLoad<T> {
  value: T | null
  source: DurableSource
  // The file on disk now holds a good copy: the next save may back it up.
  diskGood: boolean
}

export interface DurableOptions {
  now?: () => number
  log?: (msg: string) => void
}

function errCode(err: unknown): string {
  return err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : ''
}

export function durableBackupPath(path: string): string {
  return `${path}.bak`
}

export function durableCorruptPath(path: string, ts: number): string {
  const base = basename(path).replace(/\.json$/i, '')
  return join(dirname(path), `${base}.corrupt-${ts}.json`)
}

// `backupFirst`: the current file is a good copy; keep it as .bak before
// replacing it.
export function writeDurableSync(path: string, data: string, backupFirst: boolean): void {
  const tmp = `${path}.tmp`
  const fd = openSync(tmp, 'w')
  try {
    writeSync(fd, data, null, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  if (backupFirst) {
    try {
      copyFileSync(path, durableBackupPath(path))
    } catch (err) {
      if (errCode(err) !== 'ENOENT') console.warn('[durable] backup copy failed:', errCode(err) || err)
    }
  }
  renameSync(tmp, path)
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    if (errCode(err) === 'ENOENT') return null
    throw err
  }
}

export function loadDurableSync<T>(
  path: string,
  parse: (text: string) => T | null,
  serialize: (value: T) => string,
  opts: DurableOptions = {}
): DurableLoad<T> {
  const now = opts.now ?? Date.now
  const log = opts.log ?? ((m: string) => console.warn(m))
  const name = basename(path)
  let text: string | null
  try {
    text = readText(path)
  } catch (err) {
    // Locked right now: nothing usable for this call, the file stays.
    log(`[durable] ${name} unreadable (${errCode(err) || 'error'})`)
    return { value: null, source: 'unreadable', diskGood: false }
  }
  if (text !== null) {
    const parsed = parse(text)
    if (parsed !== null) return { value: parsed, source: 'file', diskGood: true }
    const aside = durableCorruptPath(path, now())
    try {
      renameSync(path, aside)
      log(`[durable] ${name} could not be parsed, moved to ${basename(aside)}`)
    } catch (err) {
      log(`[durable] ${name} could not be parsed nor moved aside (${errCode(err) || 'error'})`)
      return { value: null, source: 'unreadable', diskGood: false }
    }
  }
  let bak: T | null = null
  try {
    const bakText = readText(durableBackupPath(path))
    bak = bakText === null ? null : parse(bakText)
  } catch {
    // No usable backup.
  }
  if (bak === null) {
    if (text !== null) log(`[durable] ${name}: no usable backup, starting empty`)
    return { value: null, source: text === null ? 'missing' : 'reset', diskGood: false }
  }
  log(`[durable] ${name} restored from ${basename(durableBackupPath(path))}`)
  try {
    // No backup copy first: the .bak is the good copy.
    writeDurableSync(path, serialize(bak), false)
    return { value: bak, source: 'backup', diskGood: true }
  } catch (err) {
    log(`[durable] ${name}: could not write the restored copy back (${errCode(err) || 'error'})`)
    return { value: bak, source: 'backup', diskGood: false }
  }
}
