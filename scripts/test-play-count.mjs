// Tests for src/renderer/src/lib/play-count.ts (when a play counts for
// YouTube Music history). Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-play-count.mjs
import assert from 'node:assert/strict'
import {
  COUNT_SECONDS,
  beginPlay,
  countThreshold,
  createPlayCount,
  isReportableId,
  notePlayProgress
} from '../src/renderer/src/lib/play-count.ts'

const ID = 'dQw4w9WgXcQ'

// Feeds timeupdates every `step` seconds from `from` to `to`; returns the
// times at which the play counted.
function play(s, from, to, { step = 0.25, paused = false, duration = 200 } = {}) {
  const hits = []
  for (let t = from; t <= to + 1e-9; t += step) {
    const r = notePlayProgress(s, Math.round(t * 1000) / 1000, paused, duration)
    if (r) hits.push({ t, id: r })
  }
  return hits
}

// ---- threshold ----
assert.equal(countThreshold(200), COUNT_SECONDS)
assert.equal(countThreshold(60), 30)
assert.equal(countThreshold(59), 29.5)
assert.equal(countThreshold(40), 20)
assert.equal(countThreshold(0), 30)
assert.equal(countThreshold(NaN), 30)
assert.equal(countThreshold(Infinity), 30)

// ---- ids ----
assert.equal(isReportableId(ID), true)
assert.equal(isReportableId('__unavail__abc'), false)
assert.equal(isReportableId(''), false)
assert.equal(isReportableId(null), false)
assert.equal(isReportableId('abc'), false)

// ---- 30 s of playback counts once ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  const hits = play(s, 0, 60)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].id, ID)
  assert.ok(Math.abs(hits[0].t - 30) < 0.3, `counted at ${hits[0].t}`)
}

// ---- not before 30 s ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  assert.equal(play(s, 0, 29.5).length, 0)
}

// ---- seeking forward adds nothing ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  assert.equal(play(s, 0, 10).length, 0)
  // Jump to 150 s: no credit for the skipped part.
  assert.equal(notePlayProgress(s, 150, false, 200), null)
  assert.equal(play(s, 150, 169).length, 0)
  const hits = play(s, 169.25, 175)
  assert.equal(hits.length, 1)
  assert.ok(hits[0].t >= 170 - 0.3 && hits[0].t <= 170.3, `counted at ${hits[0].t}`)
}

// ---- a seek back neither resets nor counts again ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  assert.equal(play(s, 0, 20).length, 0)
  notePlayProgress(s, 2, false, 200) // seek back
  const hits = play(s, 2.25, 15)
  assert.equal(hits.length, 1) // 20 + ~10 more
  // Seek back after counting: no second count.
  notePlayProgress(s, 0, false, 200)
  assert.equal(play(s, 0.25, 100).length, 0)
}

// ---- paused time does not count ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  play(s, 0, 20)
  // Paused updates (seek while paused) move the clock but add nothing.
  assert.equal(play(s, 20.25, 40, { paused: true }).length, 0)
  assert.equal(play(s, 40.25, 49.5).length, 0)
  assert.equal(play(s, 49.75, 51).length, 1)
}

// ---- a replay (beginPlay) counts again ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  assert.equal(play(s, 0, 40).length, 1)
  beginPlay(s, ID) // repeat-one loop / replay from start
  assert.equal(play(s, 0, 40).length, 1)
}

// ---- short track: half its duration ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  const hits = play(s, 0, 40, { duration: 40 })
  assert.equal(hits.length, 1)
  assert.ok(Math.abs(hits[0].t - 20) < 0.3, `counted at ${hits[0].t}`)
}

// ---- duration unknown at first, then learned ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  assert.equal(play(s, 0, 15, { duration: NaN }).length, 0)
  // Now known as 40 s: 20 s needed, 15 already played.
  const hits = play(s, 15.25, 30, { duration: 40 })
  assert.equal(hits.length, 1)
  assert.ok(Math.abs(hits[0].t - 20) < 0.3)
}

// ---- unavailable / no track: never counts ----
{
  const s = createPlayCount()
  beginPlay(s, '__unavail__xyz')
  assert.equal(play(s, 0, 100).length, 0)
  beginPlay(s, null)
  assert.equal(play(s, 0, 100).length, 0)
  // Before any beginPlay.
  const fresh = createPlayCount()
  assert.equal(play(fresh, 0, 100).length, 0)
}

// ---- a new track resets progress ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  play(s, 0, 25)
  beginPlay(s, 'abcdefghijk')
  const hits = play(s, 0, 31)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].id, 'abcdefghijk')
  assert.ok(hits[0].t >= 29.7)
}

// ---- a reload jump (0 then back to the position) adds nothing ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  play(s, 100, 110)
  notePlayProgress(s, 0, false, 200)
  notePlayProgress(s, 110, false, 200)
  assert.equal(play(s, 110.25, 129).length, 0)
  assert.equal(play(s, 129.25, 131).length, 1)
}

// ---- non-finite time is ignored ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  assert.equal(notePlayProgress(s, NaN, false, 200), null)
  assert.equal(play(s, 0, 31).length, 1)
}

console.log('test-play-count: ok')
