// Tests for src/main/widget/widget-core.js (the OBS widget page's pure
// helpers): time formatting, position interpolation, band grouping and
// smoothing, accent choice and the show/hide state machine.
// Run: node scripts/test-widget-core.mjs
import assert from 'node:assert/strict'
import {
  BAR_COUNTS,
  BRAND_ACCENT,
  DISCONNECT_HIDE_MS,
  PAUSE_HIDE_MS,
  DARK_PLATE,
  DEFAULT_SETTINGS,
  accentColors,
  accentFor,
  applyState,
  barColors,
  luminance,
  mixHex,
  plateColors,
  textOnPlate,
  createShowModel,
  currentPosition,
  formatTime,
  groupBands,
  isVisible,
  parseQuery,
  placeholderState,
  progressFraction,
  setConnected,
  settleSwap,
  smoothBars,
  spectrumTarget,
  strings,
  anchorOf,
  ANCHORS
} from '../src/main/widget/widget-core.js'

// Query.
{
  assert.deepEqual(parseQuery('?view=strip&preview=1'), { view: 'strip', preview: true })
  assert.deepEqual(parseQuery('?view=huge'), { view: null, preview: false })
  assert.deepEqual(parseQuery(''), { view: null, preview: false })
  assert.deepEqual(parseQuery('?preview=true'), { view: null, preview: false })
}

// Time formatting.
{
  assert.equal(formatTime(0), '0:00')
  assert.equal(formatTime(5.9), '0:05')
  assert.equal(formatTime(62), '1:02')
  assert.equal(formatTime(217), '3:37')
  assert.equal(formatTime(3600), '1:00:00')
  assert.equal(formatTime(3725), '1:02:05')
  assert.equal(formatTime(-3), '0:00')
  assert.equal(formatTime(NaN), '0:00')
}

// Position interpolation.
{
  const s = { position: 10, at: 1000, paused: false, duration: 100 }
  assert.equal(currentPosition(s, 1000), 10)
  assert.equal(currentPosition(s, 3500), 12.5)
  assert.equal(currentPosition({ ...s, paused: true }, 9000), 10)
  assert.equal(currentPosition(s, 1000 + 500_000), 100, 'clamped to duration')
  assert.equal(currentPosition({ ...s, duration: 0 }, 21000), 30, 'no clamp when duration unknown')
  assert.equal(currentPosition(s, 500), 10, 'clock behind `at` never goes backwards')
  assert.equal(currentPosition(null, 1), 0)
  assert.equal(progressFraction(s, 41000), 0.5)
  assert.equal(progressFraction({ ...s, duration: 0 }, 41000), 0)
}

// Band grouping: low frequencies first, averages, 0..1.
{
  const bands = Array.from({ length: 32 }, (_, i) => i * 8)
  const four = groupBands(bands, 4)
  assert.equal(four.length, 4)
  // group 0 = bands 0..7 → avg 28, squared by the display curve
  assert.ok(Math.abs(four[0] - (28 / 255) ** 2) < 1e-9)
  assert.ok(four[0] < four[1] && four[1] < four[2] && four[2] < four[3])
  assert.deepEqual(groupBands(new Array(32).fill(255), 32), new Array(32).fill(1))
  assert.equal(groupBands(new Array(32).fill(255), 14).length, 14)
  assert.ok(groupBands(new Array(32).fill(255), 14).every((v) => v === 1))
  assert.equal(groupBands(bands, 5).length, 5)
  assert.deepEqual(groupBands(null, 3), [0, 0, 0])
  for (const n of Object.values(BAR_COUNTS)) assert.equal(groupBands(bands, n).length, n)
  assert.deepEqual(BAR_COUNTS, { card: 14, strip: 5, cover: 32, text: 4 })
}

// Target: silence when paused or when frames stopped coming.
{
  const b = new Array(32).fill(255)
  assert.deepEqual(spectrumTarget(b, 4, 1000, false, 1100), [1, 1, 1, 1])
  assert.deepEqual(spectrumTarget(b, 4, 1000, true, 1100), [0, 0, 0, 0])
  assert.deepEqual(spectrumTarget(b, 4, 1000, false, 1300), [0, 0, 0, 0])
  assert.deepEqual(spectrumTarget(null, 2, 1000, false, 1001), [0, 0])
}

// Smoothing: fast attack, slower release, settles at the target.
{
  const up = smoothBars([0], [1], 16.7)[0]
  const down = 1 - smoothBars([1], [0], 16.7)[0]
  assert.ok(up > 0.5, 'attack is fast')
  assert.ok(down < 0.2, 'release is smooth')
  let v = [0.8]
  for (let i = 0; i < 200; i++) v = smoothBars(v, [0], 16.7)
  assert.equal(v[0], 0, 'decays to zero')
  // Frame-rate independent: two half steps ≈ one full step.
  const one = smoothBars([0], [1], 33.4)[0]
  const two = smoothBars(smoothBars([0], [1], 16.7), [1], 16.7)[0]
  assert.ok(Math.abs(one - two) < 1e-9)
  // A missing previous value counts as 0 (bars just created).
  assert.deepEqual(smoothBars([], [0.5], 16.7), smoothBars([0], [0.5], 16.7))
}

// Accent.
{
  assert.equal(accentFor({ accent: 'brand' }, { accent: '#112233' }), BRAND_ACCENT)
  assert.equal(accentFor({ accent: 'cover' }, { accent: '#112233' }), '#112233')
  assert.equal(accentFor({ accent: 'cover' }, { accent: 'red' }), BRAND_ACCENT)
  assert.equal(accentFor({ accent: 'cover' }, null), BRAND_ACCENT)
}

// Strings and the preview placeholder.
{
  assert.equal(strings('ru').next, 'Далее: ')
  assert.equal(strings('en').next, 'Next: ')
  const p = placeholderState('ru', 5)
  assert.equal(p.title, 'Название трека')
  assert.equal(p.artist, 'Исполнитель')
  assert.equal(p.cover, '')
  assert.equal(placeholderState('en', 5).title, 'Track title')
}

// Show/hide state machine.
{
  const always = { showMode: 'always', holdSec: 12, hideOnPause: true }
  const onChange = { showMode: 'onChange', holdSec: 10, hideOnPause: true }
  const playing = (id) => ({ id, paused: false })
  const paused = (id) => ({ id, paused: true })

  // No track: hidden, except the preview.
  let m = createShowModel()
  assert.equal(isVisible(m, null, always, false, 0), false)
  assert.equal(isVisible(m, null, always, true, 0), true)

  // always: visible while a track plays.
  let r = applyState(m, playing('a'), 1000, always)
  assert.equal(r.isNew, true)
  m = r.model
  assert.equal(isVisible(m, playing('a'), always, false, 1_000_000), true)

  // Same id again (e.g. after a reconnect) is not a new track.
  r = applyState(m, playing('a'), 2000, always)
  assert.equal(r.isNew, false)
  m = r.model

  // Pause: visible for 1.5 s, then hidden (hideOnPause); back on play.
  r = applyState(m, paused('a'), 10_000, always)
  m = r.model
  assert.equal(isVisible(m, paused('a'), always, false, 10_000 + PAUSE_HIDE_MS - 1), true)
  assert.equal(isVisible(m, paused('a'), always, false, 10_000 + PAUSE_HIDE_MS), false)
  assert.equal(isVisible(m, paused('a'), { ...always, hideOnPause: false }, false, 99_999), true)
  assert.equal(isVisible(m, paused('a'), always, true, 99_999), true, 'preview ignores hideOnPause')
  r = applyState(m, playing('a'), 20_000, always)
  m = r.model
  assert.equal(m.pausedAt, null)
  assert.equal(isVisible(m, playing('a'), always, false, 20_001), true)

  // A page opened while the music is paused stays hidden (no flash).
  let fresh = applyState(createShowModel(), paused('z'), 500, always).model
  assert.equal(isVisible(fresh, paused('z'), always, false, 501), false)

  // onChange: shown for holdSec after a new track, then hidden.
  let c = applyState(createShowModel(), playing('a'), 0, onChange).model
  assert.equal(isVisible(c, playing('a'), onChange, false, 9_999), true)
  assert.equal(isVisible(c, playing('a'), onChange, false, 10_000), false)
  const r2 = applyState(c, playing('b'), 30_000, onChange)
  assert.equal(r2.isNew, true)
  c = r2.model
  assert.equal(isVisible(c, playing('b'), onChange, false, 35_000), true)
  assert.equal(isVisible(c, playing('b'), onChange, false, 40_000), false)
  // A resend of the same track doesn't restart the hold.
  c = applyState(c, playing('b'), 41_000, onChange).model
  assert.equal(isVisible(c, playing('b'), onChange, false, 41_001), false)
  // Back from a long pause: shown again for the hold time.
  c = applyState(c, paused('b'), 50_000, onChange).model
  c = applyState(c, playing('b'), 60_000, onChange).model
  assert.equal(isVisible(c, playing('b'), onChange, false, 61_000), true)
  assert.equal(isVisible(c, playing('b'), onChange, false, 70_000), false)
  // A short pause (< 1.5 s) doesn't.
  c = applyState(c, paused('b'), 80_000, onChange).model
  c = applyState(c, playing('b'), 80_500, onChange).model
  assert.equal(isVisible(c, playing('b'), onChange, false, 80_600), false)

  // onChange without hideOnPause: a pause hides nothing, so play after a
  // long pause doesn't bring the widget back.
  const onChangeKeep = { ...onChange, hideOnPause: false }
  let k = applyState(createShowModel(), playing('a'), 0, onChangeKeep).model
  assert.equal(isVisible(k, playing('a'), onChangeKeep, false, 10_000), false)
  k = applyState(k, paused('a'), 20_000, onChangeKeep).model
  k = applyState(k, playing('a'), 22_000, onChangeKeep).model
  assert.equal(isVisible(k, playing('a'), onChangeKeep, false, 22_001), false)
  assert.equal(k.changedAt, 0)

  // Disconnect: the last frame stays for 5 s, then hides; reconnect restores.
  let d = applyState(createShowModel(), playing('a'), 0, always).model
  d = setConnected(d, false, 1000)
  d = setConnected(d, false, 3000) // a second error doesn't restart the clock
  assert.equal(d.disconnectedAt, 1000)
  assert.equal(isVisible(d, playing('a'), always, false, 1000 + DISCONNECT_HIDE_MS - 1), true)
  assert.equal(isVisible(d, playing('a'), always, false, 1000 + DISCONNECT_HIDE_MS), false)
  d = setConnected(d, true, 9000)
  assert.equal(isVisible(d, playing('a'), always, false, 9001), true)

  // applyState doesn't mutate the model it was given.
  const m0 = createShowModel()
  applyState(m0, playing('q'), 1, always)
  assert.equal(m0.lastId, null)
  // null state keeps the last id (so a later resend isn't "new").
  const kept = applyState(applyState(m0, playing('q'), 1, always).model, null, 2, always)
  assert.equal(kept.model.lastId, 'q')
  assert.equal(applyState(kept.model, playing('q'), 3, always).isNew, false)
}

// A swap cut short by a rebuild settles on the new track.
{
  const oldT = { id: 'old', position: 1 }
  const nextT = { id: 'new', position: 0 }
  const fresher = { id: 'new', position: 0.4 }
  assert.equal(settleSwap(oldT, null, fresher), oldT, 'no swap running: keep')
  assert.equal(settleSwap(oldT, nextT, fresher), fresher, 'same id: latest state')
  assert.equal(settleSwap(oldT, nextT, null), nextT, 'stopped mid-swap: swap target')
  assert.equal(settleSwap(oldT, nextT, { id: 'third' }), nextT)
}

// Custom accent, gradients, plate colours, text on the plate.
{
  const custom = { accent: 'custom', accentColor: '#FF0000', accentGradient: false, accentColor2: '#0000ff' }
  assert.equal(accentFor(custom, { accent: '#112233' }), '#ff0000')
  assert.equal(accentFor({ accent: 'custom', accentColor: 'bad' }, null), BRAND_ACCENT)
  assert.deepEqual(accentColors(custom, null), { c1: '#ff0000', c2: null })
  assert.deepEqual(accentColors({ ...custom, accentGradient: true }, null), { c1: '#ff0000', c2: '#0000ff' })
  // A gradient flag without the custom accent does nothing.
  assert.deepEqual(accentColors({ accent: 'brand', accentGradient: true, accentColor2: '#0000ff' }, null), {
    c1: BRAND_ACCENT,
    c2: null
  })
  assert.deepEqual(accentColors({ accent: 'cover', accentGradient: true }, { accent: '#123456' }), {
    c1: '#123456',
    c2: null
  })

  assert.equal(mixHex('#000000', '#ffffff', 0), '#000000')
  assert.equal(mixHex('#000000', '#ffffff', 1), '#ffffff')
  assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080')
  assert.equal(mixHex('#ff0000', '#0000ff', 2), '#0000ff')
  assert.deepEqual(barColors('#000000', '#ffffff', 3), ['#000000', '#808080', '#ffffff'])
  assert.deepEqual(barColors('#ff0000', null, 2), ['#ff0000', '#ff0000'])
  assert.deepEqual(barColors('#ff0000', '#0000ff', 1), ['#ff0000'])
  const b14 = barColors('#c97df6', '#ff6dc8', 14)
  assert.equal(b14.length, 14)
  assert.equal(b14[0], '#c97df6')
  assert.equal(b14[13], '#ff6dc8')

  assert.equal(plateColors({ plateMode: 'cover', plateColor: '#ffffff' }), null)
  assert.equal(plateColors(null), null)
  assert.deepEqual(plateColors({ plateMode: 'custom', plateColor: '#AABBCC', plateGradient: false, plateAngle: 90 }), {
    c1: '#aabbcc',
    c2: '#aabbcc',
    angle: 90
  })
  assert.deepEqual(
    plateColors({ plateMode: 'custom', plateColor: '#111111', plateGradient: true, plateColor2: '#222222', plateAngle: 400 }),
    { c1: '#111111', c2: '#222222', angle: 345 }
  )
  assert.deepEqual(plateColors({ plateMode: 'custom', plateColor: 'x', plateAngle: 'y' }), {
    c1: DEFAULT_SETTINGS.plateColor,
    c2: DEFAULT_SETTINGS.plateColor,
    angle: 135
  })
  assert.equal(DARK_PLATE, '#0e0f13')

  assert.equal(luminance('#000000'), 0)
  assert.ok(Math.abs(luminance('#ffffff') - 1) < 1e-9)
  // White text on dark plates, dark text on light ones (opacity >= 50%).
  assert.equal(textOnPlate('#16141c', 85), 'light')
  assert.equal(textOnPlate('#ffffff', 85), 'dark')
  assert.equal(textOnPlate('#f5e6a8', 50), 'dark')
  assert.equal(textOnPlate('#ffffff', 45), 'light', 'a see-through plate keeps white text')
  assert.equal(textOnPlate('#ff0000', 100), 'light', 'pure red: luminance 0.21')
  assert.equal(textOnPlate('#bcbcbc', 100), 'dark', 'luminance ~0.50')
  assert.equal(textOnPlate('#b9b9b9', 100), 'light', 'luminance ~0.49')
  // Gradient: the average of the two stops decides.
  assert.equal(textOnPlate(['#ffffff', '#000000'], 100), 'light')
  assert.equal(textOnPlate(['#ffffff', '#dddddd'], 100), 'dark')
  assert.equal(textOnPlate(['#ffffff', 'junk'], 100), 'dark')
  assert.equal(textOnPlate('junk', 100), 'light')
  assert.equal(textOnPlate([], 100), 'light')
}

// Anchor: valid values pass, anything else → bottom-left.
{
  assert.equal(anchorOf({ anchor: 'top-right' }), 'top-right')
  assert.equal(anchorOf({ anchor: 'x' }), 'bottom-left')
  assert.equal(anchorOf(null), 'bottom-left')
  assert.equal(ANCHORS.length, 9)
}

// Ready-made light background turns the text dark; dark keeps it white.
{
  const l = plateColors({ plateMode: 'light' })
  assert.equal(textOnPlate([l.c1, l.c2], 85), 'dark')
  const d = plateColors({ plateMode: 'dark' })
  assert.equal(textOnPlate([d.c1, d.c2], 85), 'light')
  assert.equal(plateColors({ plateMode: 'cover' }), null)
}

console.log('test-widget-core: ok')
