// Pure helpers for the OBS widget page (plain browser JS, no DOM access),
// so Node can test them: node scripts/test-widget-core.mjs

export const BRAND_ACCENT = '#c97df6'
export const VIEWS = ['card', 'strip', 'cover', 'text']
export const BAR_COUNTS = { card: 14, strip: 5, cover: 32, text: 4 }

// Timings of the show/hide logic, ms.
export const PAUSE_HIDE_MS = 1500
export const DISCONNECT_HIDE_MS = 5000
export const SPECTRUM_STALE_MS = 200

export const DEFAULT_SETTINGS = {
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
  anchor: 'bottom-left',
  lang: 'ru'
}

export const ANCHORS = [
  'top-left', 'top', 'top-right',
  'left', 'center', 'right',
  'bottom-left', 'bottom', 'bottom-right'
]

// Where the widget sits inside the (fixed-size) OBS source.
export function anchorOf(settings) {
  const a = settings && settings.anchor
  return ANCHORS.includes(a) ? a : DEFAULT_SETTINGS.anchor
}

// Dark plate of the strip / cover title plate when the backplate follows
// the cover (the card shows the blurred cover there instead).
export const DARK_PLATE = '#0e0f13'
export const DARK_TEXT = '#14121a'

// `?view=strip&preview=1` → { view: 'strip' | null, preview: true }.
export function parseQuery(search) {
  const q = new URLSearchParams(typeof search === 'string' ? search : '')
  const v = q.get('view')
  return { view: VIEWS.includes(v) ? v : null, preview: q.get('preview') === '1' }
}

// Seconds → 'm:ss', or 'h:mm:ss' from an hour up.
export function formatTime(sec) {
  const s = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

// Position now: the sent position plus the time since main received it
// (same machine clock), frozen while paused, clamped to the duration.
export function currentPosition(state, now) {
  if (!state) return 0
  const base = Number.isFinite(state.position) ? Math.max(0, state.position) : 0
  const at = Number.isFinite(state.at) ? state.at : now
  let pos = state.paused ? base : base + Math.max(0, now - at) / 1000
  if (state.duration > 0 && pos > state.duration) pos = state.duration
  return pos
}

export function progressFraction(state, now) {
  if (!state || !(state.duration > 0)) return 0
  return Math.min(1, Math.max(0, currentPosition(state, now) / state.duration))
}

// 32 bands (0..255, low frequencies first) → `count` values 0..1, each the
// average of its group, low frequencies first.
export function groupBands(bands, count) {
  const out = new Array(count).fill(0)
  if (!Array.isArray(bands) || bands.length === 0 || count <= 0) return out
  const n = bands.length
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * n) / count)
    const to = Math.max(from + 1, Math.floor(((i + 1) * n) / count))
    let sum = 0
    for (let j = from; j < to; j++) sum += Number(bands[j]) || 0
    // Squared: a linear dB scale keeps every bar in the upper half on loud
    // music; the curve leaves room for the peaks to stand out.
    const lin = Math.min(1, Math.max(0, sum / (to - from) / 255))
    out[i] = lin * lin
  }
  return out
}

// What the bars should aim at right now: the latest frame, or silence when
// paused or when frames stopped coming.
export function spectrumTarget(bands, count, lastFrameAt, paused, now) {
  if (paused || !bands || now - lastFrameAt > SPECTRUM_STALE_MS) return new Array(count).fill(0)
  return groupBands(bands, count)
}

// One animation step: fast attack, smooth release, frame-rate independent.
export function smoothBars(prev, target, dtMs) {
  const steps = Math.max(0, dtMs) / (1000 / 60)
  const attack = 1 - Math.pow(1 - 0.65, steps)
  const release = 1 - Math.pow(1 - 0.12, steps)
  return target.map((t, i) => {
    const p = Number.isFinite(prev[i]) ? prev[i] : 0
    const k = t > p ? attack : release
    const v = p + (t - p) * k
    return v < 0.002 ? 0 : v
  })
}

function isHex(v) {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)
}

function hexOr(v, fallback) {
  return isHex(v) ? v.toLowerCase() : fallback
}

// The main accent colour: brand violet, the user's own colour, or the
// cover's accent.
export function accentFor(settings, state) {
  if (settings && settings.accent === 'brand') return BRAND_ACCENT
  if (settings && settings.accent === 'custom') return hexOr(settings.accentColor, BRAND_ACCENT)
  const a = state && typeof state.accent === 'string' ? state.accent : ''
  return isHex(a) ? a : BRAND_ACCENT
}

// Both ends of the accent: c2 is null unless a custom gradient is on.
export function accentColors(settings, state) {
  const c1 = accentFor(settings, state)
  const grad = !!(settings && settings.accent === 'custom' && settings.accentGradient)
  return { c1, c2: grad ? hexOr(settings.accentColor2, c1) : null }
}

function rgbOf(hex) {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

// Linear mix of two '#rrggbb' colours, t in 0..1 → '#rrggbb'.
export function mixHex(a, b, t) {
  const k = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0))
  const pa = rgbOf(hexOr(a, BRAND_ACCENT))
  const pb = rgbOf(hexOr(b, BRAND_ACCENT))
  return (
    '#' +
    pa
      .map((v, i) => Math.round(v + (pb[i] - v) * k).toString(16).padStart(2, '0'))
      .join('')
  )
}

// Colour of each of `count` bars: c1 on the left → c2 on the right, by the
// bar's position. Without c2 every bar is c1.
export function barColors(c1, c2, count) {
  const out = []
  for (let i = 0; i < count; i++) out.push(c2 ? mixHex(c1, c2, count > 1 ? i / (count - 1) : 0) : hexOr(c1, BRAND_ACCENT))
  return out
}

// Ready-made solid backgrounds for streams with a plain dark or light look.
export const PLATE_DARK = '#16141c'
export const PLATE_LIGHT = '#f5f3f8'

// The backplate colours: { c1, c2, angle } (c2 === c1 for a solid colour),
// or null when the plate follows the cover.
export function plateColors(settings) {
  if (!settings) return null
  if (settings.plateMode === 'dark') return { c1: PLATE_DARK, c2: PLATE_DARK, angle: 135 }
  if (settings.plateMode === 'light') return { c1: PLATE_LIGHT, c2: PLATE_LIGHT, angle: 135 }
  if (settings.plateMode !== 'custom') return null
  const c1 = hexOr(settings.plateColor, DEFAULT_SETTINGS.plateColor)
  const c2 = settings.plateGradient ? hexOr(settings.plateColor2, c1) : c1
  const a = Number(settings.plateAngle)
  const angle = Number.isFinite(a) ? Math.min(345, Math.max(0, Math.round(a / 15) * 15)) : 135
  return { c1, c2, angle }
}

// WCAG relative luminance of '#rrggbb', 0..1.
export function luminance(hex) {
  const lin = rgbOf(hexOr(hex, '#000000')).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

// Text colour on a custom plate: 'dark' when the plate is light (relative
// luminance > 0.5, averaged over both gradient stops) and solid enough
// (opacity ≥ 50 %) to carry dark text; 'light' (white, as today) otherwise.
// `hex` is one colour or [c1, c2]; `plateOpacity` is the 0..100 setting.
export function textOnPlate(hex, plateOpacity) {
  const list = Array.isArray(hex) ? hex.filter(isHex) : isHex(hex) ? [hex] : []
  if (list.length === 0 || !(Number(plateOpacity) >= 50)) return 'light'
  const lum = list.reduce((sum, c) => sum + luminance(c), 0) / list.length
  return lum > 0.5 ? 'dark' : 'light'
}

export function strings(lang) {
  return lang === 'en'
    ? { next: 'Next: ', title: 'Track title', artist: 'Artist', nextTitle: 'Next track' }
    : { next: 'Далее: ', title: 'Название трека', artist: 'Исполнитель', nextTitle: 'Следующий трек' }
}

// Settings preview with nothing playing: a neutral sample track.
export function placeholderState(lang, now) {
  const s = strings(lang)
  return {
    id: '',
    title: s.title,
    artist: s.artist,
    cover: '',
    duration: 217,
    position: 102,
    paused: true,
    accent: BRAND_ACCENT,
    next: { title: s.nextTitle, artist: s.artist },
    at: now,
    placeholder: true
  }
}

// --- show / hide -----------------------------------------------------------

export function createShowModel() {
  return { lastId: null, changedAt: -Infinity, pausedAt: null, disconnectedAt: null }
}

// A `state` event arrived. Returns the next model and whether this is a new
// track (an id different from the last one shown; a reconnect resending
// the same id is not). `settings` needs showMode and hideOnPause.
export function applyState(model, state, now, settings) {
  const showMode = settings && settings.showMode
  const hideOnPause = !!(settings && settings.hideOnPause)
  const m = { ...model }
  if (!state) return { model: m, isNew: false }
  const first = m.lastId === null
  const isNew = state.id !== m.lastId
  if (isNew) {
    m.lastId = state.id
    m.changedAt = now
  }
  if (state.paused) {
    // Opened while already paused: hidden at once, no 1.5 s flash. A new
    // track loaded paused gets its own 1.5 s.
    if (m.pausedAt === null || isNew) m.pausedAt = first ? -Infinity : now
  } else {
    // Back from a pause that really hid the widget (hideOnPause on and the
    // pause lasted long enough): in onChange mode show it again for the
    // hold time. Without hideOnPause the pause hid nothing, so nothing
    // comes back.
    if (
      m.pausedAt !== null &&
      !isNew &&
      showMode === 'onChange' &&
      hideOnPause &&
      now - m.pausedAt >= PAUSE_HIDE_MS
    ) {
      m.changedAt = now
    }
    m.pausedAt = null
  }
  return { model: m, isNew }
}

export function setConnected(model, connected, now) {
  if (connected) return { ...model, disconnectedAt: null }
  return model.disconnectedAt === null ? { ...model, disconnectedAt: now } : model
}

export function isVisible(model, state, settings, preview, now) {
  if (preview) return true
  if (!state) return false
  if (model.disconnectedAt !== null && now - model.disconnectedAt >= DISCONNECT_HIDE_MS) return false
  if (settings.hideOnPause && state.paused && model.pausedAt !== null && now - model.pausedAt >= PAUSE_HIDE_MS) {
    return false
  }
  if (settings.showMode === 'onChange' && now - model.changedAt >= settings.holdSec * 1000) return false
  return true
}

// The track to draw when a running track-change animation is cut short (the
// view or the visualizer was rebuilt mid-swap): the swap target, or the
// latest state if it is the same track with fresher numbers. Without a
// pending swap the drawn track stays.
export function settleSwap(shown, pending, state) {
  if (!pending) return shown
  return state && state.id === pending.id ? state : pending
}
