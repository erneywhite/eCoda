// Tests for src/renderer/src/lib/playback-order.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-playback-order.mjs
import assert from 'node:assert/strict'
import {
  cursorFor,
  listUpcoming,
  locateCursor,
  pickNext,
  pickPrevInList,
  pickShuffleIndex,
  rebaseCursor,
  rowKeyOf
} from '../src/renderer/src/lib/playback-order.ts'

const A = { id: 'A' }
const B = { id: 'B' }
const C = { id: 'C' }
const D = { id: 'D' }
const cur = (key, index) => ({ key, index })
const next = (list, cursor, extra = {}) =>
  pickNext({
    list,
    cursor,
    currentId: extra.currentId ?? (cursor ? cursor.key : ''),
    queue: [],
    shuffle: false,
    repeat: 'off',
    ...extra
  })

// 1. Plain next.
{
  const p = next([A, B, C], cur('A', 0))
  assert.equal(p.source, 'list')
  assert.equal(p.track, B)
  assert.deepEqual(p.cursor, cur('B', 1))
}

// 2. End of list per repeat mode.
{
  const list = [A, B, C]
  assert.equal(next(list, cur('C', 2)), null)
  const all = next(list, cur('C', 2), { repeat: 'all' })
  assert.equal(all.track, A)
  assert.equal(all.cursor.index, 0)
  assert.equal(next(list, cur('C', 2), { repeat: 'one' }), null)
}

// 3. Duplicate rows keep their own position.
{
  const list = [A, B, A, C]
  const p = next(list, cur('A', 2))
  assert.equal(p.track, C)
  assert.equal(p.cursor.index, 3)
  assert.equal(next(list, cur('A', 0)).track, B)
  assert.equal(pickPrevInList(list, cur('A', 2), 'A').track, B)
}

// 4. Unavailable rows are skipped both ways.
{
  const Bx = { id: '__unavail__x', unavailable: true }
  const list = [A, Bx, C]
  assert.equal(next(list, cur('A', 0)).track, C)
  assert.equal(pickPrevInList(list, cur('C', 2), 'C').track, A)
}

// 5. The user queue wins.
{
  const Q = { id: 'Q' }
  const p = next([A, B, C], cur('A', 0), { queue: [Q] })
  assert.deepEqual(p, { source: 'queue', track: Q })
}

// 6. The cursor row was removed: the row that slid into its place comes next.
{
  const list = [A, C]
  const p = next(list, cur('B', 1), { currentId: 'B' })
  assert.equal(p.track, C)
  assert.equal(p.cursor.index, 1)
  assert.equal(pickPrevInList(list, cur('B', 1), 'B').track, A)
}

// 7. Reordered list.
{
  const list = [C, A, B]
  assert.deepEqual(locateCursor(list, cur('A', 0)), { index: 1, exact: true })
  assert.equal(next(list, cur('A', 0)).track, B)
}

// 8. Failed keys are skipped.
{
  const list = [A, B, C]
  assert.equal(next(list, cur('A', 0), { skipKeys: new Set(['B']) }).track, C)
  const wrap = next(list, cur('A', 0), { skipKeys: new Set(['B', 'C']), repeat: 'all' })
  assert.equal(wrap.track, A)
  assert.equal(next(list, cur('A', 0), { skipKeys: new Set(['B', 'C']) }), null)
}

// 9. Shuffle.
{
  const list = [A, B, C]
  const sh = (extra) =>
    pickNext({
      list,
      cursor: cur('A', 0),
      currentId: 'A',
      queue: [],
      shuffle: true,
      repeat: 'off',
      random: () => 0,
      ...extra
    })
  assert.equal(sh({}).track, B)
  assert.equal(sh({ shuffleHint: 2 }).track, C)
  assert.deepEqual(sh({ shuffleHint: 2 }).cursor, cur('C', 2))
  const withGap = [A, { id: 'X', unavailable: true }, C]
  const p = pickNext({
    list: withGap,
    cursor: cur('A', 0),
    currentId: 'A',
    queue: [],
    shuffle: true,
    repeat: 'off',
    random: () => 0,
    shuffleHint: 1
  })
  assert.equal(p.track, C)
  const one = (repeat) =>
    pickNext({ list: [A], cursor: cur('A', 0), currentId: 'A', queue: [], shuffle: true, repeat, random: () => 0 })
  assert.equal(one('off'), null)
  assert.equal(one('all').track, A)
  assert.equal(pickShuffleIndex([A, B, C], '', undefined, () => 0.99), 2)
  assert.equal(pickShuffleIndex([A], 'A', undefined, () => 0), -1)
  assert.equal(pickShuffleIndex([A, B, C], 'A', new Set(['B']), () => 0), 2)
}

// 10. No cursor: fall back to the current id.
{
  assert.equal(next([A, B, C], null, { currentId: 'B' }).track, C)
}

// 11. setVideoId duplicates.
{
  const s1 = { id: 'A', setVideoId: 's1' }
  const s2 = { id: 'A', setVideoId: 's2' }
  const list = [s1, s2, C]
  assert.equal(next(list, cur('s2', 1), { currentId: 'A' }).track, C)
  assert.deepEqual(cursorFor(list, list[1]), cur('s2', 1))
  assert.equal(rowKeyOf(s2), 's2')
  // A copy without setVideoId still finds a row by video id.
  assert.deepEqual(cursorFor(list, { id: 'A' }, 1), cur('s2', 1))
  assert.equal(cursorFor(list, { id: 'Z' }), null)
}

// 12. Upcoming rows.
{
  const ids = (xs) => xs.map((x) => x.track.id)
  const list = [A, B, C, D]
  assert.deepEqual(ids(listUpcoming(list, cur('B', 1), 'B', 'off', 10)), ['C', 'D'])
  assert.deepEqual(ids(listUpcoming(list, cur('B', 1), 'B', 'all', 10)), ['C', 'D', 'A'])
  assert.deepEqual(
    listUpcoming(list, cur('B', 1), 'B', 'off', 10).map((x) => x.index),
    [2, 3]
  )
  const dup = [A, B, A, C]
  assert.deepEqual(ids(listUpcoming(dup, cur('A', 2), 'A', 'off', 10)), ['C'])
  assert.deepEqual(ids(listUpcoming(dup, cur('A', 2), 'A', 'all', 10)), ['C', 'B'])
  assert.deepEqual(ids(listUpcoming(list, cur('A', 0), 'A', 'off', 2)), ['B', 'C'])
}

// 14. Rebase after a list change.
{
  assert.deepEqual(rebaseCursor([C, A, B], cur('A', 0)), cur('A', 1))
  assert.deepEqual(rebaseCursor([A, C], cur('B', 1)), cur('B', 1))
  assert.equal(rebaseCursor([A], null), null)
  // A restored cursor keyed by a plain video id, live rows with setVideoIds:
  // the id fallback re-keys it, so Next moves to the following row.
  const live = [
    { id: 'X', setVideoId: 'sx' },
    { id: 'A', setVideoId: 'sa' },
    { id: 'Y', setVideoId: 'sy' }
  ]
  const restored = cur('A', 1)
  assert.deepEqual(rebaseCursor(live, restored), restored)
  const healed = rebaseCursor(live, restored, 'A')
  assert.deepEqual(healed, cur('sa', 1))
  assert.equal(next(live, healed, { currentId: 'A' }).track, live[2])
  // Nearest matching row to the old index wins among duplicates.
  const dupLive = [{ id: 'A', setVideoId: 'd0' }, B, C, { id: 'A', setVideoId: 'd3' }]
  assert.deepEqual(rebaseCursor(dupLive, cur('A', 3), 'A'), cur('d3', 3))
  // No row with that id: the cursor is kept.
  assert.deepEqual(rebaseCursor([B, C], cur('A', 1), 'A'), cur('A', 1))
}

console.log('playback-order: all tests passed')
