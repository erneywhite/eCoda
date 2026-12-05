// Audio spectrum for the OBS widget visualizer. Pure: the renderer feeds it
// AnalyserNode.getByteFrequencyData() output; the widget page groups the 32
// bands further for its own bar count.

export const BAND_COUNT = 32
export const BAND_MIN_HZ = 40
export const BAND_MAX_HZ = 16000

// The analyser is set to this range (App applies it): byte 0 = -85 dB, 255 = -20 dB.
// The defaults (-100..-30) saturate on mastered music: most bins sit above
// -30 dB, so every bar was pinned at the top.
export const ANALYSER_MIN_DB = -85
export const ANALYSER_MAX_DB = -20
const BYTES_PER_DB = 255 / (ANALYSER_MAX_DB - ANALYSER_MIN_DB)

export function zeroBands(bandCount = BAND_COUNT): number[] {
  return new Array<number>(bandCount).fill(0)
}

// Log-spaced bands from ~40 Hz to 16 kHz, low frequencies first. Each band
// takes the loudest bin in its range (max reads better as a bar than a mean:
// a single strong tone should move its bar). `bytes` has fftSize/2 bins,
// bin i centred near i * sampleRate / fftSize.
export function toBands(bytes: ArrayLike<number>, sampleRate: number, bandCount = BAND_COUNT): number[] {
  const out = zeroBands(bandCount)
  const bins = bytes.length
  if (bins === 0 || !(sampleRate > 0) || bandCount <= 0) return out
  const binHz = sampleRate / (bins * 2)
  const top = Math.min(BAND_MAX_HZ, sampleRate / 2)
  const ratio = Math.pow(top / BAND_MIN_HZ, 1 / bandCount)
  for (let b = 0; b < bandCount; b++) {
    const lo = BAND_MIN_HZ * Math.pow(ratio, b)
    const hi = lo * ratio
    let from = Math.floor(lo / binHz)
    let to = Math.ceil(hi / binHz) - 1
    if (to < from) to = from
    from = Math.max(0, Math.min(bins - 1, from))
    to = Math.max(from, Math.min(bins - 1, to))
    let max = 0
    for (let i = from; i <= to; i++) {
      const v = bytes[i]
      if (v > max) max = v
    }
    out[b] = max
  }
  return out
}

// The analyser taps the graph after element.volume, so the bars would shrink
// with the volume slider. Adds back -20·log10(gain) dB on the analyser's byte
// scale. Silent bands (0) stay 0; gain ≈ 0 (or muted, passed as 0) → zeros.
export function compensateVolume(bands: readonly number[], gain: number): number[] {
  if (!(gain > 0.001)) return bands.map(() => 0)
  const add = gain >= 1 ? 0 : -20 * Math.log10(gain) * BYTES_PER_DB
  return bands.map((v) => {
    if (!(v > 0)) return 0
    return Math.max(0, Math.min(255, Math.round(v + add)))
  })
}
