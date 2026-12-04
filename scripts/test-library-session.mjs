// Tests for the import queue in src/main/library-session.ts: imports run
// one at a time, the latest wins, and the Disconnect wipe cancels imports
// still queued. Electron, auth.ts and cookie-file.ts are stubbed
// (fixtures/library-session-loader.mjs). Node 23.6+ loads the .ts directly.
// Run: node scripts/test-library-session.mjs
import assert from 'node:assert/strict'
import { register } from 'node:module'

const h = { jar: new Map(), log: [], file: [] }
globalThis.__libsess = h
register('./fixtures/library-session-loader.mjs', import.meta.url)
const realLog = console.log
console.log = () => {}
const ls = await import('../src/main/library-session.ts')

const values = () =>
  [...h.jar.values()]
    .filter((c) => c.name !== 'SOCS' && c.name !== 'CONSENT')
    .map((c) => `${c.name}=${c.value}`)
    .sort()

try {
  // One import: the file's cookies plus the consent pair.
  h.file = [
    { name: 'SID', value: 'a' },
    { name: 'SAPISID', value: 'a' }
  ]
  assert.equal(await ls.importCookiesToMusicSession(), 2)
  assert.deepEqual(values(), ['SAPISID=a', 'SID=a'])
  assert.ok([...h.jar.values()].some((c) => c.name === 'SOCS'))

  // Two imports started back to back (a session refresh and a profile
  // switch): the second one's cookies win, never a mix, and both callers
  // get the second result.
  h.log.length = 0
  h.file = [
    { name: 'SID', value: 'old' },
    { name: 'SAPISID', value: 'old' },
    { name: 'HSID', value: 'old' }
  ]
  const first = ls.importCookiesToMusicSession()
  // The newer cookies are on disk by the time the second call starts.
  h.file = [
    { name: 'SID', value: 'new' },
    { name: 'SAPISID', value: 'new' }
  ]
  const second = ls.importCookiesToMusicSession()
  const [n1, n2] = await Promise.all([first, second])
  assert.equal(n2, 2)
  assert.equal(n1, n2)
  assert.deepEqual(values(), ['SAPISID=new', 'SID=new'])
  // The first run never started (overtaken while queued behind the import
  // above, which had already finished): no old value was written.
  assert.ok(!h.log.some((l) => l.endsWith('=old')), h.log.join('\n'))

  // An import overtaken while running stops setting cookies.
  h.log.length = 0
  h.file = Array.from({ length: 30 }, (_, i) => ({ name: `C${i}`, value: 'run1' }))
  const running = ls.importCookiesToMusicSession()
  await new Promise((r) => setTimeout(r, 15))
  h.file = [{ name: 'SID', value: 'final' }]
  const latest = ls.importCookiesToMusicSession()
  assert.equal(await running, 1)
  assert.equal(await latest, 1)
  assert.deepEqual(values(), ['SID=final'])
  const run1Sets = h.log.filter((l) => l.endsWith('=run1')).length
  assert.ok(run1Sets < 30, `overtaken run kept going: ${run1Sets}`)

  // Disconnect: the wipe cancels an import queued before it.
  h.file = [{ name: 'SID', value: 'late' }]
  const queued = ls.importCookiesToMusicSession()
  const wipe = ls.clearMusicSessionCookies()
  assert.equal(await queued, 0)
  await wipe
  assert.equal(h.jar.size, 0)

  // The queue keeps working after a wipe.
  h.file = [{ name: 'SID', value: 'again' }]
  assert.equal(await ls.importCookiesToMusicSession(), 1)
  assert.deepEqual(values(), ['SID=again'])
} finally {
  console.log = realLog
}

console.log('library-session: all passed')
