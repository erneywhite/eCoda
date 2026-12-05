// Tests for src/main/config-store.ts (config.json read/write that never
// loses the file). Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-config-store.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupPath, corruptPath, loadConfigFile, mergeRecoveredConfig, writeConfigFile } from '../src/main/config-store.ts'

const dir = mkdtempSync(join(tmpdir(), 'ecoda-config-'))
const path = join(dir, 'config.json')
const logs = []
const opts = { log: (m) => logs.push(m), now: () => 1234, delayMs: 1 }

try {
  // Fresh install: no file -> {} and writable.
  let r = await loadConfigFile(path, opts)
  assert.deepEqual(r, { config: {}, source: 'missing', writable: true, diskGood: false })

  // A good file.
  writeFileSync(path, JSON.stringify({ browser: 'firefox', volume: 0.5 }))
  r = await loadConfigFile(path, opts)
  assert.equal(r.source, 'file')
  assert.equal(r.writable, true)
  assert.equal(r.diskGood, true)
  assert.deepEqual(r.config, { browser: 'firefox', volume: 0.5 })

  // Write with backup: the previous good file becomes .bak.
  await writeConfigFile(path, JSON.stringify({ browser: 'chrome' }), true)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { browser: 'chrome' })
  assert.deepEqual(JSON.parse(readFileSync(backupPath(path), 'utf8')), { browser: 'firefox', volume: 0.5 })
  assert.equal(existsSync(`${path}.tmp`), false)

  // Zero-length file (power loss): moved aside, the backup is used and
  // written back to config.json at once.
  writeFileSync(path, '')
  r = await loadConfigFile(path, opts)
  assert.equal(r.source, 'backup')
  assert.equal(r.writable, true)
  assert.equal(r.diskGood, true)
  assert.deepEqual(r.config, { browser: 'firefox', volume: 0.5 })
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { browser: 'firefox', volume: 0.5 })
  assert.ok(existsSync(corruptPath(path, 1234)))
  assert.equal(corruptPath(path, 1234), join(dir, 'config.corrupt-1234.json'))
  // The next launch reads it as a normal file.
  r = await loadConfigFile(path, opts)
  assert.equal(r.source, 'file')

  // config.json missing but a good .bak (a crash before the write-back):
  // the backup, not a fresh install.
  rmSync(path)
  r = await loadConfigFile(path, opts)
  assert.equal(r.source, 'backup')
  assert.deepEqual(r.config, { browser: 'firefox', volume: 0.5 })
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { browser: 'firefox', volume: 0.5 })
  // Missing with a broken .bak: a fresh start.
  rmSync(path)
  writeFileSync(backupPath(path), '')
  r = await loadConfigFile(path, opts)
  assert.deepEqual(r, { config: {}, source: 'missing', writable: true, diskGood: false })
  writeFileSync(backupPath(path), JSON.stringify({ browser: 'firefox', volume: 0.5 }))
  writeFileSync(path, JSON.stringify({ browser: 'chrome' }))

  // Garbage and no usable backup: moved aside, defaults.
  writeFileSync(path, '{"browser": "fire')
  writeFileSync(backupPath(path), 'also broken')
  r = await loadConfigFile(path, { ...opts, now: () => 5678 })
  assert.equal(r.source, 'reset')
  assert.equal(r.writable, true)
  assert.deepEqual(r.config, {})
  assert.ok(existsSync(join(dir, 'config.corrupt-5678.json')))
  // A JSON array or a primitive is not a config either.
  writeFileSync(path, '[1,2]')
  r = await loadConfigFile(path, { ...opts, now: () => 9999 })
  assert.equal(r.source, 'reset')

  // Writing without a good file on disk makes no backup.
  rmSync(backupPath(path), { force: true })
  await writeConfigFile(path, JSON.stringify({ a: 1 }), false)
  assert.equal(existsSync(backupPath(path)), false)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { a: 1 })

  // Unreadable (a directory where the file should be: EISDIR, not retried;
  // on some systems EPERM/EACCES, retried then given up): defaults, and
  // never written over.
  const lockedPath = join(dir, 'locked.json')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(lockedPath)
  r = await loadConfigFile(lockedPath, opts)
  assert.equal(r.source, 'unreadable')
  assert.equal(r.writable, false)
  assert.deepEqual(r.config, {})
  assert.ok(existsSync(lockedPath))
  assert.ok(readdirSync(dir).every((f) => !f.startsWith('locked.corrupt')))
} finally {
  rmSync(dir, { recursive: true, force: true })
}

// Recovery after an unreadable load: untouched keys come from the file,
// touched ones from memory, a key deleted in memory is deleted.
{
  const file = { browser: 'firefox', pinnedPlaylists: [1, 2, 3], volume: 0.5, lang: 'ru' }
  const memory = { volume: 0.8, windowState: { w: 1 } }
  const merged = mergeRecoveredConfig(file, memory, ['volume', 'windowState', 'browser'])
  assert.deepEqual(merged, { pinnedPlaylists: [1, 2, 3], volume: 0.8, lang: 'ru', windowState: { w: 1 } })
  // Nothing touched: the file as is.
  assert.deepEqual(mergeRecoveredConfig(file, memory, []), file)
}

console.log('test-config-store: all passed')
