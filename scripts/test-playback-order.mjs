// Tests for src/renderer/src/lib/playback-order.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-playback-order.mjs
import assert from 'node:assert/strict'
import {
  cursorFor,
  cursorForAny,
  filterTailRows,
  listUpcoming,
  locateCursor,
  pickNext,
  pickPrevInList,
  pickShuffleIndex,
  rebaseCursor,
  rowKeyOf,
  shuffleRoundDone,
  tailComing,
  tailSeed,
  tailUpcoming
} from '../src/renderer/src/lib/playback-order.ts'
import { translate } from '../src/renderer/src/i18n.ts'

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
  // Failed rows are left out and don't eat into the limit.
  assert.deepEqual(ids(listUpcoming(list, cur('A', 0), 'A', 'off', 2, new Set(['B']))), ['C', 'D'])
}

// 14. Rebase after a list change.
{
  assert.deepEqual(rebaseCursor([C, A, B], cur('A', 0)), cur('A', 1))
  assert.deepEqual(rebaseCursor([A, C], cur('B', 1)), cur('B', 1))
  assert.equal(rebaseCursor([A], null), null)
  // A restored cursor keyed by a plain video id, live rows with setVideoIds:
  // the id fallback re-keys it by its own key, so Next moves to the
  // following row.
  const live = [
    { id: 'X', setVideoId: 'sx' },
    { id: 'A', setVideoId: 'sa' },
    { id: 'Y', setVideoId: 'sy' }
  ]
  const restored = cur('A', 1)
  const healed = rebaseCursor(live, restored)
  assert.deepEqual(healed, cur('sa', 1))
  assert.equal(next(live, healed, { currentId: 'A' }).track, live[2])
  // Nearest matching row to the old index wins among duplicates.
  const dupLive = [{ id: 'A', setVideoId: 'd0' }, B, C, { id: 'A', setVideoId: 'd3' }]
  assert.deepEqual(rebaseCursor(dupLive, cur('A', 3)), cur('d3', 3))
  // No row with that id: the cursor is kept.
  assert.deepEqual(rebaseCursor([B, C], cur('A', 1)), cur('A', 1))
  // A queued track plays while the cursor sits on an earlier row, and that
  // row is removed: the cursor must NOT jump onto the queued track's row
  // (rows in between would be skipped). It stays at the old index, so the
  // row that slid into its place comes next.
  const r10 = { id: 'R10', setVideoId: 's10' }
  const r11 = { id: 'R11', setVideoId: 's11' }
  const r60 = { id: 'Q', setVideoId: 's60' }
  const after = [{ id: 'R9', setVideoId: 's9' }, r11, r60]
  const kept = rebaseCursor(after, cur('s10', 1))
  assert.deepEqual(kept, cur('s10', 1))
  assert.equal(next(after, kept, { currentId: 'Q' }).track, r11)
  void r10
}

// 15. Autoplay tail after the list.
{
  const S1 = { id: 'S1' }
  const S2 = { id: 'S2' }
  const S3 = { id: 'S3' }
  const tail = [S1, S2, S3]
  const tcur = (key, index) => ({ key, index, tail: true })
  // The list ends: the first tail row plays.
  const p = next([A, B], cur('B', 1), { tail })
  assert.equal(p.source, 'tail')
  assert.equal(p.track, S1)
  assert.deepEqual(p.cursor, tcur('S1', 0))
  // Rows left in the list come first.
  assert.equal(next([A, B], cur('A', 0), { tail }).track, B)
  // The user queue comes before the tail.
  const Q = { id: 'Q' }
  assert.equal(next([A, B], cur('B', 1), { tail, queue: [Q] }).source, 'queue')
  // Repeat all / one: no tail.
  assert.equal(next([A, B], cur('B', 1), { tail, repeat: 'all' }).track, A)
  assert.equal(next([A, B], cur('B', 1), { tail, repeat: 'one' }), null)
  // Walking the tail.
  const p2 = next([A, B], tcur('S1', 0), { tail, currentId: 'S1' })
  assert.equal(p2.track, S2)
  assert.deepEqual(p2.cursor, tcur('S2', 1))
  assert.equal(next([A, B], tcur('S3', 2), { tail, currentId: 'S3' }), null)
  // Repeat all switched on inside the tail: back to the list start.
  assert.equal(next([A, B], tcur('S2', 1), { tail, currentId: 'S2', repeat: 'all' }).track, A)
  // Failed and unavailable tail rows are skipped.
  const gap = [S1, { id: 'SX', unavailable: true }, S3]
  assert.equal(next([A], tcur('S1', 0), { tail: gap, currentId: 'S1' }).track, S3)
  assert.equal(next([A], tcur('S1', 0), { tail, currentId: 'S1', skipKeys: new Set(['S2']) }).track, S3)
  // Tail cleared while playing a tail row: nothing next.
  assert.equal(next([A], tcur('S2', 1), { tail: [], currentId: 'S2' }), null)
  // Appending more rows keeps the cursor valid.
  const S4 = { id: 'S4' }
  assert.equal(next([A], tcur('S3', 2), { tail: [...tail, S4], currentId: 'S3' }).track, S4)
  // Unavailable / failed list rows at the end still lead into the tail.
  assert.equal(next([A, { id: 'U', unavailable: true }], cur('A', 0), { tail }).track, S1)
}

// 16. Prev from the tail.
{
  const S1 = { id: 'S1' }
  const S2 = { id: 'S2' }
  const tail = [S1, S2]
  const tcur = (key, index) => ({ key, index, tail: true })
  const p = pickPrevInList([A, B], tcur('S2', 1), 'S2', undefined, tail)
  assert.equal(p.track, S1)
  assert.deepEqual(p.cursor, tcur('S1', 0))
  // From the first tail row back into the list.
  const back = pickPrevInList([A, B], tcur('S1', 0), 'S1', undefined, tail)
  assert.equal(back.track, B)
  assert.deepEqual(back.cursor, cur('B', 1))
  // Prev in the list ignores the tail.
  assert.equal(pickPrevInList([A, B], cur('B', 1), 'B', undefined, tail).track, A)
  // Tail cursors stay put through list rebases and sit after the list.
  assert.deepEqual(rebaseCursor([B, A], tcur('S1', 0)), tcur('S1', 0))
  assert.deepEqual(locateCursor([A, B], tcur('S1', 0)), { index: 2, exact: false })
  assert.deepEqual(listUpcoming([A, B], tcur('S1', 0), 'S1', 'off', 5), [])
  // History entries find their row in either part.
  assert.deepEqual(cursorForAny([A, B], tail, S2), tcur('S2', 1))
  assert.deepEqual(cursorForAny([A, B], tail, B), cur('B', 1))
  assert.equal(cursorForAny([A, B], tail, { id: 'Z' }), null)
}

// 17. Tail upcoming rows.
{
  const S1 = { id: 'S1' }
  const S2 = { id: 'S2' }
  const S3 = { id: 'S3' }
  const tail = [S1, { id: 'SX', unavailable: true }, S2, S3]
  const ids = (xs) => xs.map((x) => x.track.id)
  assert.deepEqual(ids(tailUpcoming(tail, cur('A', 0), 'A', 10)), ['S1', 'S2', 'S3'])
  assert.deepEqual(ids(tailUpcoming(tail, { key: 'S1', index: 0, tail: true }, 'S1', 10)), ['S2', 'S3'])
  assert.deepEqual(tailUpcoming(tail, { key: 'S2', index: 2, tail: true }, 'S2', 10).map((x) => x.index), [3])
  assert.deepEqual(ids(tailUpcoming(tail, null, 'A', 1)), ['S1'])
}

// 18. Shuffle without repeats ends, then the tail plays.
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
  // Played rows are not drawn again.
  assert.equal(sh({ played: new Set(['A', 'B']) }).track, C)
  // A planned pick that has played since is replaced.
  assert.equal(sh({ played: new Set(['A', 'C']), shuffleHint: 2 }).track, B)
  const S1 = { id: 'S1' }
  const all = new Set(['A', 'B', 'C'])
  assert.equal(sh({ played: all }), null)
  const into = sh({ played: all, tail: [S1] })
  assert.equal(into.source, 'tail')
  assert.equal(into.track, S1)
  // Repeat all: a new round instead of the tail.
  const round = sh({ played: all, tail: [S1], repeat: 'all' })
  assert.equal(round.source, 'list')
  assert.equal(round.track, B)
  assert.equal(pickShuffleIndex(list, 'A', undefined, () => 0, new Set(['B'])), 2)
}

// 19. When to fetch similar tracks, and from which seed.
{
  const S1 = { id: 'S1' }
  const S2 = { id: 'S2' }
  const S3 = { id: 'S3' }
  const seed = (extra) =>
    tailSeed({ list: [A, B, C, D], cursor: cur('A', 0), currentId: 'A', shuffle: false, repeat: 'off', tail: [], ...extra })
  // Plenty left in the list.
  assert.equal(seed({}), null)
  // Second-to-last and last: seeded by the list's last track.
  assert.equal(seed({ cursor: cur('C', 2), currentId: 'C' }), 'D')
  assert.equal(seed({ cursor: cur('D', 3), currentId: 'D' }), 'D')
  // Repeat on: none.
  assert.equal(seed({ cursor: cur('D', 3), currentId: 'D', repeat: 'all' }), null)
  assert.equal(seed({ cursor: cur('D', 3), currentId: 'D', repeat: 'one' }), null)
  // A batch is already there.
  assert.equal(seed({ cursor: cur('D', 3), currentId: 'D', tail: [S1] }), null)
  // A failed last row: the one before it is the seed.
  assert.equal(seed({ cursor: cur('C', 2), currentId: 'C', skipKeys: new Set(['D']) }), 'C')
  // In the tail: more once two or fewer are left, seeded by its last row.
  const tail = [S1, S2, S3, D]
  assert.equal(seed({ cursor: { key: 'S1', index: 0, tail: true }, currentId: 'S1', tail }), null)
  assert.equal(seed({ cursor: { key: 'S2', index: 1, tail: true }, currentId: 'S2', tail }), 'D')
  // Shuffle: once one unplayed row is left (it is the seed), or none.
  const shuf = { shuffle: true, cursor: cur('A', 0), currentId: 'A' }
  assert.equal(seed({ ...shuf, played: new Set(['A']) }), null)
  assert.equal(seed({ ...shuf, played: new Set(['A', 'B', 'C']) }), 'D')
  assert.equal(seed({ ...shuf, played: new Set(['A', 'B', 'C', 'D']) }), 'A')
}

// 20. Dedupe of fetched similar tracks.
{
  const rows = [
    { id: 'aaaaaaaaaaa' },
    { id: 'bbbbbbbbbbb' },
    { id: 'aaaaaaaaaaa' },
    { id: 'ccccccccccc', unavailable: true },
    { id: 'short' },
    { id: 'ddddddddddd' }
  ]
  const valid = (id) => /^[A-Za-z0-9_-]{11}$/.test(id)
  const out = filterTailRows(rows, new Set(['bbbbbbbbbbb']), valid)
  assert.deepEqual(
    out.map((r) => r.id),
    ['aaaaaaaaaaa', 'ddddddddddd']
  )
  assert.deepEqual(filterTailRows([], new Set()), [])
}

// 21. UI strings for the similar tracks exist in both languages.
{
  const keys = [
    'np.queueSimilarSoon',
    'np.labelSimilar',
    'np.labelFromSimilar',
    'np.similar',
    'np.similarAfterList',
    'np.similarHint',
    'settings.autoContinue.title',
    'settings.autoContinue.hint'
  ]
  for (const lang of ['ru', 'en']) {
    for (const k of keys) assert.notEqual(translate(lang, k), k, `${lang} ${k}`)
  }
  assert.notEqual(translate('en', 'np.similar'), translate('ru', 'np.similar'))
  assert.equal(translate('ru', 'np.labelFromSimilar', { title: 'X' }), 'Сейчас играет · из «X» · похожие')
  // Similar tracks follow albums, search results and radios too: the copy
  // says "list", never "playlist", and doesn't name the list's last track.
  for (const lang of ['ru', 'en']) {
    for (const k of ['np.similarAfterList', 'np.similarHint', 'settings.autoContinue.hint']) {
      assert.ok(!/плейлист|playlist/i.test(translate(lang, k)), `${lang} ${k}`)
    }
  }
  assert.equal(translate('ru', 'np.similarAfterList'), 'после конца списка')
  assert.match(translate('ru', 'np.similarHint'), /по последнему треку\./)
}

// 22. Failed tail rows don't count as upcoming: a new batch is still asked
// for, and Up next doesn't list them.
{
  const S1 = { id: 'S1' }
  const S2 = { id: 'S2' }
  const S3 = { id: 'S3' }
  const S4 = { id: 'S4' }
  const ids = (xs) => xs.map((x) => x.track.id)
  const tail = [S1, S2, S3, S4]
  const atS1 = { key: 'S1', index: 0, tail: true }
  const failed = new Set(['S2', 'S3', 'S4'])
  assert.deepEqual(ids(tailUpcoming(tail, atS1, 'S1', 10, failed)), [])
  assert.deepEqual(ids(tailUpcoming(tail, atS1, 'S1', 10)), ['S2', 'S3', 'S4'])
  const seedIn = (skipKeys) =>
    tailSeed({ list: [A], cursor: atS1, currentId: 'S1', shuffle: false, repeat: 'off', tail, skipKeys })
  assert.equal(seedIn(undefined), null)
  // Every later row failed: seeded by the last row that can play (S1).
  assert.equal(seedIn(failed), 'S1')
  // Two failed, two playable ahead: still due (two or fewer left).
  assert.equal(seedIn(new Set(['S2', 'S3'])), 'S4')
}

// 23. Whether similar tracks will still come (Up next's promise).
{
  const S1 = { id: 'S1' }
  const base = {
    list: [A, B, C, D],
    cursor: cur('A', 0),
    currentId: 'A',
    shuffle: false,
    repeat: 'off',
    tail: [],
    enabled: true,
    online: true,
    exhausted: false,
    fetching: false,
    tried: new Set()
  }
  const coming = (extra) => tailComing({ ...base, ...extra })
  // Early in the list: a batch will come near the end.
  assert.equal(coming({}), true)
  // Off, offline, repeat or a failed fetch: nothing comes.
  assert.equal(coming({ enabled: false }), false)
  assert.equal(coming({ online: false }), false)
  assert.equal(coming({ repeat: 'all' }), false)
  assert.equal(coming({ exhausted: true }), false)
  // A running fetch counts even offline.
  assert.equal(coming({ online: false, fetching: true }), true)
  // Last row, its seed not asked yet / already asked.
  const last = { cursor: cur('D', 3), currentId: 'D' }
  assert.equal(coming(last), true)
  assert.equal(coming({ ...last, tried: new Set(['D']) }), false)
  // An invalid seed id can't be fetched.
  assert.equal(coming({ ...last, isValidId: () => false }), false)
  // In the list with a batch already there whose rows all failed: no more.
  assert.equal(coming({ tail: [S1], skipKeys: new Set(['S1']) }), false)
  // In the tail with nothing playable left and the seed already asked.
  const inTail = { cursor: { key: 'S1', index: 0, tail: true }, currentId: 'S1', tail: [S1] }
  assert.equal(coming(inTail), true)
  assert.equal(coming({ ...inTail, tried: new Set(['S1']) }), false)
}

// 24. Shuffle rounds with repeat 'all' end once every row that can play
// (not failed, not unavailable) has played.
{
  const U = { id: 'U', unavailable: true }
  const list = [A, B, C, U]
  assert.equal(shuffleRoundDone(list, new Set(['A', 'B'])), false)
  assert.equal(shuffleRoundDone(list, new Set(['A', 'B', 'C'])), true)
  // C failed: the round is done without it.
  assert.equal(shuffleRoundDone(list, new Set(['A', 'B']), new Set(['C'])), true)
}

// 25. Shuffle without a played set (similar tracks off) keeps the old
// endless random order: it never ends by itself.
{
  const list = [A, B, C]
  const p = pickNext({
    list,
    cursor: cur('C', 2),
    currentId: 'C',
    queue: [],
    shuffle: true,
    repeat: 'off',
    random: () => 0
  })
  assert.equal(p.source, 'list')
  assert.equal(p.track, A)
}

// 26. A tail track picked without an explicit cursor (Retry after a failure)
// gets a tail cursor, so its end continues the tail.
{
  const S1 = { id: 'S1' }
  const S2 = { id: 'S2' }
  const c = cursorForAny([A, B], [S1, S2], S1)
  assert.deepEqual(c, { key: 'S1', index: 0, tail: true })
  const p = pickNext({ list: [A, B], cursor: c, currentId: 'S1', queue: [], shuffle: false, repeat: 'off', tail: [S1, S2] })
  assert.equal(p.source, 'tail')
  assert.equal(p.track, S2)
}

// 27. The tail is dropped and fetched anew under a tail cursor (the setting
// toggled off and on, a list reset while a similar track plays): the cursor
// row is gone, so the new batch plays from its first row and is listed whole.
{
  const N = ['N0', 'N1', 'N2', 'N3', 'N4'].map((id) => ({ id }))
  const old = { key: 'T7', index: 7, tail: true }
  const p = pickNext({ list: [A, B], cursor: old, currentId: 'T7', queue: [], shuffle: false, repeat: 'off', tail: N })
  assert.equal(p.source, 'tail')
  assert.equal(p.track.id, 'N0')
  assert.deepEqual(p.cursor, { key: 'N0', index: 0, tail: true })
  assert.deepEqual(
    tailUpcoming(N, old, 'T7', 10).map((x) => x.track.id),
    ['N0', 'N1', 'N2', 'N3', 'N4']
  )
  // Not due yet: five new rows are ahead.
  assert.equal(
    tailSeed({ list: [A, B], cursor: old, currentId: 'T7', shuffle: false, repeat: 'off', tail: N }),
    null
  )
  // Prev from there goes back into the list.
  assert.equal(pickPrevInList([A, B], old, 'T7', undefined, N).track, B)
  // A cursor re-keyed to the playing track with an empty tail waits for a
  // batch: nothing next yet, and a seed from the playing track is due.
  const rekeyed = { key: 'T7', index: 0, tail: true }
  assert.equal(
    pickNext({ list: [A, B], cursor: rekeyed, currentId: 'T7', queue: [], shuffle: false, repeat: 'off', tail: [] }),
    null
  )
  assert.equal(
    tailSeed({ list: [A, B], cursor: rekeyed, currentId: 'T7', shuffle: false, repeat: 'off', tail: [] }),
    'T7'
  )
}

// 28. Shuffle with repeat 'off' when no similar tracks can follow: after
// one pass it keeps drawing random rows (the pre-1.10 behaviour) instead
// of stopping. With a tail, the tail still wins.
{
  const list = [A, B, C]
  const all = new Set(['A', 'B', 'C'])
  const sh = (extra) =>
    pickNext({
      list,
      cursor: cur('A', 0),
      currentId: 'A',
      queue: [],
      shuffle: true,
      repeat: 'off',
      random: () => 0,
      played: all,
      ...extra
    })
  assert.equal(sh({}), null)
  const p = sh({ endless: true })
  assert.equal(p.source, 'list')
  assert.equal(p.track, B)
  const S1 = { id: 'S1' }
  assert.equal(sh({ endless: true, tail: [S1] }).track, S1)
  // Rows left in the round still come first.
  assert.equal(sh({ endless: true, played: new Set(['A', 'B']) }).track, C)
  // A one-row list has nothing else to draw.
  assert.equal(
    pickNext({ list: [A], cursor: cur('A', 0), currentId: 'A', queue: [], shuffle: true, repeat: 'off', played: new Set(['A']), endless: true }),
    null
  )
}

console.log('playback-order: all tests passed')
