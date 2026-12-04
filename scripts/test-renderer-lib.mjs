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
import { translate } from '../src/renderer/src/i18n.ts'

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

console.log('renderer-lib: all tests passed')
