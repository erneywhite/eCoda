// Tests for src/main/durable-file.ts (manifest.json save / load with a
// backup). Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-durable-file.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  durableBackupPath,
  durableCorruptPath,
  loadDurableSync,
  writeDurableSync
} from '../src/main/durable-file.ts'

const dir = mkdtempSync(join(tmpdir(), 'ecoda-durable-'))
const path = join(dir, 'manifest.json')
const logs = []
const opts = { log: (m) => logs.push(m), now: () => 1234 }
// A manifest-like parser: an object with a `tracks` object.
const parse = (text) => {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' && v.tracks && typeof v.tracks === 'object' ? v : null
  } catch {
    return null
  }
}
const ser = (v) => JSON.stringify(v)
const load = (o = opts) => loadDurableSync(path, parse, ser, o)
const A = { version: 1, tracks: { a: { title: 'A' } } }
const B = { version: 1, tracks: { a: { title: 'A' }, b: { title: 'B' } } }

try {
  // Fresh start: nothing on disk.
  let r = load()
  assert.deepEqual(r, { value: null, source: 'missing', diskGood: false })

  // First save: no previous file, no backup.
  writeDurableSync(path, ser(A), false)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), A)
  assert.equal(existsSync(durableBackupPath(path)), false)
  assert.equal(existsSync(`${path}.tmp`), false)
  r = load()
  assert.equal(r.source, 'file')
  assert.equal(r.diskGood, true)
  assert.deepEqual(r.value, A)

  // Save over a good file: the old one becomes .bak.
  writeDurableSync(path, ser(B), true)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), B)
  assert.deepEqual(JSON.parse(readFileSync(durableBackupPath(path), 'utf8')), A)

  // Power loss: zero-length main file. Moved aside, .bak restored and
  // written back at once.
  writeFileSync(path, '')
  r = load()
  assert.equal(r.source, 'backup')
  assert.equal(r.diskGood, true)
  assert.deepEqual(r.value, A)
  assert.ok(existsSync(durableCorruptPath(path, 1234)))
  assert.equal(durableCorruptPath(path, 1234), join(dir, 'manifest.corrupt-1234.json'))
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), A)
  assert.equal(load().source, 'file')

  // Main file missing, good .bak (the write-back never happened): the backup.
  rmSync(path)
  r = load()
  assert.equal(r.source, 'backup')
  assert.deepEqual(r.value, A)
  assert.ok(existsSync(path))

  // Broken main file and broken .bak: moved aside, empty.
  writeFileSync(path, '\u0000\u0000\u0000')
  writeFileSync(durableBackupPath(path), '{"tracks":')
  r = load({ ...opts, now: () => 5678 })
  assert.deepEqual(r, { value: null, source: 'reset', diskGood: false })
  assert.ok(existsSync(join(dir, 'manifest.corrupt-5678.json')))
  assert.equal(existsSync(path), false)

  // Missing main file with a broken .bak: a fresh start, nothing written.
  r = load()
  assert.deepEqual(r, { value: null, source: 'missing', diskGood: false })
  assert.equal(existsSync(path), false)

  // Unreadable (a directory where the file should be): nothing, untouched.
  const locked = join(dir, 'locked.json')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(locked)
  r = loadDurableSync(locked, parse, ser, opts)
  assert.equal(r.value, null)
  assert.equal(r.diskGood, false)
  assert.ok(r.source === 'unreadable' || r.source === 'reset')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log('test-durable-file: all passed')
