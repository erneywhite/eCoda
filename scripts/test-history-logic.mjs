// Tests for src/main/history-logic.ts (YouTube Music history reporting).
// Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-history-logic.mjs
import assert from 'node:assert/strict'
import {
  FLUSH_MAX_CONSECUTIVE_FAILURES,
  MAX_ATTEMPTS,
  QUEUE_CAP,
  QUEUE_MAX_AGE_MS,
  ACCOUNT_RECHECK_INTERVAL_MS,
  accountRecheckDue,
  buildPlaybackPingUrl,
  enqueuePlay,
  accountVerdict,
  failureAction,
  flushFailure,
  historyTopIds,
  isPlayId,
  makeCpn,
  parseQueue,
  pruneQueue,
  readPlayerTracking,
  removeQueued,
  runOnFreshPin,
  setAttempts
} from '../src/main/history-logic.ts'

const ID = 'dQw4w9WgXcQ'
const ID2 = 'abcdefghijk'

// ---- cpn ----
{
  for (let i = 0; i < 200; i++) {
    const c = makeCpn()
    assert.equal(c.length, 16)
    assert.match(c, /^[A-Za-z0-9_-]{16}$/)
  }
  // Deterministic bytes map through `& 63`.
  const fixed = makeCpn((n) => new Uint8Array(n).fill(0))
  assert.equal(fixed, 'AAAAAAAAAAAAAAAA')
  const high = makeCpn((n) => new Uint8Array(n).fill(255))
  assert.equal(high, '________________')
  const wrap = makeCpn((n) => new Uint8Array(n).fill(64 + 26))
  assert.equal(wrap, 'aaaaaaaaaaaaaaaa')
  assert.notEqual(makeCpn(), makeCpn())
}

// ---- /player tracking ----
{
  const base = 'https://s.youtube.com/api/stats/playback?cl=1&docid=' + ID + '&ei=xyz&len=200'
  assert.deepEqual(
    readPlayerTracking({
      playabilityStatus: { status: 'OK' },
      playbackTracking: { videostatsPlaybackUrl: { baseUrl: base } }
    }),
    { kind: 'ok', baseUrl: base }
  )
  // Tracking present even when playback itself needs a PO token.
  assert.equal(
    readPlayerTracking({
      playabilityStatus: { status: 'LOGIN_REQUIRED' },
      playbackTracking: { videostatsPlaybackUrl: { baseUrl: base } }
    }).kind,
    'ok'
  )
  assert.deepEqual(readPlayerTracking({ playabilityStatus: { status: 'ERROR' } }), {
    kind: 'unavailable',
    status: 'ERROR'
  })
  assert.equal(readPlayerTracking({ playabilityStatus: { status: 'UNPLAYABLE' } }).kind, 'unavailable')
  assert.deepEqual(readPlayerTracking({ playabilityStatus: { status: 'LOGIN_REQUIRED' } }), {
    kind: 'missing',
    status: 'LOGIN_REQUIRED'
  })
  assert.deepEqual(readPlayerTracking(null), { kind: 'missing', status: '' })
  assert.equal(
    readPlayerTracking({ playbackTracking: { videostatsPlaybackUrl: { baseUrl: 'http://s.youtube.com/x' } } }).kind,
    'missing'
  )
}

// ---- ping URL ----
{
  const base = 'https://s.youtube.com/api/stats/playback?cl=123&docid=' + ID + '&ei=EI&len=212.5&of=OF&vm=VM'
  const cpn = 'ABCDEFGHIJKLMNOP'
  const u = new URL(buildPlaybackPingUrl(base, cpn, 0))
  assert.equal(u.origin, 'https://music.youtube.com')
  assert.equal(u.pathname, '/api/stats/playback')
  // The baseUrl's own query stays.
  assert.equal(u.searchParams.get('cl'), '123')
  assert.equal(u.searchParams.get('docid'), ID)
  assert.equal(u.searchParams.get('ei'), 'EI')
  assert.equal(u.searchParams.get('len'), '212.5')
  assert.equal(u.searchParams.get('of'), 'OF')
  assert.equal(u.searchParams.get('vm'), 'VM')
  assert.equal(u.searchParams.get('ver'), '2')
  assert.equal(u.searchParams.get('c'), 'WEB_REMIX')
  assert.equal(u.searchParams.get('cpn'), cpn)
  assert.equal(u.searchParams.has('authuser'), false)

  const orig = new URL(buildPlaybackPingUrl(base, cpn, 0, 'original'))
  assert.equal(orig.origin, 'https://s.youtube.com')
  assert.equal(orig.searchParams.get('cpn'), cpn)

  // Non-default account: authuser added.
  const a2 = new URL(buildPlaybackPingUrl(base, cpn, 2))
  assert.equal(a2.searchParams.get('authuser'), '2')
  const a2o = new URL(buildPlaybackPingUrl(base, cpn, 2, 'original'))
  assert.equal(a2o.searchParams.get('authuser'), '2')
  // An authuser YouTube already put in the URL is kept as is.
  const pre = new URL(buildPlaybackPingUrl(base + '&authuser=1', cpn, 3))
  assert.deepEqual(pre.searchParams.getAll('authuser'), ['1'])
  // Bad index values: treated as 0.
  assert.equal(new URL(buildPlaybackPingUrl(base, cpn, -1)).searchParams.has('authuser'), false)
  assert.equal(new URL(buildPlaybackPingUrl(base, cpn, 1.5)).searchParams.has('authuser'), false)
  // Existing ver / c / cpn are overwritten, not duplicated.
  const dup = new URL(buildPlaybackPingUrl(base + '&ver=1&c=WEB&cpn=old', cpn, 0))
  assert.deepEqual(dup.searchParams.getAll('ver'), ['2'])
  assert.deepEqual(dup.searchParams.getAll('c'), ['WEB_REMIX'])
  assert.deepEqual(dup.searchParams.getAll('cpn'), [cpn])
  // www and music hosts are accepted too.
  assert.ok(buildPlaybackPingUrl('https://www.youtube.com/api/stats/playback?a=1', cpn, 0))
  assert.ok(buildPlaybackPingUrl('https://music.youtube.com/api/stats/playback?a=1', cpn, 0))
  // Anything else is refused.
  assert.equal(buildPlaybackPingUrl('http://s.youtube.com/api/stats/playback', cpn, 0), null)
  assert.equal(buildPlaybackPingUrl('https://evil.example/api/stats/playback', cpn, 0), null)
  assert.equal(buildPlaybackPingUrl('https://youtube.com.evil.example/api/stats/playback', cpn, 0), null)
  assert.equal(buildPlaybackPingUrl('https://s.youtube.com/watch?v=x', cpn, 0), null)
  assert.equal(buildPlaybackPingUrl('not a url', cpn, 0), null)
}

// ---- failure handling ----
{
  for (const c of [
    'network',
    'timeout',
    'auth',
    'rate-limited',
    'http',
    'account-changed',
    'session-refreshed',
    // Not entry-specific: an unclassified proxy page failure must not wipe
    // the queue.
    'unknown',
    'resolve',
    'not-connected'
  ]) {
    assert.equal(failureAction(c), 'keep', c)
  }
  for (const c of ['invalid', 'unavailable']) {
    assert.equal(failureAction(c), 'drop', c)
  }
  // 'unknown' behaves like auth/http: before the session is proven it stops
  // the flush uncharged; once proven it costs an attempt.
  assert.deepEqual(flushFailure('unknown', 0, 0, false), { entry: 'keep', attempts: 0, stop: true, charged: false })
  assert.deepEqual(flushFailure('unknown', 1, 0, true), { entry: 'keep', attempts: 2, stop: false, charged: true })
  assert.equal(flushFailure('unknown', MAX_ATTEMPTS - 1, 0, true).entry, 'drop')

  // Network-wide failures: stop, entry kept, no attempt charged.
  for (const c of ['network', 'timeout', 'rate-limited', 'account-changed', 'session-refreshed']) {
    for (const proven of [false, true]) {
      assert.deepEqual(flushFailure(c, 2, 0, proven), { entry: 'keep', attempts: 2, stop: true, charged: false }, c)
    }
  }
  // The video itself is wrong: dropped, the flush goes on.
  for (const proven of [false, true]) {
    assert.deepEqual(flushFailure('unavailable', 0, 0, proven), {
      entry: 'drop',
      attempts: 0,
      stop: false,
      charged: false
    })
  }
  // auth / http before the session is proven in this flush: may be the
  // session, so the flush stops and nothing is charged.
  for (const c of ['auth', 'http']) {
    assert.deepEqual(flushFailure(c, 3, 0, false), { entry: 'keep', attempts: 3, stop: true, charged: false }, c)
    assert.deepEqual(flushFailure(c, MAX_ATTEMPTS - 1, 0, false), {
      entry: 'keep',
      attempts: MAX_ATTEMPTS - 1,
      stop: true,
      charged: false
    })
  }
  // Session proven: tied to the entry, one attempt more, the flush goes on.
  assert.deepEqual(flushFailure('auth', 0, 0, true), { entry: 'keep', attempts: 1, stop: false, charged: true })
  assert.deepEqual(flushFailure('http', 3, 0, true), { entry: 'keep', attempts: 4, stop: false, charged: true })
  // The last attempt drops it.
  assert.deepEqual(flushFailure('http', MAX_ATTEMPTS - 1, 0, true), {
    entry: 'drop',
    attempts: MAX_ATTEMPTS,
    stop: false,
    charged: true
  })
  // Several in a row: the session is the problem, the flush stops.
  assert.equal(flushFailure('auth', 0, FLUSH_MAX_CONSECUTIVE_FAILURES - 2, true).stop, false)
  assert.equal(flushFailure('auth', 0, FLUSH_MAX_CONSECUTIVE_FAILURES - 1, true).stop, true)
}

// ---- a flush simulation: an entry that never works doesn't block ----
{
  const now = 1_800_000_000_000
  // Mirrors history.ts doFlush over the pure helpers.
  // `proven`: the flush starts with the session already proven (a live
  // report just went out: the 'after-report' flush).
  function flushOnce(q, send, proven = false) {
    let consecutive = 0
    const sent = []
    for (const entry of [...q]) {
      const code = send(entry)
      if (code === 'ok') {
        sent.push(entry.videoId)
        consecutive = 0
        q = removeQueued(q, entry.playId)
        continue
      }
      const f = flushFailure(code, entry.attempts, consecutive, proven || sent.length > 0)
      if (f.entry === 'drop') q = removeQueued(q, entry.playId)
      else if (f.attempts !== entry.attempts) q = setAttempts(q, entry.playId, f.attempts)
      consecutive = f.charged ? consecutive + 1 : 0
      if (f.stop) break
    }
    return { q, sent }
  }
  const BAD = 'badbadbad00'
  // BAD always gets LOGIN_REQUIRED (auth).
  const send = (e) => (e.videoId === BAD ? 'auth' : 'ok')

  // Behind a sent entry: charged, the flush goes on.
  let q = enqueuePlay([], ID, now, 'play-good-0')
  q = enqueuePlay(q, BAD, now + 1, 'play-bad-1')
  q = enqueuePlay(q, ID2, now + 2, 'play-good-2')
  let r = flushOnce(q, send)
  assert.deepEqual(r.sent, [ID, ID2])
  assert.deepEqual(
    r.q.map((e) => [e.videoId, e.attempts]),
    [[BAD, 1]]
  )

  // First in the queue: a flush with nothing sent yet can't tell it from a
  // broken session, so it stops uncharged.
  q = enqueuePlay([], BAD, now, 'play-bad-1')
  q = enqueuePlay(q, ID, now + 1, 'play-good-1')
  q = enqueuePlay(q, ID2, now + 2, 'play-good-2')
  r = flushOnce(q, send)
  assert.deepEqual(r.sent, [])
  assert.deepEqual(
    r.q.map((e) => e.attempts),
    [0, 0, 0]
  )
  // A flush right after a live report (session proven): charged, the rest
  // goes out.
  r = flushOnce(q, send, true)
  assert.deepEqual(r.sent, [ID, ID2])
  assert.deepEqual(
    r.q.map((e) => [e.videoId, e.attempts]),
    [[BAD, 1]]
  )
  // Later proven flushes keep charging it until it is dropped.
  for (let i = 2; i < MAX_ATTEMPTS; i++) {
    r = flushOnce(r.q, send, true)
    assert.equal(r.q.length, 1)
    assert.equal(r.q[0].attempts, i)
  }
  r = flushOnce(r.q, send, true)
  assert.deepEqual(r.q, [])

  // Offline: nothing is charged, the flush stops at the first entry.
  q = enqueuePlay([], ID, now, 'play-a-0001')
  q = enqueuePlay(q, ID2, now + 1, 'play-b-0001')
  r = flushOnce(q, () => 'network')
  assert.deepEqual(r.sent, [])
  assert.deepEqual(
    r.q.map((e) => e.attempts),
    [0, 0]
  )

  // A broken session the refresh can't heal (every entry auth or http):
  // the flush stops at the first entry, nothing is charged, so repeated
  // flushes never drop plays while the session is broken.
  for (const code of ['auth', 'http']) {
    q = []
    for (let i = 0; i < 6; i++) q = enqueuePlay(q, ID, now + i, `play-auth-${i}`)
    for (let i = 0; i < MAX_ATTEMPTS * 3; i++) {
      r = flushOnce(q, () => code)
      q = r.q
    }
    assert.deepEqual(
      q.map((e) => e.attempts),
      [0, 0, 0, 0, 0, 0],
      code
    )
  }

  // The session breaks after one entry went out: charged failures in a row
  // stop the flush after FLUSH_MAX_CONSECUTIVE_FAILURES, entries behind are
  // not charged.
  q = []
  for (let i = 0; i < 7; i++) q = enqueuePlay(q, ID, now + i, `play-auth-${i}`)
  let calls = 0
  r = flushOnce(q, () => (calls++ === 0 ? 'ok' : 'auth'))
  assert.equal(r.sent.length, 1)
  assert.deepEqual(
    r.q.map((e) => e.attempts),
    [1, 1, 1, 0, 0, 0]
  )
}

// ---- a report starts over on a fresh pin ----
{
  // Pages handed out in order; each run gets its own, every one released.
  function harness(outcomes) {
    const st = { pins: 0, released: [], runs: [] }
    const pin = async () => {
      const n = ++st.pins
      return { n, release: () => st.released.push(n) }
    }
    const run = async (p, brokenRetried) => {
      st.runs.push([p.n, brokenRetried])
      const o = outcomes.shift()
      if (o === 'ok') return `sent on ${p.n}`
      throw Object.assign(new Error(o), { kind: o })
    }
    const classify = (e) => (e.kind === 'broken' || e.kind === 'refreshed' ? e.kind : 'other')
    return { st, go: () => runOnFreshPin(pin, run, classify) }
  }

  // Works the first time: one pin, released.
  let h = harness(['ok'])
  assert.equal(await h.go(), 'sent on 1')
  assert.deepEqual(h.st.released, [1])

  // Broken page: rerun once on a fresh pin, told that a page was broken.
  h = harness(['broken', 'ok'])
  assert.equal(await h.go(), 'sent on 2')
  assert.deepEqual(h.st.runs, [
    [1, false],
    [2, true]
  ])
  assert.deepEqual(h.st.released, [1, 2])

  // A second broken page is not rerun (in real use it is an auth error).
  h = harness(['broken', 'broken'])
  await assert.rejects(h.go(), /broken/)
  assert.equal(h.st.pins, 2)
  assert.deepEqual(h.st.released, [1, 2])

  // Session refreshed mid-call: rerun once on a fresh pin, never in place.
  h = harness(['refreshed', 'ok'])
  assert.equal(await h.go(), 'sent on 2')
  h = harness(['refreshed', 'refreshed'])
  await assert.rejects(h.go(), /refreshed/)
  assert.equal(h.st.pins, 2)
  assert.deepEqual(h.st.released, [1, 2])

  // Both, once each: at most three runs.
  h = harness(['broken', 'refreshed', 'ok'])
  assert.equal(await h.go(), 'sent on 3')
  assert.deepEqual(h.st.runs, [
    [1, false],
    [2, true],
    [3, true]
  ])

  // Anything else fails at once.
  h = harness(['auth', 'ok'])
  await assert.rejects(h.go(), /auth/)
  assert.equal(h.st.pins, 1)
  assert.deepEqual(h.st.released, [1])
}

// ---- queue ----
{
  const now = 1_800_000_000_000
  assert.equal(isPlayId('abcdefgh'), true)
  assert.equal(isPlayId('A_b-0123456789xyz'), true)
  assert.equal(isPlayId('short'), false)
  assert.equal(isPlayId('has space1'), false)
  assert.equal(isPlayId('x'.repeat(65)), false)
  assert.equal(isPlayId(12345678), false)

  assert.deepEqual(parseQueue(null), [])
  assert.deepEqual(parseQueue('x'), [])
  assert.deepEqual(
    parseQueue([
      { videoId: ID, at: now, playId: 'play-0000001', attempts: 2 },
      { videoId: 'bad', at: now },
      { videoId: ID2, at: 'x' },
      null,
      { videoId: ID2, at: now + 1, extra: 1, playId: 'no', attempts: -1 }
    ]),
    [
      { videoId: ID, at: now, playId: 'play-0000001', attempts: 2 },
      // Missing / invalid play id: made from track and time.
      { videoId: ID2, at: now + 1, playId: `${ID2}-${now + 1}`, attempts: 0 }
    ]
  )
  assert.deepEqual(parseQueue({ entries: [{ videoId: ID, at: now }] }), [
    { videoId: ID, at: now, playId: `${ID}-${now}`, attempts: 0 }
  ])

  const e = (videoId, at, playId = `${videoId}-${at}`) => ({ videoId, at, playId, attempts: 0 })

  // Older than 7 days: dropped. Sorted oldest first.
  const pruned = pruneQueue([e(ID2, now - 1000), e(ID, now - QUEUE_MAX_AGE_MS - 1), e(ID, now - 5000)], now)
  assert.deepEqual(pruned, [e(ID, now - 5000), e(ID2, now - 1000)])
  // Exactly 7 days old still stays.
  assert.equal(pruneQueue([e(ID, now - QUEUE_MAX_AGE_MS)], now).length, 1)

  // Cap: the newest QUEUE_CAP stay.
  const many = Array.from({ length: QUEUE_CAP + 50 }, (_, i) => e(ID, now - (QUEUE_CAP + 50 - i) * 1000))
  const capped = pruneQueue(many, now)
  assert.equal(capped.length, QUEUE_CAP)
  assert.equal(capped[0].at, many[50].at)
  assert.equal(capped.at(-1).at, many.at(-1).at)

  // Dedupe: only the same play id. Repeat-one loops of one track, seconds
  // apart, are all kept.
  let q = enqueuePlay([], ID, now, 'play-loop-1')
  q = enqueuePlay(q, ID, now + 5, 'play-loop-1')
  assert.equal(q.length, 1)
  q = enqueuePlay(q, ID, now + 40_000, 'play-loop-2')
  q = enqueuePlay(q, ID, now + 80_000, 'play-loop-3')
  assert.equal(q.length, 3)
  q = enqueuePlay(q, ID2, now + 10, 'play-other')
  assert.equal(q.length, 4)
  // Enqueue prunes too: an old entry goes when a new one comes.
  const old = [e(ID2, now - QUEUE_MAX_AGE_MS - 10)]
  assert.deepEqual(enqueuePlay(old, ID, now, 'play-new-1'), [e(ID, now, 'play-new-1')])
  // Input is not mutated.
  const frozen = Object.freeze([e(ID, now)])
  assert.equal(enqueuePlay(frozen, ID2, now, 'play-frozen').length, 2)
  assert.equal(removeQueued(frozen, `${ID}-${now}`).length, 0)
  assert.equal(setAttempts(frozen, `${ID}-${now}`, 3)[0].attempts, 3)
  assert.equal(frozen[0].attempts, 0)
  // Cap holds through enqueue.
  let big = []
  for (let i = 0; i < QUEUE_CAP + 10; i++) big = enqueuePlay(big, i % 2 ? ID : ID2, now + i * 1000, `play-big-${i}`)
  assert.equal(big.length, QUEUE_CAP)
}


// ---- FEmusic_history probe parser ----
{
  const row = (id, viaPlaylistItem = true) => ({
    musicResponsiveListItemRenderer: {
      overlay: {
        musicItemThumbnailOverlayRenderer: {
          content: { musicPlayButtonRenderer: { playNavigationEndpoint: { watchEndpoint: { videoId: id } } } }
        }
      },
      ...(viaPlaylistItem ? { playlistItemData: { videoId: id } } : {})
    }
  })
  const resp = {
    contents: {
      singleColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    { musicShelfRenderer: { title: 'Today', contents: [row(ID), row(ID2, false), row(ID)] } },
                    {
                      musicShelfRenderer: {
                        title: 'Yesterday',
                        contents: ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'].map((x) => row(x))
                      }
                    }
                  ]
                }
              }
            }
          }
        ]
      }
    }
  }
  assert.deepEqual(historyTopIds(resp), [ID, ID2, ID, 'aaaaaaaaaaa', 'bbbbbbbbbbb'])
  assert.deepEqual(historyTopIds(resp, 2), [ID, ID2])
  assert.deepEqual(historyTopIds({}), [])
}

// ---- queued plays carry their account ----
{
  const now = 1_800_000_000_000
  const A = 'UCaaaaaaaaaaaaaaaaaaaaaa'
  const B = 'UCbbbbbbbbbbbbbbbbbbbbbb'
  let q = enqueuePlay([], ID, now, 'play-acc-01', A)
  q = enqueuePlay(q, ID2, now + 1, 'play-acc-02', null)
  assert.equal(q[0].account, A)
  assert.equal('account' in q[1], false)
  // Survives the file round trip; junk is ignored.
  const back = parseQueue(JSON.parse(JSON.stringify(q)))
  assert.equal(back[0].account, A)
  assert.equal(back[1].account, undefined)
  assert.equal(parseQueue([{ videoId: ID, at: now, playId: 'play-x-0001', account: 42 }])[0].account, undefined)
  assert.equal(parseQueue([{ videoId: ID, at: now, playId: 'play-x-0001', account: '' }])[0].account, undefined)

  // Same account: send. Another person at the active index: drop.
  assert.equal(accountVerdict(A, { active: A, known: 2 }), 'send')
  assert.equal(accountVerdict(A, { active: B, known: 1 }), 'drop')
  // Untagged (pre-1.13) plays go only to the single Google account's own
  // identity, never to a brand channel.
  assert.equal(accountVerdict(undefined, { active: A, known: 1, activeIsBrand: false }), 'send')
  assert.equal(accountVerdict(undefined, { active: A, known: 1, activeIsBrand: true }), 'drop')
  // Not known who would receive it: wait.
  assert.equal(accountVerdict(A, { active: null, known: 0 }), 'hold')
  assert.equal(accountVerdict(undefined, { active: null, known: 0 }), 'hold')
  // Old entries without an account: only when the browser has one account.
  assert.equal(accountVerdict(undefined, { active: B, known: 1 }), 'send')
  assert.equal(accountVerdict(undefined, { active: B, known: 2 }), 'drop')
  assert.equal(accountVerdict(undefined, { active: B, known: 0 }), 'drop')
}

// ---- account re-discovery before a held flush ----
{
  const T = 10_000_000
  const failed = { active: null, needsDiscovery: true }
  // Never tried this run: due.
  assert.equal(accountRecheckDue(failed, T, null), true)
  // Throttled: not again within the interval, then again after it.
  assert.equal(accountRecheckDue(failed, T + 60_000, T), false)
  assert.equal(accountRecheckDue(failed, T + ACCOUNT_RECHECK_INTERVAL_MS, T), true)
  // A clock that went backwards does not block it forever.
  assert.equal(accountRecheckDue(failed, T - 1000, T), true)
  // Account known, or a discovery already running / not failed: never.
  assert.equal(accountRecheckDue({ active: 'UCa', needsDiscovery: true }, T, null), false)
  assert.equal(accountRecheckDue({ active: null, needsDiscovery: false }, T, null), false)
  assert.equal(accountRecheckDue({ active: null }, T, null), false)
}

console.log('test-history-logic: ok')
