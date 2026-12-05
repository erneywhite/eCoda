// Tests for src/main/download-logic.ts (offline cache file rules, manifest
// parsing, bulk-download batches). Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-download-logic.mjs
import assert from 'node:assert/strict'
import {
  BatchRegistry,
  finishedAudioFile,
  isPartialName,
  parseAudioFileName,
  parseManifest,
  partialFileId,
  partialFilesFor
} from '../src/main/download-logic.ts'

const ID = 'AbCdEfGhIjK'

// ---- partial files are never tracks ----
for (const n of [
  `${ID}.webm.part`,
  `${ID}.m4a.part`,
  `${ID}.webm.ytdl`,
  `${ID}.webm.part-Frag3`,
  `${ID}.webm.part-Frag12.part`,
  `${ID}.temp.webm.tmp`,
  `${ID}.webm.temp`
]) {
  assert.equal(isPartialName(n), true, n)
  assert.equal(parseAudioFileName(n), null, n)
  assert.equal(partialFileId(n), ID, n)
}
assert.deepEqual(parseAudioFileName(`${ID}.webm`), { id: ID, ext: 'webm' })
assert.deepEqual(parseAudioFileName(`${ID}.m4a`), { id: ID, ext: 'm4a' })
assert.equal(parseAudioFileName('manifest.json'), null)
assert.equal(parseAudioFileName(`${ID}.json`), null)
assert.equal(parseAudioFileName(`${ID}.jpg`), null)
assert.equal(parseAudioFileName('short.webm'), null)
assert.equal(partialFileId('manifest.json.tmp'), null)
assert.equal(partialFileId(`${ID}.webm`), null)

// ---- the written file after a download ----
{
  // `ID.m4a.part` sorts before `ID.webm`: it must not be picked.
  const names = [`${ID}.m4a.part`, `${ID}.webm`, 'OtherIdXXXX.webm', 'manifest.json']
  assert.equal(finishedAudioFile(names, ID), `${ID}.webm`)
  assert.equal(finishedAudioFile([`${ID}.webm.part`], ID), null)
  // Two finished files (re-download in another container): the ranking
  // picks the newer.
  const mtime = { [`${ID}.m4a`]: 1, [`${ID}.webm`]: 2 }
  assert.equal(
    finishedAudioFile([`${ID}.m4a`, `${ID}.webm`], ID, (a, b) => mtime[b] - mtime[a]),
    `${ID}.webm`
  )
  assert.deepEqual(partialFilesFor(names, ID), [`${ID}.m4a.part`])
  assert.deepEqual(partialFilesFor([`${ID}.webm`, `${ID}.webm.ytdl`, `${ID}.webm.part-Frag1`], ID), [
    `${ID}.webm.ytdl`,
    `${ID}.webm.part-Frag1`
  ])
}

// ---- manifest ----
assert.deepEqual(parseManifest('{"version":1,"tracks":{}}'), { version: 1, tracks: {} })
assert.equal(parseManifest(''), null)
assert.equal(parseManifest('{"version":1,"tracks":{"a":'), null)
assert.equal(parseManifest('{"version":2,"tracks":{}}'), null)
assert.equal(parseManifest('{"version":1,"tracks":[]}'), null)
assert.equal(parseManifest('null'), null)

// ---- batches ----
{
  const reg = new BatchRegistry()
  const a = reg.start()
  a.current = 'aaaaaaaaaaa'
  // A batch started after A's cancel is not cancelled by it, and A stays
  // cancelled (the old shared flag was reset by the next batch).
  assert.deepEqual(reg.cancelAll(), ['aaaaaaaaaaa'])
  assert.equal(a.cancelled, true)
  const b = reg.start()
  assert.equal(b.cancelled, false)
  assert.equal(a.cancelled, true)
  let woke = false
  void a.whenCancelled.then(() => (woke = true))
  await Promise.resolve()
  assert.equal(woke, true)
  reg.finish(a)
  // A batch between tracks (or waiting on a download it didn't start)
  // owns no process: nothing to kill.
  assert.deepEqual(reg.cancelAll(), [])
  assert.equal(b.cancelled, true)
  reg.finish(b)
  assert.equal(reg.size, 0)
  // cancel() is idempotent.
  const c = reg.start()
  c.cancel()
  c.cancel()
  assert.equal(c.cancelled, true)
}

console.log('test-download-logic: all passed')
