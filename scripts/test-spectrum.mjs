// Tests for src/renderer/src/lib/spectrum.ts (OBS widget visualizer bands).
// Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-spectrum.mjs
import assert from 'node:assert/strict'
import {
  BAND_COUNT,
  BAND_MAX_HZ,
  BAND_MIN_HZ,
  compensateVolume,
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

// ---- compensateVolume ----
{
  const bands = [0, 10, 100, 250]
  assert.deepEqual(compensateVolume(bands, 1), bands)
  // Half amplitude = -6.02 dB → +6.02 * 255/70 ≈ +21.9 bytes.
  assert.deepEqual(compensateVolume(bands, 0.5), [0, 32, 122, 255])
  // Silent bands stay silent, muted / zero gain → zeros.
  assert.deepEqual(compensateVolume(bands, 0), [0, 0, 0, 0])
  assert.deepEqual(compensateVolume(bands, 0.0001), [0, 0, 0, 0])
  assert.deepEqual(compensateVolume(bands, Number.NaN), [0, 0, 0, 0])
  // 10% slider = gain 0.01 → +40 dB ≈ +146 bytes, clamped at 255.
  assert.deepEqual(compensateVolume([50, 150], 0.01), [196, 255])
  // Gain above 1 never lowers the bars.
  assert.deepEqual(compensateVolume([50], 1.5), [50])
  assert.equal(compensateVolume(zeroBands(), 0.3).length, BAND_COUNT)
}

console.log('test-spectrum: ok')
