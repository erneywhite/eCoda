// Tests for the pure renderer helpers in src/renderer/src/lib/ plus the
// i18n keys they produce. Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-renderer-lib.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createLatest } from '../src/renderer/src/lib/latest.ts'
import {
  ERROR_CONTEXTS,
  ERROR_KINDS,
  classifyError,
  errorKeys,
  humanizeError,
  rawErrorText
} from '../src/renderer/src/lib/human-error.ts'
import {
  activatesSpan,
  modHotkeysAllowed,
  plainArrowsSeek,
  spaceTogglesPlay,
  targetKind
} from '../src/renderer/src/lib/hotkeys.ts'
import { isDownloadable, pendingDownloads } from '../src/renderer/src/lib/track-filters.ts'
import { uniqueBy, uniqueSectionItems } from '../src/renderer/src/lib/unique.ts'
import { pluralForm, pluralRu, translate, translateCount } from '../src/renderer/src/i18n.ts'
import { fallbackIndex, menuNavIndex, toastDuration, topmostIndex } from '../src/renderer/src/lib/dialog-focus.ts'
import { emptyPlaylistKind } from '../src/renderer/src/lib/empty-playlist.ts'

// ---- latest ----
{
  const l = createLatest()
  const a = l.begin()
  const b = l.begin()
  assert.equal(a.isCurrent(), false)
  assert.equal(b.isCurrent(), true)
  l.invalidate()
  assert.equal(b.isCurrent(), false)
  const c = l.begin()
  assert.equal(c.isCurrent(), true)
  const many = Array.from({ length: 1000 }, () => l.begin())
  assert.equal(many.filter((t) => t.isCurrent()).length, 1)
  assert.equal(many.at(-1).isCurrent(), true)
}

// ---- human-error ----
const kindOf = (msg, opts) => humanizeError(msg, 'playback', opts).kind
{
  const h = humanizeError(
    new Error("Error invoking remote method 'metadata:playlist': Error: No SAPISID cookie in page context"),
    'playlist'
  )
  assert.equal(h.kind, 'notConnected')
  assert.ok(h.raw.startsWith('No SAPISID'), h.raw)
  assert.equal(kindOf('ERROR: [youtube] abc: Requested format is not available'), 'noAudio')
  assert.equal(kindOf('Sign in to confirm you’re not a bot'), 'noAudio')
  assert.equal(kindOf('yt-dlp daemon resolve timed out'), 'timeout')
  assert.equal(kindOf('yt-dlp daemon exited before responding (id=3)'), 'timeout')
  assert.equal(kindOf('net::ERR_INTERNET_DISCONNECTED'), 'offline')
  assert.equal(kindOf('getaddrinfo ENOTFOUND music.youtube.com'), 'offline')
  assert.equal(kindOf('ERROR: [youtube] x: Video unavailable'), 'unavailable')
  assert.equal(kindOf('Private video'), 'unavailable')
  assert.equal(kindOf('AuthError: HTTP 401 from /browse'), 'auth')
  assert.equal(kindOf('HTTP Error 429: Too Many Requests'), 'rateLimited')
  const w = humanizeError('weird', 'home')
  assert.equal(w.kind, 'unknown')
  assert.equal(w.detail, 'weird')
  assert.equal(kindOf('weird', { online: false }), 'offline')
  const long = humanizeError('x'.repeat(300), 'home')
  assert.ok(long.detail.length <= 121)
  assert.ok(long.detail.endsWith('…'))
  assert.equal(rawErrorText(null), '')
  assert.equal(rawErrorText(undefined), '')
  assert.doesNotThrow(() => rawErrorText({}))

  // Tagged rejections from main.
  const net = humanizeError(
    new Error("Error invoking remote method 'audio:resolve': Error: ECODA_ERR:network: getaddrinfo failed"),
    'playback'
  )
  assert.equal(net.kind, 'offline')
  assert.equal(net.raw, 'getaddrinfo failed')
  assert.equal(kindOf('ECODA_ERR:resolve: Requested format is not available'), 'noAudio')
  assert.equal(kindOf('ECODA_ERR:account-gone: account not found in the browser'), 'accountGone')
  assert.equal(kindOf('ECODA_ERR:account-partial: account list incomplete'), 'accountPartial')
  // Codes without a kind of their own fall through to the text rules.
  assert.equal(kindOf('ECODA_ERR:http: HTTP 403'), 'auth')
  assert.equal(kindOf('ECODA_ERR:http: /browse: HTTP 429 Too Many Requests'), 'rateLimited')
  assert.equal(kindOf('ECODA_ERR:http: HTTP 500 x'), 'unknown')
  assert.equal(kindOf('ECODA_ERR:unknown: This playlist is private'), 'unavailable')
  assert.equal(kindOf('ECODA_ERR:constructor: x'), 'unknown')
  // Specific texts win over a broader code.
  assert.equal(kindOf('ECODA_ERR:auth: no browser connected'), 'notConnected')
  assert.equal(kindOf('ECODA_ERR:auth: cookies path unresolved'), 'notConnected')
  assert.equal(kindOf('ECODA_ERR:auth: no-sapisid'), 'notConnected')
  assert.equal(kindOf('ECODA_ERR:not-connected: no browser'), 'notConnected')
  assert.equal(kindOf('ECODA_ERR:auth: Sign in to confirm you’re not a bot'), 'noAudio')
  assert.equal(kindOf('ECODA_ERR:resolve: HTTP Error 429: Too Many Requests'), 'rateLimited')
  assert.equal(kindOf('ECODA_ERR:auth: proxy-not-logged-in'), 'auth')
  // The real wire shape: Electron sends error.toString(), class name included.
  const wire = humanizeError(
    new Error("Error invoking remote method 'metadata:home': CodedError: ECODA_ERR:http: browse: HTTP 500"),
    'home'
  )
  assert.equal(wire.kind, 'unknown')
  assert.equal(wire.raw, 'browse: HTTP 500')
  assert.equal(wire.detail, 'browse: HTTP 500')
  assert.equal(kindOf('ECODA_ERR:auth: rejected'), 'auth')
  assert.equal(kindOf('ECODA_ERR:timeout: slow'), 'timeout')
  assert.equal(kindOf('ECODA_ERR:unavailable: gone'), 'unavailable')
  assert.equal(kindOf('ECODA_ERR:invalid: bad id'), 'unknown')
  assert.equal(classifyError('ECODA_ERR:auth: x', { online: false }), 'offline')
  assert.deepEqual(errorKeys(net), { lead: 'err.lead.playback', reason: 'err.reason.offline' })
}

// ---- no Premium: format failure on a known non-Premium account ----
{
  const fmt = 'ECODA_ERR:resolve: ERROR: [youtube] x: Requested format is not available'
  assert.equal(classifyError(fmt, { premium: false }), 'noPremium')
  assert.equal(classifyError(fmt, { premium: true }), 'noAudio')
  assert.equal(classifyError(fmt, { premium: null }), 'noAudio')
  assert.equal(classifyError(fmt), 'noAudio')
  // Other failures keep their own kind even without Premium.
  assert.equal(classifyError('ECODA_ERR:network: down', { premium: false }), 'offline')
  assert.equal(classifyError(fmt, { premium: false, online: false }), 'offline')
  assert.ok(ERROR_KINDS.includes('noPremium'))
}

// ---- hotkeys ----
{
  const info = (o) => ({ tag: 'DIV', type: '', editable: false, role: '', focusFromPointer: true, ...o })
  const row = info({ tag: 'BUTTON' })
  assert.equal(spaceTogglesPlay(row), true)
  assert.equal(spaceTogglesPlay({ ...row, focusFromPointer: false }), false)

  const range = info({ tag: 'INPUT', type: 'range' })
  assert.equal(targetKind(range), 'range')
  assert.equal(spaceTogglesPlay(range), true)
  assert.equal(plainArrowsSeek(range), true)
  assert.equal(modHotkeysAllowed(range), true)
  const rangeKb = { ...range, focusFromPointer: false }
  assert.equal(spaceTogglesPlay(rangeKb), true)
  assert.equal(plainArrowsSeek(rangeKb), false)

  for (const t of [
    info({ tag: 'INPUT', type: 'text' }),
    info({ tag: 'INPUT', type: 'search' }),
    info({ tag: 'INPUT', type: '' }),
    info({ tag: 'TEXTAREA' }),
    info({ editable: true })
  ]) {
    assert.equal(targetKind(t), 'text')
    assert.equal(spaceTogglesPlay(t), false)
    assert.equal(plainArrowsSeek(t), false)
    assert.equal(modHotkeysAllowed(t), false)
  }

  const box = info({ tag: 'INPUT', type: 'checkbox' })
  assert.equal(spaceTogglesPlay(box), true)
  assert.equal(spaceTogglesPlay({ ...box, focusFromPointer: false }), false)

  const div = info({ tag: 'DIV', focusFromPointer: false })
  assert.equal(spaceTogglesPlay(div), true)
  // role=button/link spans: Enter always, Space only after keyboard focus.
  assert.equal(activatesSpan('Enter', true), true)
  assert.equal(activatesSpan('Enter', false), true)
  assert.equal(activatesSpan(' ', false), true)
  assert.equal(activatesSpan(' ', true), false)
  assert.equal(activatesSpan('a', false), false)
  assert.equal(plainArrowsSeek(div), true)
  assert.equal(targetKind(info({ role: 'slider' })), 'range')
  assert.equal(targetKind(info({ role: 'menuitem' })), 'control')
}

// ---- track-filters ----
{
  const tracks = [{ id: 'a' }, { id: '__unavail__x', unavailable: true }, { id: 'b' }, { id: 'a' }]
  assert.deepEqual(
    pendingDownloads(tracks, new Set(['b'])).map((t) => t.id),
    ['a']
  )
  assert.equal(pendingDownloads(tracks, new Set(['b']))[0], tracks[0])
  assert.deepEqual(pendingDownloads([], new Set()), [])
  assert.deepEqual(
    pendingDownloads([{ id: '__unavail__1', unavailable: true }, { id: 'x', unavailable: true }], new Set()),
    []
  )
  assert.equal(isDownloadable({ id: '' }), false)
  assert.equal(isDownloadable({ id: 'abcdefghijk' }), true)
}

// ---- i18n completeness ----
{
  const keys = [
    ...ERROR_CONTEXTS.map((c) => `err.lead.${c}`),
    ...ERROR_KINDS.map((k) => `err.reason.${k}`),
    'err.lead.skipLimit',
    'err.compose',
    'err.retry',
    'err.dismiss',
    'err.skipped',
    'err.miniDot',
    'err.authExpired',
    'err.reconnect'
  ]
  for (const k of keys) {
    assert.notEqual(translate('ru', k), k, `ru missing ${k}`)
    assert.notEqual(translate('en', k), k, `en missing ${k}`)
    if (k !== 'err.compose') {
      assert.notEqual(translate('en', k), translate('ru', k), `en falls back to ru for ${k}`)
    }
  }
  // Every err.* key that appears in i18n.ts exists in both locales.
  const src = readFileSync(new URL('../src/renderer/src/i18n.ts', import.meta.url), 'utf8')
  const declared = new Set([...src.matchAll(/'(err\.[\w.]+)'\s*:/g)].map((m) => m[1]))
  assert.ok(declared.size >= keys.length)
  for (const k of declared) {
    assert.notEqual(translate('ru', k), k, `ru missing ${k}`)
    if (k !== 'err.compose') {
      assert.notEqual(translate('en', k), translate('ru', k), `en missing ${k}`)
    }
  }
  for (const k of keys) assert.ok(declared.has(k), `${k} not declared`)
  for (const k of ['player.error', 'home.error', 'search.error', 'settings.ytdlp.error']) {
    assert.equal(translate('ru', k), k, `${k} should be gone`)
  }
  const h = humanizeError('weird thing', 'search')
  const k2 = errorKeys(h)
  const text = translate('en', 'err.compose', {
    lead: translate('en', k2.lead),
    reason: translate('en', k2.reason, { detail: h.detail })
  })
  assert.equal(text, 'Search failed: something went wrong (weird thing).')
}

// ---- plurals ----
{
  const cases = [
    [0, 'треков'], [1, 'трек'], [2, 'трека'], [4, 'трека'], [5, 'треков'], [11, 'треков'],
    [12, 'треков'], [14, 'треков'], [21, 'трек'], [22, 'трека'], [101, 'трек'], [111, 'треков'],
    [112, 'треков'], [1000, 'треков']
  ]
  for (const [n, word] of cases) {
    assert.equal(translateCount('ru', 'count.tracks', n), `${n} ${word}`, `ru ${n}`)
  }
  assert.equal(translateCount('en', 'count.tracks', 1), '1 track')
  assert.equal(translateCount('en', 'count.tracks', 0), '0 tracks')
  assert.equal(translateCount('en', 'count.tracks', 2), '2 tracks')
  assert.equal(translateCount('en', 'count.tracks', 21), '21 tracks')
  assert.equal(pluralForm('en', 3), 'many')
  assert.equal(pluralRu(3, ['час', 'часа', 'часов']), 'часа')
  assert.equal(pluralRu(25, ['минута', 'минуты', 'минут']), 'минут')
  // Composite strings take the counted phrase whole.
  assert.equal(
    translate('ru', 'downloaded.summary', { count: translateCount('ru', 'count.tracks', 1), size: '3,1 МБ' }),
    '1 трек · 3,1 МБ'
  )
  assert.equal(translate('ru', 'playlist.count'), 'playlist.count', 'playlist.count should be gone')
}

// ---- dialog / menu / toast helpers ----
{
  const all = [true, true, true]
  assert.equal(menuNavIndex(-1, all, 'ArrowDown'), 0)
  assert.equal(menuNavIndex(-1, all, 'ArrowUp'), 2)
  assert.equal(menuNavIndex(2, all, 'ArrowDown'), 0)
  assert.equal(menuNavIndex(0, all, 'ArrowUp'), 2)
  const holes = [false, true, false, true, false]
  assert.equal(menuNavIndex(1, holes, 'ArrowDown'), 3)
  assert.equal(menuNavIndex(3, holes, 'ArrowDown'), 1)
  assert.equal(menuNavIndex(1, holes, 'ArrowUp'), 3)
  assert.equal(menuNavIndex(-1, holes, 'Home'), 1)
  assert.equal(menuNavIndex(-1, holes, 'End'), 3)
  assert.equal(menuNavIndex(0, [false, false], 'ArrowDown'), -1)
  assert.equal(menuNavIndex(0, [], 'Home'), -1)
  assert.equal(toastDuration('ok'), 2500)
  assert.equal(toastDuration('x'.repeat(100)), 4000)
  assert.equal(toastDuration('x'.repeat(1000)), 6000)
  // Focus return when the opener row is gone: the row now in its slot, the
  // last one when the list got shorter, none when it is empty.
  assert.equal(fallbackIndex(2, 5), 2)
  assert.equal(fallbackIndex(4, 4), 3)
  assert.equal(fallbackIndex(-1, 3), 0)
  assert.equal(fallbackIndex(0, 0), -1)
}

// ---- topmost dialog: DOM (paint) order, not open order ----
{
  // Items are DOM positions; isAfter compares them.
  const after = (a, b) => a > b
  assert.equal(topmostIndex([], after), -1)
  // A chooser (DOM 1) opened after a confirm (DOM 3): the confirm is on top.
  assert.equal(topmostIndex([3, 1], after), 0)
  assert.equal(topmostIndex([1, 3], after), 1)
  assert.equal(topmostIndex([1, 3, 2], after), 1)
  // Same position (no order between them): the later-opened one wins.
  assert.equal(topmostIndex([2, 2], () => false), 1)
}

// ---- empty playlist screen: no flip from "can't add" to "add here" ----
{
  const base = { id: 'VLPLmine', editableIds: null, editableFailed: false, library: null }
  // Unknown yet: neutral.
  assert.equal(emptyPlaylistKind(base), 'neutral')
  // Known.
  assert.equal(emptyPlaylistKind({ ...base, editableIds: new Set(['PLmine']) }), 'editable')
  assert.equal(emptyPlaylistKind({ ...base, editableIds: new Set(['PLother']) }), 'neutral')
  // Albums by flag or by id.
  assert.equal(emptyPlaylistKind({ ...base, isAlbum: true }), 'album')
  assert.equal(emptyPlaylistKind({ ...base, id: 'MPREb_x' }), 'album')
  assert.equal(emptyPlaylistKind({ ...base, id: 'OLAK5uy_x' }), 'album')
  // The editable list failed: the library's own playlists still count.
  const library = [
    { id: 'VLPLmine', type: 'playlist' },
    { id: 'VLLM', type: 'playlist' },
    { id: 'MPREb_a', type: 'album' }
  ]
  assert.equal(emptyPlaylistKind({ ...base, editableFailed: true, library }), 'editable')
  assert.equal(emptyPlaylistKind({ ...base, id: 'PLnot', editableFailed: true, library }), 'neutral')
  assert.equal(emptyPlaylistKind({ ...base, id: 'VLLM', editableFailed: true, library }), 'neutral')
  assert.equal(emptyPlaylistKind({ ...base, editableFailed: true, library: null }), 'neutral')
  // Before the failure the library alone doesn't decide.
  assert.equal(emptyPlaylistKind({ ...base, library }), 'neutral')
  assert.equal(emptyPlaylistKind({ ...base, id: null }), 'neutral')
}

// ---- copy: bulk download label, album empty state ----
{
  assert.equal(translate('ru', 'playlist.download.bulk', { n: 21 }), 'Скачать все (21)')
  assert.equal(translate('en', 'playlist.download.bulk', { n: 1 }), 'Download all (1)')
  assert.match(translate('ru', 'empty.album'), /альбом/i)
  assert.match(translate('en', 'empty.album'), /album/i)
}

// ---- empty-state and a11y copy exists in both locales ----
{
  const keys = [
    'home.empty', 'home.emptyText', 'home.offline', 'home.offlineText', 'home.retry', 'common.refresh',
    'empty.openHome', 'empty.openDownloaded', 'empty.openLibrary', 'empty.liked', 'empty.likedText',
    'empty.playlist', 'empty.playlistText', 'empty.album', 'empty.findTracks', 'empty.radio', 'empty.radioText',
    'playlist.untitled',
    'downloaded.empty', 'downloaded.emptyText', 'library.empty', 'library.emptyText', 'library.openYtm',
    'search.empty', 'search.emptyText', 'search.clear', 'artist.empty',
    'player.seek', 'player.volume', 'player.mute', 'player.unmute',
    'unit.b', 'unit.kb', 'unit.mb', 'unit.gb',
    'count.tracks.one', 'count.tracks.few', 'count.tracks.many'
  ]
  for (const k of keys) {
    assert.notEqual(translate('ru', k), k, `ru missing ${k}`)
    assert.notEqual(translate('en', k), k, `en missing ${k}`)
  }
  assert.ok(translate('ru', 'search.emptyText', { query: 'abc' }).includes('«abc»'))
  // Search copy promises tracks only (results are tracks).
  for (const lang of ['ru', 'en']) {
    assert.ok(!/альбом|album/i.test(translate(lang, 'search.hint')), `${lang} search.hint`)
    assert.ok(!/альбом|album/i.test(translate(lang, 'search.placeholder')), `${lang} search.placeholder`)
  }
  // Russian copy talks to the user with «ты».
  const ruSrc = readFileSync(new URL('../src/renderer/src/i18n.ts', import.meta.url), 'utf8').split('const EN')[0]
  const vy = ruSrc.match(/(?<![а-яё])(вы|вас|вам|ваш[а-яё]*)(?![а-яё])/iu)
  assert.equal(vy, null, `ru copy uses «вы»: ${vy?.[0]}`)
}

// YouTube lists deduped before a keyed {#each} sees them.
{
  const rows = [{ id: 'a', n: 1 }, { id: 'b' }, { id: 'a', n: 2 }, { id: '' }, { id: '' }]
  const u = uniqueBy(rows, (r) => r.id)
  assert.deepEqual(u.map((r) => r.id), ['a', 'b', '', ''])
  assert.equal(u[0].n, 1)
  const secs = [
    { title: '', items: [{ id: 'x' }, { id: 'x' }, { id: 'y' }] },
    { title: '', items: [{ id: 'x' }] }
  ]
  const out = uniqueSectionItems(secs)
  assert.deepEqual(out[0].items.map((i) => i.id), ['x', 'y'])
  // An untouched section keeps its identity.
  assert.equal(out[1], secs[1])
  assert.equal(secs[0].items.length, 3)
}

console.log('renderer-lib: all tests passed')
