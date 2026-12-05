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
  lang: 'ru'
}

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

export function accentFor(settings, state) {
  if (settings && settings.accent === 'brand') return BRAND_ACCENT
  const a = state && typeof state.accent === 'string' ? state.accent : ''
  return /^#[0-9a-f]{6}$/i.test(a) ? a : BRAND_ACCENT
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
