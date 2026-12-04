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
  makePlayId,
  settleOutgoing,
  notePlayProgress
} from '../src/renderer/src/lib/play-count.ts'

const ID = 'dQw4w9WgXcQ'

// Feeds timeupdates every `step` seconds from `from` to `to`; returns the
// times at which the play counted.
function play(s, from, to, { step = 0.25, paused = false, duration = 200 } = {}) {
  const hits = []
  for (let t = from; t <= to + 1e-9; t += step) {
    const r = notePlayProgress(s, Math.round(t * 1000) / 1000, paused, duration)
    if (r) hits.push({ t, id: r.videoId, playId: r.playId })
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

// ---- play ids: one per play, new on every beginPlay ----
{
  assert.match(makePlayId(), /^[A-Za-z0-9_-]{16}$/)
  assert.equal(makePlayId((n) => new Uint8Array(n).fill(0)), 'AAAAAAAAAAAAAAAA')
  const s = createPlayCount()
  beginPlay(s, ID)
  const first = play(s, 0, 31)
  assert.equal(first.length, 1)
  assert.equal(first[0].playId, s.playId)
  assert.match(first[0].playId, /^[A-Za-z0-9_-]{16}$/)
  beginPlay(s, ID) // repeat-one loop
  const second = play(s, 0, 31)
  assert.equal(second.length, 1)
  assert.notEqual(second[0].playId, first[0].playId)
  beginPlay(s, '__unavail__xyz')
  assert.equal(s.playId, '')
}

// ---- Play after a natural end (beginPlay from the ended track) ----
{
  const s = createPlayCount()
  beginPlay(s, ID)
  assert.equal(play(s, 0, 200).length, 1)
  // Ended; Play restarts from 0:00 and the app starts a new play.
  beginPlay(s, ID)
  assert.equal(play(s, 0, 31).length, 1)
}

// ---- restored session: at or past the threshold, not counted again ----
{
  const s = createPlayCount()
  beginPlay(s, ID, 180)
  assert.equal(play(s, 180, 200).length, 0)
  // Exactly at the threshold also counts as already reported.
  beginPlay(s, ID, 30)
  assert.equal(play(s, 30, 100).length, 0)
  // A seek back in the restored play does not count it either.
  notePlayProgress(s, 0, false, 200)
  assert.equal(play(s, 0.25, 60).length, 0)
  // Short track: 25 s into a 40 s track is past its 20 s threshold.
  beginPlay(s, ID, 25)
  assert.equal(play(s, 25, 40, { duration: 40 }).length, 0)
}

// ---- restored session below the threshold: continues from there ----
{
  const s = createPlayCount()
  beginPlay(s, ID, 20)
  // The seek to the restored position is the first update.
  const hits = play(s, 20, 40)
  assert.equal(hits.length, 1)
  assert.ok(Math.abs(hits[0].t - 30) < 0.3, `counted at ${hits[0].t}`)
  // A normal beginPlay afterwards starts from zero again.
  beginPlay(s, ID)
  assert.equal(play(s, 0, 29.5).length, 0)
}

// ---- restored position learned before the duration ----
{
  const s = createPlayCount()
  beginPlay(s, ID, 45)
  // Duration unknown on the first updates: nothing decided, nothing counted.
  assert.equal(play(s, 45, 46, { duration: NaN }).length, 0)
  assert.equal(play(s, 46.25, 60).length, 0)
}

// ---- restored below 30 s with the duration unknown: waits for it ----
{
  // A long track: nothing before 30 s played, counts once the duration is
  // known.
  const s = createPlayCount()
  beginPlay(s, ID, 25)
  assert.equal(play(s, 25, 29.5, { duration: NaN }).length, 0)
  const hits = play(s, 29.75, 33, { duration: 200 })
  assert.equal(hits.length, 1)
  // A 40 s track: 25 s was past its 20 s threshold, already counted.
  const t = createPlayCount()
  beginPlay(t, ID, 25)
  assert.equal(play(t, 25, 27, { duration: NaN }).length, 0)
  assert.equal(play(t, 27.25, 40, { duration: 40 }).length, 0)
}

// ---- restored below 30 s, the duration never becomes finite ----
for (const duration of [NaN, Infinity]) {
  // 30 s played settles the play anyway (no threshold is higher).
  const s = createPlayCount()
  beginPlay(s, ID, 25)
  const hits = play(s, 25, 40, { duration })
  assert.equal(hits.length, 1, `duration ${duration}`)
  assert.ok(Math.abs(hits[0].t - 30.25) < 0.3, `counted at ${hits[0].t}`)
  assert.equal(s.resumedFrom, 0)
  assert.equal(play(s, 40.25, 80, { duration }).length, 0)
}

// ---- crossfade: short track settles by the span before the fade ----
{
  // 24 s track, 12 s fade: the fade starts at 12 s, threshold 12 s, needed
  // min(12, 0.9 * 12) = 10.8 s, less one 0.3 s step of slack = 10.5 s.
  const s = createPlayCount()
  beginPlay(s, ID)
  assert.equal(play(s, 0, 10.25, { duration: 24 }).length, 0)
  assert.equal(settleOutgoing(s, 24, 12), null)
  play(s, 10.5, 11, { duration: 24 })
  const done = settleOutgoing(s, 24, 12)
  assert.deepEqual(done, { videoId: ID, playId: s.playId })
  // Once only.
  assert.equal(settleOutgoing(s, 24, 12), null)
  assert.equal(play(s, 11.25, 24, { duration: 24 }).length, 0)
}
{
  // A very short span: 14 s track, 12 s fade, span 2 s, share 1.8 s. The
  // first timeupdate step is never counted, so ~1.75 s played at the fade
  // still counts (one step of slack).
  const s = createPlayCount()
  beginPlay(s, ID)
  play(s, 0.25, 2, { duration: 14 })
  assert.ok(s.played < 1.8, `played ${s.played}`)
  assert.deepEqual(settleOutgoing(s, 14, 12), { videoId: ID, playId: s.playId })
  // Too little played even with the slack.
  const t = createPlayCount()
  beginPlay(t, ID)
  play(t, 0, 1, { duration: 14 })
  assert.equal(settleOutgoing(t, 14, 12), null)
}
{
  // Long track: the normal 30 s threshold applies, the fade changes nothing.
  const s = createPlayCount()
  beginPlay(s, ID)
  play(s, 0, 20)
  assert.equal(settleOutgoing(s, 200, 12), null)
  // Already counted by timeupdate: nothing more.
  play(s, 20.25, 31)
  assert.equal(settleOutgoing(s, 200, 12), null)
  // No fade, no duration, no track: nothing.
  const t = createPlayCount()
  beginPlay(t, ID)
  play(t, 0, 10, { duration: 40 })
  assert.equal(settleOutgoing(t, NaN, 12), null)
  assert.equal(settleOutgoing(t, 12, 12), null)
  beginPlay(t, null)
  assert.equal(settleOutgoing(t, 20, 5), null)
}

console.log('test-play-count: ok')
