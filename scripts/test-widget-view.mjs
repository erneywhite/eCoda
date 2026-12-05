// Tests for src/renderer/src/lib/widget-view.ts (OBS widget, renderer side)
// plus the i18n keys the Settings section uses. Node 23.6+ loads .ts directly.
// Run: node scripts/test-widget-view.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  BRAND_ACCENT,
  SWATCH_COVER_ACCENT,
  SWATCH_COVER_PLATE,
  WIDGET_LOOK_KEYS,
  WIDGET_VIEWS,
  cleanPresetName,
  defaultPresetName,
  lookEquals,
  presetSwatch,
  createThrottle,
  hiResCover,
  needsFullResend,
  normalizeColorInput,
  nowPlayingKey,
  obsSize,
  previewFit,
  spectrumWanted,
  swatchCss,
  widgetBase,
  widgetColorRows,
  widgetCover,
  widgetStatusLine,
  withPosition
} from '../src/renderer/src/lib/widget-view.ts'
import { translate } from '../src/renderer/src/i18n.ts'

const GUC = 'https://lh3.googleusercontent.com/abc=w120-h120-l90-rj'

function input(over = {}) {
  return {
    id: 'dQw4w9WgXcQ',
    title: 'Shelter',
    artist: 'Porter Robinson',
    cover: GUC,
    duration: 217.4,
    paused: false,
    accent: '#4BE8B5',
    next: { title: 'Washing Machine Heart', artist: 'Mitski' },
    ...over
  }
}

// ---- covers ----
assert.equal(hiResCover(GUC), 'https://lh3.googleusercontent.com/abc=w544-h544-l90-rj')
assert.equal(hiResCover('https://i.ytimg.com/vi/x/hq.jpg'), '')
assert.equal(widgetCover(GUC), 'https://lh3.googleusercontent.com/abc=w544-h544-l90-rj')
assert.equal(widgetCover('https://yt3.ggpht.com/x=w60-h60'), 'https://yt3.ggpht.com/x=w544-h544')
assert.equal(widgetCover('https://i.ytimg.com/vi/x/hq.jpg'), 'https://i.ytimg.com/vi/x/hq.jpg')
assert.equal(widgetCover('media://thumb/dQw4w9WgXcQ'), 'media://thumb/dQw4w9WgXcQ')
assert.equal(widgetCover(''), '')

// ---- payload ----
{
  const b = widgetBase(input())
  assert.equal(b.cover, 'https://lh3.googleusercontent.com/abc=w544-h544-l90-rj')
  assert.equal(b.accent, '#4be8b5')
  assert.deepEqual(b.next, { title: 'Washing Machine Heart', artist: 'Mitski' })
  assert.equal('position' in b, false)
  const full = withPosition(b, 42.5)
  assert.deepEqual(Object.keys(full).sort(), [
    'accent', 'artist', 'cover', 'duration', 'id', 'next', 'paused', 'position', 'title'
  ])
  assert.equal(full.position, 42.5)
  // Plain data: survives structured clone and JSON unchanged.
  assert.deepEqual(structuredClone(full), full)
  assert.notEqual(full.next, b.next)
  // Clamped to the duration, never negative / NaN.
  assert.equal(withPosition(b, 999).position, 217.4)
  assert.equal(withPosition(b, -3).position, 0)
  assert.equal(withPosition(b, Number.NaN).position, 0)
  assert.equal(withPosition(widgetBase(input({ duration: 0 })), 50).position, 50)
}
{
  // Bad accent → brand; missing next / empty next → null; bad numbers → 0.
  const b = widgetBase(input({ accent: 'violet', next: null, duration: Number.NaN }))
  assert.equal(b.accent, BRAND_ACCENT)
  assert.equal(b.next, null)
  assert.equal(b.duration, 0)
  assert.equal(widgetBase(input({ next: { title: '', artist: '' } })).next, null)
  assert.equal(widgetBase(input({ next: undefined })).next, null)
  assert.equal(widgetBase(input({ paused: true })).paused, true)
}

// ---- dedupe key ----
{
  const k = nowPlayingKey(widgetBase(input()))
  assert.equal(nowPlayingKey(widgetBase(input())), k)
  assert.equal(nowPlayingKey(null), 'null')
  // Sub-second duration jitter does not resend; everything shown does.
  assert.equal(nowPlayingKey(widgetBase(input({ duration: 217.2 }))), k)
  for (const over of [
    { id: 'aaaaaaaaaaa' },
    { title: 'X' },
    { artist: 'Y' },
    { cover: 'https://i.ytimg.com/vi/z/hq.jpg' },
    { duration: 100 },
    { paused: true },
    { accent: '#000000' },
    { next: null },
    { next: { title: 'Other', artist: 'Mitski' } }
  ]) {
    assert.notEqual(nowPlayingKey(widgetBase(input(over))), k, JSON.stringify(over))
  }
}

// ---- OBS size + preview fit ----
{
  const base = { card: { w: 480, h: 180 }, strip: { w: 820, h: 104 }, cover: { w: 340, h: 540 }, text: { w: 600, h: 140 } }
  assert.deepEqual(obsSize(base.card, 100), { w: 480, h: 180 })
  assert.deepEqual(obsSize(base.card, 150), { w: 720, h: 270 })
  assert.deepEqual(obsSize(base.strip, 85), { w: 700, h: 90 }) // 697 → 700, 88.4 → 90
  assert.deepEqual(obsSize(base.cover, 80), { w: 270, h: 430 }) // 272 → 270, 432 → 430
  assert.equal(obsSize(undefined, 100), null)
  assert.equal(obsSize({ w: 0, h: 10 }, 100), null)
  assert.equal(previewFit(480, 180, 480, 260), 1)
  assert.equal(previewFit(960, 180, 480, 260), 0.5)
  assert.equal(previewFit(340, 520, 480, 260), 0.5)
  assert.equal(previewFit(100, 100, 480, 260), 1) // never scaled up
  assert.equal(previewFit(0, 100, 480, 260), 1)
  assert.deepEqual(WIDGET_VIEWS, ['card', 'strip', 'cover', 'text'])
}

// ---- spectrum gate + resend ----
{
  const on = { running: true, clients: 1, visualizer: true, playing: true, analyser: true }
  assert.equal(spectrumWanted(on), true)
  for (const k of Object.keys(on)) {
    assert.equal(spectrumWanted({ ...on, [k]: k === 'clients' ? 0 : false }), false, k)
  }
  assert.equal(needsFullResend(null, { running: true, clients: 0 }), true)
  assert.equal(needsFullResend({ running: false, clients: 0 }, { running: true, clients: 0 }), true)
  assert.equal(needsFullResend({ running: true, clients: 0 }, { running: true, clients: 1 }), true)
  assert.equal(needsFullResend({ running: true, clients: 1 }, { running: true, clients: 2 }), false)
  assert.equal(needsFullResend({ running: true, clients: 2 }, { running: true, clients: 0 }), false)
  assert.equal(needsFullResend({ running: true, clients: 0 }, { running: false, clients: 0 }), false)
}

// ---- status line ----
{
  assert.deepEqual(widgetStatusLine(null), { key: 'settings.widget.status.starting', tone: 'muted', retry: false })
  assert.equal(widgetStatusLine({ running: true, error: null }).key, 'settings.widget.status.running')
  assert.equal(widgetStatusLine({ running: true, error: null }).tone, 'ok')
  assert.deepEqual(widgetStatusLine({ running: false, error: 'port-busy' }), {
    key: 'settings.widget.status.portBusy',
    tone: 'error',
    retry: true
  })
  assert.equal(widgetStatusLine({ running: false, error: 'failed' }).retry, true)
  assert.equal(widgetStatusLine({ running: false, error: null }).retry, false)
}

// ---- throttle ----
{
  let now = 0
  const sent = []
  const th = createThrottle((v) => sent.push([now, v]), 120, () => now)
  th.push(1) // leading
  now = 30
  th.push(2)
  now = 60
  th.push(3)
  assert.deepEqual(sent, [[0, 1]])
  th.flush() // slider released
  assert.deepEqual(sent, [[0, 1], [60, 3]])
  th.flush() // nothing pending
  assert.equal(sent.length, 2)
  now = 500
  th.push(4)
  assert.deepEqual(sent.at(-1), [500, 4])
  th.push(5)
  th.cancel()
  th.flush()
  assert.equal(sent.length, 3)
}
{
  // Trailing send with real timers: the last value of a burst always goes out.
  const sent = []
  const th = createThrottle((v) => sent.push(v), 40)
  th.push('a')
  th.push('b')
  th.push('c')
  await new Promise((r) => setTimeout(r, 90))
  assert.deepEqual(sent, ['a', 'c'])
}

// ---- colours ----
{
  assert.equal(normalizeColorInput('#AABBCC'), '#aabbcc')
  assert.equal(normalizeColorInput('#abc'), '')
  assert.equal(normalizeColorInput(''), '')
  assert.equal(normalizeColorInput(null), '')
  const off = { accent: 'cover', accentGradient: true, plateMode: 'cover', plateGradient: true }
  assert.deepEqual(widgetColorRows(off), {
    accentColor: false,
    accentColor2: false,
    plateColor: false,
    plateColor2: false,
    plateAngle: false
  })
  assert.deepEqual(widgetColorRows({ accent: 'custom', accentGradient: false, plateMode: 'custom', plateGradient: false }), {
    accentColor: true,
    accentColor2: false,
    plateColor: true,
    plateColor2: false,
    plateAngle: false
  })
  assert.deepEqual(widgetColorRows({ accent: 'custom', accentGradient: true, plateMode: 'custom', plateGradient: true }), {
    accentColor: true,
    accentColor2: true,
    plateColor: true,
    plateColor2: true,
    plateAngle: true
  })
  assert.equal(widgetColorRows({ accent: 'brand', accentGradient: true, plateMode: 'cover', plateGradient: false }).accentColor2, false)
  assert.equal(swatchCss('#112233', null), '#112233')
  assert.equal(swatchCss('#112233', '#445566', 45), 'linear-gradient(45deg, #112233, #445566)')
  assert.equal(swatchCss('#112233', 'bad', 45), '#112233')
  assert.equal(swatchCss('bad', null), BRAND_ACCENT)
}

// ---- presets ----
{
  // Same look keys as main.
  const main = readFileSync(new URL('../src/main/widget-logic.ts', import.meta.url), 'utf8')
  const block = /WIDGET_LOOK_KEYS = \[([\s\S]*?)\]/.exec(main)[1]
  assert.deepEqual([...block.matchAll(/'(\w+)'/g)].map((m) => m[1]), [...WIDGET_LOOK_KEYS])

  const look = {
    view: 'card',
    scale: 100,
    plate: 85,
    showNext: true,
    visualizer: true,
    accent: 'custom',
    accentColor: '#112233',
    accentGradient: true,
    accentColor2: '#445566',
    plateMode: 'custom',
    plateColor: '#000000',
    plateGradient: false,
    plateColor2: '#ffffff',
    plateAngle: 90
  }
  const settings = { ...look, enabled: true, showMode: 'onChange', holdSec: 9, hideOnPause: false }
  assert.equal(lookEquals(settings, look), true)
  assert.equal(lookEquals({ ...settings, accentColor: '#112233'.toUpperCase() }, look), true)
  assert.equal(lookEquals({ ...settings, holdSec: 30 }, look), true)
  assert.equal(lookEquals({ ...settings, scale: 105 }, look), false)
  assert.equal(lookEquals({ ...settings, plateGradient: true }, look), false)
  assert.equal(lookEquals(null, look), false)
  assert.equal(lookEquals(settings, undefined), false)
  // Fields the current mode ignores don't count.
  const coverLook = { ...look, accent: 'cover', plateMode: 'cover' }
  assert.equal(lookEquals({ ...coverLook, plateColor: '#ff0000', plateGradient: true, plateAngle: 45 }, coverLook), true)
  assert.equal(lookEquals({ ...coverLook, accentColor: '#ff0000', accentGradient: false }, coverLook), true)
  assert.equal(lookEquals({ ...coverLook, plateMode: 'custom' }, coverLook), false)
  assert.equal(lookEquals({ ...coverLook, accent: 'brand' }, coverLook), false)
  // Second colour / angle matter only with the gradient on.
  assert.equal(lookEquals({ ...settings, plateColor2: '#123456', plateAngle: 180 }, look), true)
  assert.equal(lookEquals({ ...settings, accentGradient: false, accentColor2: '#abcdef' }, { ...look, accentGradient: false }), true)
  assert.equal(lookEquals({ ...settings, accentColor2: '#abcdef' }, look), false)
  const plateGrad = { ...look, plateGradient: true }
  assert.equal(lookEquals({ ...plateGrad, plateAngle: 180 }, plateGrad), false)
  assert.equal(lookEquals({ ...plateGrad, plateColor2: '#123456' }, plateGrad), false)
  assert.equal(lookEquals({ ...settings, accentColor: '#999999' }, look), false)

  // Swatch: custom colours/gradients, brand, "from the cover".
  assert.deepEqual(presetSwatch(look), {
    plate: '#000000',
    accent: 'linear-gradient(90deg, #112233, #445566)'
  })
  assert.deepEqual(presetSwatch({ ...look, plateGradient: true, accentGradient: false }), {
    plate: 'linear-gradient(90deg, #000000, #ffffff)',
    accent: '#112233'
  })
  assert.equal(presetSwatch({ ...look, plateGradient: true, plateAngle: 225 }).plate, 'linear-gradient(225deg, #000000, #ffffff)')
  assert.deepEqual(presetSwatch({ ...look, accent: 'brand', plateMode: 'cover' }), {
    plate: SWATCH_COVER_PLATE,
    accent: BRAND_ACCENT
  })
  assert.equal(presetSwatch({ ...look, accent: 'cover' }).accent, SWATCH_COVER_ACCENT)

  // Default names skip the taken ones.
  const label = (n) => `Пресет ${n}`
  assert.equal(defaultPresetName([], label), 'Пресет 1')
  assert.equal(defaultPresetName(['Лето'], label), 'Пресет 2')
  assert.equal(defaultPresetName(['Пресет 2', 'пресет 3'], label), 'Пресет 4')

  // The name field.
  assert.equal(cleanPresetName('  Зима '), 'Зима')
  assert.equal(cleanPresetName('  '), null)
  assert.equal(cleanPresetName('a\tb'), 'a b')
  assert.equal(cleanPresetName('я'.repeat(60)), 'я'.repeat(40))
}

// ---- i18n ----
{
  const src = readFileSync(new URL('../src/renderer/src/App.svelte', import.meta.url), 'utf8')
  const used = new Set(['settings.section.stream'])
  for (const m of src.matchAll(/'(settings\.widget\.[\w.]+)'/g)) used.add(m[1])
  for (const m of ['always', 'onChange']) used.add('settings.widget.showMode.' + m)
  for (const a of ['cover', 'brand', 'custom']) used.add('settings.widget.accent.' + a)
  for (const m of ['cover', 'custom']) used.add('settings.widget.plateMode.' + m)
  for (const k of ['starting', 'running', 'portBusy', 'failed']) used.add('settings.widget.status.' + k)
  // Prefixes built in code, not keys themselves.
  for (const k of ['settings.widget.showMode.', 'settings.widget.accent.', 'settings.widget.plateMode.']) used.delete(k)
  assert.ok(used.size > 30, `found ${used.size} keys`)
  for (const k of used) {
    const ru = translate('ru', k)
    const en = translate('en', k)
    assert.notEqual(ru, k, `ru missing ${k}`)
    assert.notEqual(en, ru, `en missing or same as ru: ${k}`)
  }
  assert.ok(translate('ru', 'settings.widget.size', { w: 480, h: 180 }).includes('480 × 180'))
  assert.ok(translate('ru', 'settings.widget.status.portBusy').includes('47823–47832'))
}

console.log('test-widget-view: ok')
