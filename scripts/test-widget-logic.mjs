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
  hiResCover,
  normalizeHex,
  resolveWidgetCovers,
  rewriteCover,
  sanitizeNowPlaying,
  sanitizeSpectrum,
  sseFrame,
  statePayload,
  widgetUrl,
  WIDGET_LOOK_KEYS,
  WIDGET_PRESET_CAP,
  WIDGET_CANVAS,
  WIDGET_CANVAS_MIN,
  applyLook,
  deletePresetIn,
  lookOf,
  newPresetId,
  normalizePresetName,
  normalizePresets,
  renamePresetIn,
  savePresetIn
} from '../src/main/widget-logic.ts'

// One OBS source size for every view: the largest box at the largest scale.
{
  assert.deepEqual(WIDGET_CANVAS, { w: 1920, h: 1080 })
  assert.deepEqual(WIDGET_CANVAS_MIN, { w: 1230, h: 810 })
  for (const s of Object.values(WIDGET_BASE_SIZES)) {
    assert.ok(s.w * 1.5 <= WIDGET_CANVAS.w && s.h * 1.5 <= WIDGET_CANVAS.h)
  }
  assert.equal(normalizeWidgetSettings({ anchor: 'top-right' }).anchor, 'top-right')
  assert.equal(normalizeWidgetSettings({ anchor: 'middle' }).anchor, 'bottom-left')
  assert.equal(mergeWidgetSettings({ anchor: 'top' }, { anchor: 'nope' }).anchor, 'top')
  assert.ok(WIDGET_LOOK_KEYS.includes('anchor'))
}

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
    accent: 'cover',
    accentColor: '#c97df6',
    accentGradient: false,
    accentColor2: '#ff6dc8',
    plateMode: 'cover',
    plateColor: '#16141c',
    plateGradient: false,
    plateColor2: '#2a1838',
    plateAngle: 135,
    anchor: 'bottom-left'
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
    accentColor: 'violet',
    accentGradient: 'yes',
    accentColor2: '#12345',
    plateMode: 'glass',
    plateColor: '#zzzzzz',
    plateGradient: 1,
    plateColor2: 0x2a1838,
    plateAngle: 'diagonal',
    extra: 42
  })
  assert.deepEqual(g, WIDGET_DEFAULTS)
  assert.ok(!('extra' in g))
}

// Clamping and steps.
{
  const n = (o) => normalizeWidgetSettings(o)
  assert.equal(n({ scale: 10 }).scale, 50)
  assert.equal(n({ plateMode: 'light' }).plateMode, 'light')
  assert.equal(n({ plateMode: 'dark' }).plateMode, 'dark')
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

// Custom colours: hex lower-cased, invalid -> default, angle on the 15 deg grid.
{
  const n = (o) => normalizeWidgetSettings(o)
  assert.equal(n({ accent: 'custom' }).accent, 'custom')
  assert.equal(n({ plateMode: 'custom' }).plateMode, 'custom')
  assert.equal(n({ accentColor: '#FF00AA' }).accentColor, '#ff00aa')
  assert.equal(n({ accentColor2: '#00ff00' }).accentColor2, '#00ff00')
  assert.equal(n({ plateColor: '#ABCDEF' }).plateColor, '#abcdef')
  assert.equal(n({ plateColor2: '#010203' }).plateColor2, '#010203')
  for (const bad of ['#fff', 'ff00aa', '#ff00aa ', ' #ff00aa', '#gg0000', 'red', 123, null, '#ff00aa00']) {
    assert.equal(n({ accentColor: bad }).accentColor, '#c97df6', `accentColor ${String(bad)}`)
    assert.equal(n({ plateColor: bad }).plateColor, '#16141c', `plateColor ${String(bad)}`)
  }
  assert.equal(n({ accentGradient: true }).accentGradient, true)
  assert.equal(n({ plateGradient: true }).plateGradient, true)
  assert.equal(n({ plateAngle: 0 }).plateAngle, 0)
  assert.equal(n({ plateAngle: 90 }).plateAngle, 90)
  assert.equal(n({ plateAngle: 97 }).plateAngle, 90)
  assert.equal(n({ plateAngle: 98 }).plateAngle, 105)
  assert.equal(n({ plateAngle: 360 }).plateAngle, 345)
  assert.equal(n({ plateAngle: -30 }).plateAngle, 0)
  assert.equal(n({ plateAngle: NaN }).plateAngle, 135)
  assert.equal(normalizeHex('#AbCdEf'), '#abcdef')
  assert.equal(normalizeHex('#abc'), undefined)
  // An old saved config (round 1, no colour fields) -> today's look.
  const old = n({ enabled: true, view: 'strip', accent: 'brand', plate: 60 })
  assert.equal(old.accent, 'brand')
  assert.equal(old.plateMode, 'cover')
  assert.equal(old.accentGradient, false)
  assert.equal(old.plateGradient, false)
  assert.equal(old.plateAngle, 135)
  // Merge: a bad colour keeps the current one.
  const cur = n({ accent: 'custom', accentColor: '#112233' })
  assert.equal(mergeWidgetSettings(cur, { accentColor: 'nope' }).accentColor, '#112233')
  assert.equal(mergeWidgetSettings(cur, { accentColor: '#AA0000' }).accentColor, '#aa0000')
  assert.equal(mergeWidgetSettings(cur, { plateAngle: 50 }).plateAngle, 45)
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
    card: { w: 540, h: 180 },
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

// Covers of downloaded tracks: the big original first, the local thumb as
// the fallback; https covers of downloaded tracks get the local fallback.
{
  const ID = 'dQw4w9WgXcQ'
  const base = sanitizeNowPlaying({
    id: ID,
    title: 'S',
    artist: 'A',
    cover: `media://thumb/${ID}`,
    duration: 10,
    position: 1,
    paused: false,
    accent: '#123456',
    next: null
  })
  const gu = 'https://lh3.googleusercontent.com/abc=w120-h120-l90-rj'
  assert.equal(hiResCover(gu), 'https://lh3.googleusercontent.com/abc=w544-h544-l90-rj')
  assert.equal(hiResCover('https://yt3.ggpht.com/x=w60-h60'), 'https://yt3.ggpht.com/x=w544-h544')
  assert.equal(hiResCover('https://i.ytimg.com/vi/x/hqdefault.jpg'), '')
  assert.equal(hiResCover(null), '')
  const look = (map) => (id) => map[id] ?? { original: null, hasThumb: false }

  // media://thumb + googleusercontent original -> big cover, local fallback.
  const a = resolveWidgetCovers(base, look({ [ID]: { original: gu, hasThumb: true } }))
  assert.equal(a.cover, 'https://lh3.googleusercontent.com/abc=w544-h544-l90-rj')
  assert.equal(a.coverFallback, `media://thumb/${ID}`)
  const pa = statePayload(a, 5)
  assert.equal(pa.cover, 'https://lh3.googleusercontent.com/abc=w544-h544-l90-rj')
  assert.equal(pa.coverFallback, `/cover/${ID}`)
  assert.equal(base.cover, `media://thumb/${ID}`, 'input not mutated')

  // media://thumb + i.ytimg original (or none) -> local file as before, no fallback.
  const b = resolveWidgetCovers(base, look({ [ID]: { original: 'https://i.ytimg.com/vi/x/hq.jpg', hasThumb: true } }))
  assert.equal(statePayload(b, 5).cover, `/cover/${ID}`)
  assert.equal(statePayload(b, 5).coverFallback, '')
  const c = resolveWidgetCovers(base, look({}))
  assert.equal(statePayload(c, 5).cover, `/cover/${ID}`)
  assert.equal(statePayload(c, 5).coverFallback, '')
  // A throwing lookup counts as "nothing known".
  const d = resolveWidgetCovers(base, () => {
    throw new Error('manifest')
  })
  assert.equal(statePayload(d, 5).cover, `/cover/${ID}`)

  // https cover of a downloaded track -> local fallback; not downloaded -> none.
  const web = { ...base, cover: 'https://lh3.googleusercontent.com/abc=w544-h544' }
  const e = resolveWidgetCovers(web, look({ [ID]: { original: gu, hasThumb: true } }))
  assert.equal(statePayload(e, 5).cover, web.cover)
  assert.equal(statePayload(e, 5).coverFallback, `/cover/${ID}`)
  const f = resolveWidgetCovers(web, look({}))
  assert.equal(statePayload(f, 5).coverFallback, '')
  // No cover at all.
  const g = resolveWidgetCovers({ ...base, cover: '' }, look({ [ID]: { original: gu, hasThumb: true } }))
  assert.equal(statePayload(g, 5).cover, '')
  assert.equal(statePayload(g, 5).coverFallback, '')
  // Plain state without a fallback field still works.
  assert.equal(statePayload(base, 5).coverFallback, '')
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

// ---- presets ----
{
  // The look: exactly the 14 look fields, normalized; behaviour fields out.
  const look = lookOf({ ...WIDGET_DEFAULTS, enabled: true, holdSec: 20, accentColor: '#ABCDEF', plateAngle: 50 })
  assert.deepEqual(Object.keys(look).sort(), [...WIDGET_LOOK_KEYS].sort())
  assert.equal(look.accentColor, '#abcdef')
  assert.equal(look.plateAngle, 45)
  assert.ok(!('enabled' in look) && !('showMode' in look) && !('holdSec' in look) && !('hideOnPause' in look))
  assert.deepEqual(lookOf(undefined), lookOf(WIDGET_DEFAULTS))

  // applyLook: look fields replaced, behaviour kept, garbage → default.
  const cur = { ...WIDGET_DEFAULTS, enabled: true, showMode: 'onChange', holdSec: 7, hideOnPause: false, view: 'strip' }
  const applied = applyLook(cur, { view: 'cover', plateMode: 'custom', plateColor: '#FFFFFF', enabled: false, holdSec: 30, scale: 'x' })
  assert.equal(applied.view, 'cover')
  assert.equal(applied.plateMode, 'custom')
  assert.equal(applied.plateColor, '#ffffff')
  assert.equal(applied.enabled, true)
  assert.equal(applied.showMode, 'onChange')
  assert.equal(applied.holdSec, 7)
  assert.equal(applied.hideOnPause, false)
  assert.equal(applied.scale, WIDGET_DEFAULTS.scale)

  // Names: trimmed, control chars out, 40 code points, empty → null.
  assert.equal(normalizePresetName('  Зима  '), 'Зима')
  assert.equal(normalizePresetName('a\nb'), 'a b')
  assert.equal(normalizePresetName('   '), null)
  assert.equal(normalizePresetName(5), null)
  assert.equal(normalizePresetName('x'.repeat(50)), 'x'.repeat(40))
  assert.equal(Array.from(normalizePresetName('😀'.repeat(45))).length, 40)

  // The list: garbage dropped, first of a repeated id kept, cap 20.
  const ok = { id: 'abc', name: ' Лето ', look: { ...WIDGET_DEFAULTS, accent: 'brand' } }
  const list = normalizePresets([
    ok,
    { id: 'abc', name: 'dup', look: {} },
    { id: 'bad id!', name: 'x', look: {} },
    { id: 'n1', name: '', look: {} },
    { id: 'n2', name: 'no look' },
    null,
    'x',
    { id: 'n3', name: 'Осень', look: { plateColor: 'red' } }
  ])
  assert.deepEqual(list.map((p) => [p.id, p.name]), [['abc', 'Лето'], ['n3', 'Осень']])
  assert.equal(list[0].look.accent, 'brand')
  assert.equal(list[1].look.plateColor, WIDGET_DEFAULTS.plateColor)
  assert.ok(!('enabled' in list[0].look))
  assert.deepEqual(normalizePresets(undefined), [])
  assert.deepEqual(normalizePresets({}), [])
  const many = Array.from({ length: 25 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, look: {} }))
  assert.equal(normalizePresets(many).length, WIDGET_PRESET_CAP)

  // Ids: random when free, retried on a clash, counter as a last resort.
  assert.equal(newPresetId([], () => 'r1'), 'r1')
  let n = 0
  const seq = () => ['abc', 'abc', 'zz'][n++] ?? 'zz'
  assert.equal(newPresetId(list, seq), 'zz')
  assert.equal(newPresetId([{ id: 'x', name: 'x', look }], () => 'x'), 'p2')
  assert.equal(newPresetId([], () => 'bad id'), 'p1')

  // Save new: snapshot of the settings' look, appended.
  const s1 = { ...WIDGET_DEFAULTS, view: 'text', accent: 'custom', accentColor: '#112233', enabled: true }
  let ps = savePresetIn([], s1, '  Стрим ', undefined, () => 'id1')
  assert.equal(ps.length, 1)
  assert.deepEqual(ps[0], { id: 'id1', name: 'Стрим', look: lookOf(s1) })
  // Empty name → nothing.
  assert.equal(savePresetIn(ps, s1, '  ', undefined, () => 'id2').length, 1)
  // Cap: a full list stays as is.
  const full = normalizePresets(many)
  assert.equal(savePresetIn(full, s1, 'one more', undefined, () => 'idx').length, WIDGET_PRESET_CAP)
  // Overwrite by id: new look, name kept unless a new one is given.
  const s2 = { ...s1, view: 'card', plateMode: 'custom' }
  ps = savePresetIn(ps, s2, '', 'id1', () => 'unused')
  assert.equal(ps.length, 1)
  assert.equal(ps[0].name, 'Стрим')
  assert.equal(ps[0].look.view, 'card')
  assert.equal(ps[0].look.plateMode, 'custom')
  ps = savePresetIn(ps, s2, 'Новое имя', 'id1', () => 'unused')
  assert.equal(ps[0].name, 'Новое имя')
  // Overwrite of an unknown id: unchanged (and works on a full list).
  assert.deepEqual(savePresetIn(ps, s1, 'x', 'nope', () => 'q'), ps)
  assert.equal(savePresetIn(full, s1, '', 'p3', () => 'q')[3].look.view, 'text')

  // Rename / delete.
  ps = savePresetIn(ps, s1, 'Второй', undefined, () => 'id2')
  assert.deepEqual(renamePresetIn(ps, 'id2', ' Весна ').map((p) => p.name), ['Новое имя', 'Весна'])
  assert.deepEqual(renamePresetIn(ps, 'id2', '   '), ps)
  assert.deepEqual(renamePresetIn(ps, 'nope', 'x'), ps)
  assert.deepEqual(deletePresetIn(ps, 'id1').map((p) => p.id), ['id2'])
  assert.deepEqual(deletePresetIn(ps, 'nope'), ps)
  // Inputs are not mutated.
  assert.equal(ps.length, 2)
}

console.log('test-widget-logic: ok')
