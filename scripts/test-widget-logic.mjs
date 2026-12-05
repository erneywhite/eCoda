// Tests for src/main/widget-logic.ts (OBS widget settings, payload
// sanitizing, SSE framing, Host guard). Node 23.6+ loads the .ts directly.
// Run: node scripts/test-widget-logic.mjs
import assert from 'node:assert/strict'
import {
  BRAND_ACCENT,
  WIDGET_BASE_SIZES,
  WIDGET_DEFAULTS,
  fetchAllowed,
  hostAllowed,
  mergeWidgetSettings,
  normalizeWidgetPort,
  normalizeWidgetSettings,
  portCandidates,
  rewriteCover,
  sanitizeNowPlaying,
  sanitizeSpectrum,
  sseFrame,
  statePayload,
  widgetUrl
} from '../src/main/widget-logic.ts'

// Defaults: missing or garbage → the contract defaults, widget off.
{
  assert.deepEqual(normalizeWidgetSettings(undefined), WIDGET_DEFAULTS)
  assert.deepEqual(normalizeWidgetSettings('x'), WIDGET_DEFAULTS)
  assert.deepEqual(normalizeWidgetSettings([1, 2]), WIDGET_DEFAULTS)
  assert.equal(WIDGET_DEFAULTS.enabled, false)
  assert.deepEqual(WIDGET_DEFAULTS, {
    enabled: false,
    view: 'card',
    showMode: 'always',
    holdSec: 12,
    showNext: true,
    visualizer: true,
    hideOnPause: true,
    scale: 100,
    plate: 85,
    accent: 'cover'
  })
  const g = normalizeWidgetSettings({
    enabled: 'yes',
    view: 'giant',
    showMode: 'never',
    holdSec: 'long',
    showNext: 1,
    visualizer: null,
    hideOnPause: {},
    scale: NaN,
    plate: Infinity,
    accent: 'red',
    extra: 42
  })
  assert.deepEqual(g, WIDGET_DEFAULTS)
  assert.ok(!('extra' in g))
}

// Clamping and steps.
{
  const n = (o) => normalizeWidgetSettings(o)
  assert.equal(n({ scale: 10 }).scale, 80)
  assert.equal(n({ scale: 999 }).scale, 150)
  assert.equal(n({ scale: 103 }).scale, 105)
  assert.equal(n({ scale: 102 }).scale, 100)
  assert.equal(n({ scale: 147.6 }).scale, 150)
  assert.equal(n({ plate: -5 }).plate, 0)
  assert.equal(n({ plate: 101 }).plate, 100)
  assert.equal(n({ plate: 42 }).plate, 40)
  assert.equal(n({ plate: 43 }).plate, 45)
  assert.equal(n({ holdSec: 2 }).holdSec, 5)
  assert.equal(n({ holdSec: 31 }).holdSec, 30)
  assert.equal(n({ holdSec: 7.4 }).holdSec, 7)
  for (const v of ['card', 'strip', 'cover', 'text']) assert.equal(n({ view: v }).view, v)
  assert.equal(n({ showMode: 'onChange' }).showMode, 'onChange')
  assert.equal(n({ accent: 'brand' }).accent, 'brand')
  assert.equal(n({ enabled: true }).enabled, true)
  assert.equal(n({ showNext: false }).showNext, false)
}

// Merge: only known keys, garbage keeps the current value, result normalized.
{
  const cur = normalizeWidgetSettings({ enabled: true, view: 'strip', scale: 120, plate: 30 })
  const m = mergeWidgetSettings(cur, { view: 'cover', scale: 200, plate: 'x', bogus: 1, accent: 'brand' })
  assert.equal(m.enabled, true)
  assert.equal(m.view, 'cover')
  assert.equal(m.scale, 150)
  assert.equal(m.plate, 30, 'garbage keeps the current value')
  assert.equal(m.accent, 'brand')
  assert.ok(!('bogus' in m))
  assert.deepEqual(mergeWidgetSettings(cur, null), cur)
  assert.deepEqual(mergeWidgetSettings(cur, {}), cur)
  assert.equal(mergeWidgetSettings(cur, { enabled: false }).enabled, false)
  assert.equal(mergeWidgetSettings(cur, { enabled: 'off' }).enabled, true)
  // A garbage current value is normalized first.
  assert.deepEqual(mergeWidgetSettings('junk', { view: 'text' }), { ...WIDGET_DEFAULTS, view: 'text' })
  // Merge doesn't mutate its inputs.
  assert.equal(cur.view, 'strip')
}

// Ports: the saved one first, then the rest of the fixed range.
{
  assert.equal(normalizeWidgetPort(undefined), 47823)
  assert.equal(normalizeWidgetPort(47830), 47830)
  assert.equal(normalizeWidgetPort(47833), 47823)
  assert.equal(normalizeWidgetPort(47825.5), 47823)
  assert.equal(normalizeWidgetPort(80), 47823)
  assert.deepEqual(portCandidates(undefined), [
    47823, 47824, 47825, 47826, 47827, 47828, 47829, 47830, 47831, 47832
  ])
  assert.deepEqual(portCandidates(47830), [
    47830, 47831, 47832, 47823, 47824, 47825, 47826, 47827, 47828, 47829
  ])
  assert.equal(widgetUrl(47823), 'http://127.0.0.1:47823/')
}

// Base sizes from the contract.
{
  assert.deepEqual(WIDGET_BASE_SIZES, {
    card: { w: 480, h: 180 },
    strip: { w: 820, h: 104 },
    cover: { w: 340, h: 540 },
    text: { w: 600, h: 140 }
  })
}

// Cover rewrite.
{
  assert.equal(rewriteCover('media://thumb/dQw4w9WgXcQ'), '/cover/dQw4w9WgXcQ')
  assert.equal(rewriteCover('media://thumb/short'), '')
  assert.equal(rewriteCover('media://thumb/dQw4w9WgXcQ/../x'), '')
  assert.equal(rewriteCover('media://audio/dQw4w9WgXcQ'), '')
  assert.equal(
    rewriteCover('https://lh3.googleusercontent.com/abc=w544-h544'),
    'https://lh3.googleusercontent.com/abc=w544-h544'
  )
  assert.equal(rewriteCover('http://example.com/a.jpg'), '')
  assert.equal(rewriteCover('javascript:alert(1)'), '')
  assert.equal(rewriteCover('file:///C:/x.jpg'), '')
  assert.equal(rewriteCover('data:image/png;base64,AAAA'), '')
  assert.equal(rewriteCover('https://x.com/a"onerror="b'), '')
  assert.equal(rewriteCover(42), '')
  assert.equal(rewriteCover('https://x.com/' + 'a'.repeat(3000)), '')
}

// Now-playing sanitizing.
{
  const good = {
    id: 'dQw4w9WgXcQ',
    title: 'Song',
    artist: 'Artist',
    cover: 'media://thumb/dQw4w9WgXcQ',
    duration: 213.5,
    position: 12.25,
    paused: false,
    accent: '#AABBCC',
    next: { title: 'Next', artist: 'Other' }
  }
  const s = sanitizeNowPlaying(good)
  assert.deepEqual(s, { ...good, accent: '#aabbcc' })
  assert.equal(sanitizeNowPlaying(null), null)
  assert.equal(sanitizeNowPlaying('x'), null)
  assert.equal(sanitizeNowPlaying({ ...good, id: '__unavail__abc' }), null)
  assert.equal(sanitizeNowPlaying({ ...good, id: 123 }), null)

  const bad = sanitizeNowPlaying({
    ...good,
    title: 'x'.repeat(1000),
    artist: 7,
    cover: 'javascript:alert(1)',
    duration: -5,
    position: NaN,
    paused: 'yes',
    accent: 'red',
    next: { title: '', artist: 'z' },
    extra: 'drop me'
  })
  assert.equal(bad.title.length, 300)
  assert.equal(bad.artist, '')
  assert.equal(bad.cover, '')
  assert.equal(bad.duration, 0)
  assert.equal(bad.position, 0)
  assert.equal(bad.paused, false)
  assert.equal(bad.accent, BRAND_ACCENT)
  assert.equal(bad.next, null)
  assert.ok(!('extra' in bad))
  // Position past the end is clamped to the duration.
  assert.equal(sanitizeNowPlaying({ ...good, position: 999 }).position, 213.5)
  assert.equal(sanitizeNowPlaying({ ...good, next: 'x' }).next, null)
  assert.deepEqual(sanitizeNowPlaying({ ...good, next: { title: 'T' } }).next, { title: 'T', artist: '' })
}

// State payload: cover rewritten, receive time attached.
{
  const np = sanitizeNowPlaying({
    id: 'dQw4w9WgXcQ',
    title: 'S',
    artist: 'A',
    cover: 'media://thumb/dQw4w9WgXcQ',
    duration: 10,
    position: 1,
    paused: true,
    accent: '#123456',
    next: null
  })
  const p = statePayload(np, 1234)
  assert.equal(p.cover, '/cover/dQw4w9WgXcQ')
  assert.equal(p.at, 1234)
  assert.equal(np.cover, 'media://thumb/dQw4w9WgXcQ', 'input not mutated')
  assert.equal(statePayload(null, 1), null)
}

// Spectrum: exactly 32 finite numbers, clamped and rounded.
{
  const ok = Array.from({ length: 32 }, (_, i) => i * 10)
  const r = sanitizeSpectrum(ok)
  assert.equal(r.length, 32)
  assert.equal(r[31], 255)
  assert.equal(r[3], 30)
  assert.deepEqual(sanitizeSpectrum(new Array(32).fill(-3.6)), new Array(32).fill(0))
  assert.equal(sanitizeSpectrum(new Array(32).fill(12.6))[0], 13)
  assert.deepEqual(sanitizeSpectrum(new Uint8Array(32).fill(9)), new Array(32).fill(9))
  assert.equal(sanitizeSpectrum(new Array(31).fill(1)), null)
  assert.equal(sanitizeSpectrum(new Array(33).fill(1)), null)
  assert.equal(sanitizeSpectrum([...new Array(31).fill(1), 'x']), null)
  assert.equal(sanitizeSpectrum([...new Array(31).fill(1), NaN]), null)
  assert.equal(sanitizeSpectrum('x'), null)
  assert.equal(sanitizeSpectrum(null), null)
}

// SSE framing.
{
  assert.equal(sseFrame('state', null), 'event: state\ndata: null\n\n')
  assert.equal(sseFrame('spectrum', [1, 2]), 'event: spectrum\ndata: [1,2]\n\n')
  assert.equal(sseFrame('a\nb', { t: 'x\ny' }), 'event: ab\ndata: {"t":"x\\ny"}\n\n')
}

// Host guard.
{
  assert.equal(hostAllowed('127.0.0.1:47823', 47823), true)
  assert.equal(hostAllowed('localhost:47823', 47823), true)
  assert.equal(hostAllowed('LOCALHOST:47823', 47823), true)
  assert.equal(hostAllowed('127.0.0.1', 47823), false)
  assert.equal(hostAllowed('127.0.0.1:47824', 47823), false)
  assert.equal(hostAllowed('evil.com:47823', 47823), false)
  assert.equal(hostAllowed('127.0.0.1.evil.com:47823', 47823), false)
  assert.equal(hostAllowed('[::1]:47823', 47823), false)
  assert.equal(hostAllowed(undefined, 47823), false)
}

// Cross-site guard.
{
  const P = 47823
  // OBS / direct open, the page's own subresources, old clients without the header.
  assert.equal(fetchAllowed('/cover/dQw4w9WgXcQ', { site: 'none' }, P), true)
  assert.equal(fetchAllowed('/events', { site: 'same-origin', mode: 'cors' }, P), true)
  assert.equal(fetchAllowed('/widget.js', {}, P), true)
  // The Settings iframe (file:// or the dev server) navigates to `/`.
  assert.equal(fetchAllowed('/', { site: 'cross-site', mode: 'navigate' }, P), true)
  assert.equal(fetchAllowed('/', { site: 'same-site', mode: 'navigate' }, P), true)
  // A web page probing covers or opening the stream.
  assert.equal(fetchAllowed('/cover/dQw4w9WgXcQ', { site: 'cross-site', mode: 'no-cors' }, P), false)
  assert.equal(fetchAllowed('/cover/dQw4w9WgXcQ', { site: 'same-site', mode: 'no-cors' }, P), false)
  assert.equal(fetchAllowed('/events', { site: 'cross-site', mode: 'cors' }, P), false)
  assert.equal(fetchAllowed('/', { site: 'cross-site', mode: 'no-cors' }, P), false)
  assert.equal(fetchAllowed('/widget.js', { site: 'cross-site', mode: 'navigate' }, P), false)
  // Origin: own origin fine, anything else refused.
  assert.equal(fetchAllowed('/events', { site: 'same-origin', origin: `http://127.0.0.1:${P}` }, P), true)
  assert.equal(fetchAllowed('/events', { origin: `http://LOCALHOST:${P}` }, P), true)
  assert.equal(fetchAllowed('/events', { origin: 'https://evil.example' }, P), false)
  assert.equal(fetchAllowed('/events', { origin: 'null' }, P), false)
  assert.equal(fetchAllowed('/', { site: 'cross-site', mode: 'navigate', origin: 'https://evil.example' }, P), false)
}

console.log('test-widget-logic: ok')
