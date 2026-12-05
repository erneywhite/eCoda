// Tests for src/renderer/src/lib/spectrum.ts (OBS widget visualizer bands).
// Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-spectrum.mjs
import assert from 'node:assert/strict'
import {
  ANALYSER_MAX_DB,
  ANALYSER_MIN_DB,
  BAND_COUNT,
  BAND_MAX_HZ,
  BAND_MIN_HZ,
  MIN_ANALYSER_GAIN,
  analyserRange,
  applyAnalyserRange,
  spectrumSilent,
  toBands,
  zeroBands
} from '../src/renderer/src/lib/spectrum.ts'

const RATE = 48000
const BINS = 1024 // fftSize 2048
const binOf = (hz) => Math.round((hz * BINS * 2) / RATE)

function tone(hz, level = 200) {
  const b = new Uint8Array(BINS)
  b[binOf(hz)] = level
  return b
}

// ---- toBands ----
{
  const silent = toBands(new Uint8Array(BINS), RATE)
  assert.equal(silent.length, BAND_COUNT)
  assert.ok(silent.every((v) => v === 0))
  assert.deepEqual(zeroBands(), silent)
  assert.equal(toBands(new Uint8Array(BINS), RATE, 8).length, 8)
}
{
  // A low tone lands in a low band, a high tone in a high band.
  const low = toBands(tone(60), RATE)
  const high = toBands(tone(10000), RATE)
  const iLow = low.findIndex((v) => v > 0)
  const iHigh = high.findIndex((v) => v > 0)
  assert.ok(iLow >= 0 && iLow < 8, `low tone band ${iLow}`)
  assert.ok(iHigh > 24, `high tone band ${iHigh}`)
  assert.equal(low[iLow], 200)
  // Max per band, not mean.
  const two = new Uint8Array(BINS)
  two[binOf(10000)] = 90
  two[binOf(10000) + 1] = 180
  assert.equal(Math.max(...toBands(two, RATE)), 180)
}
{
  // Every band maps to at least one bin and bands cover 40 Hz..16 kHz in order.
  for (let b = 0; b < BAND_COUNT; b++) {
    const lo = BAND_MIN_HZ * Math.pow(BAND_MAX_HZ / BAND_MIN_HZ, b / BAND_COUNT)
    const hi = BAND_MIN_HZ * Math.pow(BAND_MAX_HZ / BAND_MIN_HZ, (b + 1) / BAND_COUNT)
    const mid = Math.sqrt(lo * hi)
    const out = toBands(tone(mid, 100), RATE)
    assert.ok(out[b] === 100 || (b > 0 && out[b - 1] === 100) || out[b + 1] === 100, `band ${b} @${mid.toFixed(0)} Hz`)
  }
  // Below 40 Hz and above 16 kHz are ignored.
  assert.ok(toBands(tone(10), RATE).every((v) => v === 0))
  assert.ok(toBands(tone(20000), RATE).every((v) => v === 0))
  // Ints in 0..255 only.
  const noise = Uint8Array.from({ length: BINS }, (_, i) => (i * 37) % 256)
  const nb = toBands(noise, RATE)
  assert.ok(nb.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))
  // 44.1 kHz works too; empty input / bad rate give zeros.
  assert.equal(toBands(tone(1000), 44100).filter((v) => v > 0).length >= 1, true)
  assert.deepEqual(toBands(new Uint8Array(0), RATE), zeroBands())
  assert.deepEqual(toBands(tone(1000), 0), zeroBands())
}

// ---- analyserRange ----
{
  assert.deepEqual(analyserRange(1), { min: ANALYSER_MIN_DB, max: ANALYSER_MAX_DB })
  // Slider 20% = gain 0.04 → -27.96 dB: the window moves down by that much.
  const r = analyserRange(0.04)
  assert.equal(r.min, -112.96)
  assert.equal(r.max, -47.96)
  assert.equal(r.max - r.min, ANALYSER_MAX_DB - ANALYSER_MIN_DB)
  // Half amplitude = -6.02 dB.
  assert.deepEqual(analyserRange(0.5), { min: -91.02, max: -26.02 })
  // Clamped: never below -60 dB, never above full scale; garbage → full scale.
  assert.deepEqual(analyserRange(0), { min: ANALYSER_MIN_DB - 60, max: ANALYSER_MAX_DB - 60 })
  assert.deepEqual(analyserRange(1e-9), analyserRange(MIN_ANALYSER_GAIN))
  assert.deepEqual(analyserRange(1.5), analyserRange(1))
  assert.deepEqual(analyserRange(Number.NaN), analyserRange(1))
}

// ---- spectrumSilent ----
{
  assert.equal(spectrumSilent(1, false), false)
  assert.equal(spectrumSilent(0.04, false), false)
  assert.equal(spectrumSilent(0.5, true), true)
  assert.equal(spectrumSilent(0, false), true)
  assert.equal(spectrumSilent(MIN_ANALYSER_GAIN, false), true)
  assert.equal(spectrumSilent(Number.NaN, false), true)
}

// ---- applyAnalyserRange: setter order never lets min >= max ----
{
  // A strict stand-in for AnalyserNode: each setter throws like the real one.
  function fakeNode(min, max) {
    let lo = min
    let hi = max
    let writes = 0
    return {
      get minDecibels() {
        return lo
      },
      set minDecibels(v) {
        if (v >= hi) throw new RangeError('IndexSizeError')
        lo = v
        writes++
      },
      get maxDecibels() {
        return hi
      },
      set maxDecibels(v) {
        if (v <= lo) throw new RangeError('IndexSizeError')
        hi = v
        writes++
      },
      get writes() {
        return writes
      }
    }
  }
  // Far down (window no longer overlaps the old one), then far back up.
  const n = fakeNode(ANALYSER_MIN_DB, ANALYSER_MAX_DB)
  const low = analyserRange(MIN_ANALYSER_GAIN)
  assert.equal(applyAnalyserRange(n, low), true)
  assert.equal(n.minDecibels, low.min)
  assert.equal(n.maxDecibels, low.max)
  assert.equal(applyAnalyserRange(n, analyserRange(1)), true)
  assert.equal(n.minDecibels, ANALYSER_MIN_DB)
  assert.equal(n.maxDecibels, ANALYSER_MAX_DB)
  // Small steps both ways.
  for (const g of [0.9, 0.5, 0.04, 0.2, 1, 0.01, 0.6]) {
    applyAnalyserRange(n, analyserRange(g))
    assert.deepEqual({ min: n.minDecibels, max: n.maxDecibels }, analyserRange(g))
  }
  // Same range again: nothing written.
  const before = n.writes
  assert.equal(applyAnalyserRange(n, analyserRange(0.6)), false)
  assert.equal(n.writes, before)
  assert.equal(zeroBands().length, BAND_COUNT)
}

console.log('test-spectrum: ok')
