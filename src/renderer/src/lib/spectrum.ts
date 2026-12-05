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
// with the volume slider, and quiet bands would fall below minDecibels and be
// lost before any later correction could add them back. Instead the
// analyser's dB window moves down by the master gain: -85..-20 dB at full
// volume becomes -85+20·log10(g)..-20+20·log10(g) at gain g, so the bytes
// come out the same at any volume. Gain is clamped to 1e-3..1.
export const MIN_ANALYSER_GAIN = 1e-3

export function analyserRange(gain: number): { min: number; max: number } {
  const g = Number.isFinite(gain) ? Math.min(1, Math.max(MIN_ANALYSER_GAIN, gain)) : 1
  const shift = 20 * Math.log10(g)
  // Rounded to 0.01 dB so float noise doesn't count as a change.
  const r = (v: number): number => Math.round(v * 100) / 100
  return { min: r(ANALYSER_MIN_DB + shift), max: r(ANALYSER_MAX_DB + shift) }
}

// Muted or (almost) zero gain: nothing to show, the page gets zeros.
export function spectrumSilent(gain: number, muted: boolean): boolean {
  return muted || !(gain > MIN_ANALYSER_GAIN)
}

// Writes a range to an AnalyserNode-like object. The setters throw
// IndexSizeError whenever min >= max at any step, so the order matters:
// moving the window up past the current max sets max first, otherwise min
// goes first. Returns false when the node already has this range.
export function applyAnalyserRange(
  node: { minDecibels: number; maxDecibels: number },
  range: { min: number; max: number }
): boolean {
  if (node.minDecibels === range.min && node.maxDecibels === range.max) return false
  if (range.min >= node.maxDecibels) {
    node.maxDecibels = range.max
    node.minDecibels = range.min
  } else {
    node.minDecibels = range.min
    node.maxDecibels = range.max
  }
  return true
}
