// Tests for src/main/history-logic.ts (YouTube Music history reporting).
// Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-history-logic.mjs
import assert from 'node:assert/strict'
import {
  QUEUE_CAP,
  QUEUE_DEDUPE_MS,
  QUEUE_MAX_AGE_MS,
  buildPlaybackPingUrl,
  enqueuePlay,
  failureAction,
  historyTopIds,
  makeCpn,
  parseQueue,
  pruneQueue,
  readPlayerTracking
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
  for (const c of ['network', 'timeout', 'auth', 'rate-limited', 'http']) assert.equal(failureAction(c), 'keep', c)
  for (const c of ['invalid', 'unavailable', 'unknown', 'resolve', 'not-connected']) {
    assert.equal(failureAction(c), 'drop', c)
  }
}

// ---- queue ----
{
  const now = 1_800_000_000_000
  assert.deepEqual(parseQueue(null), [])
  assert.deepEqual(parseQueue('x'), [])
  assert.deepEqual(
    parseQueue([
      { videoId: ID, at: now },
      { videoId: 'bad', at: now },
      { videoId: ID2, at: 'x' },
      null,
      { videoId: ID2, at: now + 1, extra: 1 }
    ]),
    [
      { videoId: ID, at: now },
      { videoId: ID2, at: now + 1 }
    ]
  )
  assert.deepEqual(parseQueue({ entries: [{ videoId: ID, at: now }] }), [{ videoId: ID, at: now }])

  // Older than 7 days: dropped. Sorted oldest first.
  const pruned = pruneQueue(
    [
      { videoId: ID2, at: now - 1000 },
      { videoId: ID, at: now - QUEUE_MAX_AGE_MS - 1 },
      { videoId: ID, at: now - 5000 }
    ],
    now
  )
  assert.deepEqual(pruned, [
    { videoId: ID, at: now - 5000 },
    { videoId: ID2, at: now - 1000 }
  ])
  // Exactly 7 days old still stays.
  assert.equal(pruneQueue([{ videoId: ID, at: now - QUEUE_MAX_AGE_MS }], now).length, 1)

  // Cap: the newest QUEUE_CAP stay.
  const many = Array.from({ length: QUEUE_CAP + 50 }, (_, i) => ({ videoId: ID, at: now - (QUEUE_CAP + 50 - i) * 1000 }))
  const capped = pruneQueue(many, now)
  assert.equal(capped.length, QUEUE_CAP)
  assert.equal(capped[0].at, many[50].at)
  assert.equal(capped.at(-1).at, many.at(-1).at)

  // Dedupe: same track within 60 s is one entry.
  let q = enqueuePlay([], ID, now)
  q = enqueuePlay(q, ID, now + QUEUE_DEDUPE_MS - 1)
  assert.equal(q.length, 1)
  q = enqueuePlay(q, ID2, now + 10)
  assert.equal(q.length, 2)
  q = enqueuePlay(q, ID, now + QUEUE_DEDUPE_MS)
  assert.equal(q.length, 3)
  // Enqueue prunes too: an old entry goes when a new one comes.
  const old = [{ videoId: ID2, at: now - QUEUE_MAX_AGE_MS - 10 }]
  assert.deepEqual(enqueuePlay(old, ID, now), [{ videoId: ID, at: now }])
  // Input is not mutated.
  const frozen = Object.freeze([{ videoId: ID, at: now }])
  assert.equal(enqueuePlay(frozen, ID2, now).length, 2)
  // Cap holds through enqueue.
  let big = []
  for (let i = 0; i < QUEUE_CAP + 10; i++) big = enqueuePlay(big, i % 2 ? ID : ID2, now + i * QUEUE_DEDUPE_MS)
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

console.log('test-history-logic: ok')
