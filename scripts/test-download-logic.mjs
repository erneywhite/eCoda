// Tests for src/main/download-logic.ts (offline cache file rules, manifest
// parsing, bulk-download batches). Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-download-logic.mjs
import assert from 'node:assert/strict'
import {
  BatchRegistry,
  RowRequests,
  rowCancelKills,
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

// ---- row requests: a row ✕ ends only the row's request ----
{
  const deferred = () => {
    let resolve, reject
    const p = new Promise((a, b) => {
      resolve = a
      reject = b
    })
    return { p, resolve, reject }
  }
  const rows = new RowRequests()
  // A row joined a download (a batch's): its ✕ rejects the row's request
  // with a cancel, the download itself goes on and later resolves.
  const run = deferred()
  let waiters = 1
  let cancelHook = 0
  const req = rows.attach(ID, run.p, () => waiters--, () => cancelHook++)
  assert.equal(rows.count(ID), 1)
  assert.equal(rows.cancel(ID), 1)
  const err = await req.catch((e) => e)
  assert.equal(err.cancelled, true)
  assert.equal(waiters, 0)
  assert.equal(cancelHook, 1)
  assert.equal(rows.count(ID), 0)
  // The download finishing afterwards changes nothing for the row.
  run.resolve('done')
  await run.p
  assert.equal(waiters, 0)
  assert.equal(rows.cancel(ID), 0)

  // A request that settles normally: onDone once, no cancel hook, gone.
  const run2 = deferred()
  let done2 = 0
  const req2 = rows.attach(ID, run2.p, () => done2++, () => assert.fail('not cancelled'))
  run2.resolve(7)
  assert.equal(await req2, 7)
  assert.equal(done2, 1)
  assert.equal(rows.count(ID), 0)
  // A rejected download passes its own error through.
  const run3 = deferred()
  const req3 = rows.attach(ID, run3.p)
  run3.reject(new Error('net'))
  assert.equal((await req3.catch((e) => e)).message, 'net')
  // Two requests for one id are both cancelled; another id is untouched.
  const run4 = deferred()
  const a = rows.attach(ID, run4.p)
  const b = rows.attach(ID, run4.p)
  const other = rows.attach('zzzzzzzzzzz', run4.p)
  assert.equal(rows.cancel(ID), 2)
  assert.equal((await a.catch((e) => e)).cancelled, true)
  assert.equal((await b.catch((e) => e)).cancelled, true)
  run4.resolve('x')
  assert.equal(await other, 'x')

  // Kill decision: a live batch owner or another row keeps the process.
  assert.equal(rowCancelKills({ ownerLive: true, rowWaiters: 0 }), false)
  assert.equal(rowCancelKills({ ownerLive: false, rowWaiters: 1 }), false)
  assert.equal(rowCancelKills({ ownerLive: false, rowWaiters: 0 }), true)
}

console.log('test-download-logic: all passed')
