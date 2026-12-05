// OBS widget, renderer side (pure): the now-playing payload pushed to main,
// its dedupe key, the OBS source size hint, the preview fit and a small
// throttle for the Settings sliders. Types mirror src/preload/index.d.ts.

export type WidgetView = 'card' | 'strip' | 'cover' | 'text'

export interface WidgetNowPlaying {
  id: string
  title: string
  artist: string
  cover: string
  duration: number
  position: number
  paused: boolean
  accent: string
  next: { title: string; artist: string } | null
}

// Everything but the position: the position changes every frame and is
// interpolated by the widget page from {position, at, paused}.
export type WidgetNowPlayingBase = Omit<WidgetNowPlaying, 'position'>

export const WIDGET_VIEWS: WidgetView[] = ['card', 'strip', 'cover', 'text']
export const BRAND_ACCENT = '#c97df6'
export const WIDGET_HEARTBEAT_MS = 5000
export const WIDGET_SLIDER_THROTTLE_MS = 120
export const SPECTRUM_INTERVAL_MS = 33

// googleusercontent / ggpht covers carry their size in a `=wN-hN` suffix;
// OBS shows the cover up to 300 px, so ask for the big one. Anything else
// (i.ytimg.com, media://thumb) passes through. Same rule as the Now-playing
// column in App.svelte.
export function hiResCover(url: string): string {
  if (!/^https:\/\/[^/]*(googleusercontent\.com|ggpht\.com)\//.test(url)) return ''
  return url.replace(/=w\d+-h\d+/, '=w544-h544')
}

export function widgetCover(url: string): string {
  if (!url) return ''
  return hiResCover(url) || url
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

export interface NowPlayingInput {
  id: string
  title: string
  artist: string
  // Already passed through thumbnailFor(): https URL or media://thumb/<id>.
  cover: string
  duration: number
  paused: boolean
  accent: string
  // The track that plays next, or null (repeat-one, end of the list).
  next: { title?: string; artist?: string } | null | undefined
}

// Builds a plain, clone-safe object field by field (never pass Svelte state
// proxies over IPC).
export function widgetBase(input: NowPlayingInput): WidgetNowPlayingBase {
  const next = input.next
  return {
    id: str(input.id),
    title: str(input.title),
    artist: str(input.artist),
    cover: widgetCover(str(input.cover)),
    duration: num(input.duration),
    paused: !!input.paused,
    accent: /^#[0-9a-f]{6}$/i.test(input.accent) ? input.accent.toLowerCase() : BRAND_ACCENT,
    next: next && (str(next.title) || str(next.artist)) ? { title: str(next.title), artist: str(next.artist) } : null
  }
}

export function nowPlayingKey(base: WidgetNowPlayingBase | null): string {
  if (!base) return 'null'
  const n = base.next
  return JSON.stringify([
    base.id,
    base.title,
    base.artist,
    base.cover,
    Math.round(base.duration),
    base.paused,
    base.accent,
    n ? [n.title, n.artist] : null
  ])
}

export function withPosition(base: WidgetNowPlayingBase, position: number): WidgetNowPlaying {
  let p = num(position)
  if (base.duration > 0 && p > base.duration) p = base.duration
  return {
    id: base.id,
    title: base.title,
    artist: base.artist,
    cover: base.cover,
    duration: base.duration,
    position: p,
    paused: base.paused,
    accent: base.accent,
    next: base.next ? { title: base.next.title, artist: base.next.artist } : null
  }
}

// "Размер источника в OBS": the base size scaled, rounded to 10 px.
export function obsSize(base: { w: number; h: number } | undefined, scale: number): { w: number; h: number } | null {
  if (!base || !(base.w > 0) || !(base.h > 0)) return null
  const k = (Number.isFinite(scale) ? scale : 100) / 100
  return { w: Math.round((base.w * k) / 10) * 10, h: Math.round((base.h * k) / 10) * 10 }
}

// The preview iframe has the real OBS source size and is scaled down
// (never up) to fit its box.
export function previewFit(w: number, h: number, boxW: number, boxH: number): number {
  if (!(w > 0) || !(h > 0) || !(boxW > 0) || !(boxH > 0)) return 1
  return Math.min(1, boxW / w, boxH / h)
}

// `<input type="color">` value → '#rrggbb' lower-case, or '' (ignored).
export function normalizeColorInput(raw: unknown): string {
  return typeof raw === 'string' && /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : ''
}

// Which colour controls the «Цвета» group shows for the current settings.
export interface WidgetColorRows {
  accentColor: boolean
  accentColor2: boolean
  plateColor: boolean
  plateColor2: boolean
  plateAngle: boolean
}

export function widgetColorRows(s: {
  accent: string
  accentGradient: boolean
  plateMode: string
  plateGradient: boolean
}): WidgetColorRows {
  const accent = s.accent === 'custom'
  const plate = s.plateMode === 'custom'
  return {
    accentColor: accent,
    accentColor2: accent && !!s.accentGradient,
    plateColor: plate,
    plateColor2: plate && !!s.plateGradient,
    plateAngle: plate && !!s.plateGradient
  }
}

// CSS for a small swatch showing a colour or a gradient (Settings only).
export function swatchCss(c1: string, c2: string | null, angle = 90): string {
  const a = normalizeColorInput(c1) || BRAND_ACCENT
  const b = c2 === null ? '' : normalizeColorInput(c2)
  return b ? `linear-gradient(${Number.isFinite(angle) ? angle : 90}deg, ${a}, ${b})` : a
}

// ---- saved looks (presets) ----
// Same keys as WIDGET_LOOK_KEYS in src/main/widget-logic.ts.
export const WIDGET_LOOK_KEYS = [
  'view',
  'scale',
  'plate',
  'showNext',
  'visualizer',
  'accent',
  'accentColor',
  'accentGradient',
  'accentColor2',
  'plateMode',
  'plateColor',
  'plateGradient',
  'plateColor2',
  'plateAngle',
  'anchor'
] as const

export const WIDGET_PRESET_CAP = 20
export const WIDGET_PRESET_NAME_MAX = 40

type LookLike = Partial<Record<(typeof WIDGET_LOOK_KEYS)[number], unknown>>

// Look fields the widget actually uses for this look. Colour fields that
// the current mode ignores (custom accent / plate colours while the cover
// or brand colour is used, the second colour and the angle with the
// gradient off) are left out, mirroring accentColors()/plateColors() in
// src/main/widget/widget-core.js.
function lookKeysInUse(l: LookLike): (typeof WIDGET_LOOK_KEYS)[number][] {
  const accentCustom = l.accent === 'custom'
  const plateCustom = l.plateMode === 'custom'
  return WIDGET_LOOK_KEYS.filter((k) => {
    switch (k) {
      case 'accentColor':
      case 'accentGradient':
        return accentCustom
      case 'accentColor2':
        return accentCustom && l.accentGradient === true
      case 'plateColor':
      case 'plateGradient':
        return plateCustom
      case 'plateColor2':
      case 'plateAngle':
        return plateCustom && l.plateGradient === true
      default:
        return true
    }
  })
}

// The current settings look exactly like this preset: every field the
// widget uses is equal (colours compared case-insensitively). The preset
// still stores the full look, so applying it restores the hidden values.
export function lookEquals(a: LookLike | null | undefined, b: LookLike | null | undefined): boolean {
  if (!a || !b) return false
  const keys = lookKeysInUse(a)
  const keysB = lookKeysInUse(b)
  if (keys.length !== keysB.length || keys.some((k, i) => k !== keysB[i])) return false
  for (const k of keys) {
    const x = a[k]
    const y = b[k]
    if (typeof x === 'string' && typeof y === 'string' ? x.toLowerCase() !== y.toLowerCase() : x !== y) return false
  }
  return true
}

// Stand-ins for "taken from the cover" in a preset swatch: a dim cover-ish
// plate and a multi-colour accent line.
export const SWATCH_COVER_PLATE = 'linear-gradient(135deg, #4a4058, #1c1924)'
export const SWATCH_COVER_ACCENT = 'linear-gradient(90deg, #f2a65a, #e05d8c, #6c9cf0)'

// CSS backgrounds for a preset's swatch: the plate (with its gradient
// direction) and the accent line under it.
export function presetSwatch(look: {
  accent: string
  accentColor: string
  accentGradient: boolean
  accentColor2: string
  plateMode: string
  plateColor: string
  plateGradient: boolean
  plateColor2: string
  plateAngle: number
}): { plate: string; accent: string } {
  const plate =
    look.plateMode === 'custom'
      ? swatchCss(look.plateColor, look.plateGradient ? look.plateColor2 : null, look.plateAngle)
      : look.plateMode === 'dark'
        ? '#16141c'
        : look.plateMode === 'light'
          ? '#f5f3f8'
          : SWATCH_COVER_PLATE
  const accent =
    look.accent === 'custom'
      ? swatchCss(look.accentColor, look.accentGradient ? look.accentColor2 : null, 90)
      : look.accent === 'brand'
        ? BRAND_ACCENT
        : SWATCH_COVER_ACCENT
  return { plate, accent }
}

// Default name for a new preset: «Пресет N» with the first N (from the
// count + 1) not already taken. `label(n)` is the localized pattern.
export function defaultPresetName(names: readonly string[], label: (n: number) => string): string {
  const taken = new Set(names.map((n) => n.trim().toLowerCase()))
  let n = names.length + 1
  while (taken.has(label(n).trim().toLowerCase())) n++
  return label(n)
}

// The inline name field's value → what to send, or null (empty).
export function cleanPresetName(raw: string): string | null {
  // eslint-disable-next-line no-control-regex
  const name = Array.from(raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim())
    .slice(0, WIDGET_PRESET_NAME_MAX)
    .join('')
    .trim()
  return name === '' ? null : name
}

// The visualizer feed runs only when someone can see it.
export function spectrumWanted(s: {
  running: boolean
  clients: number
  visualizer: boolean
  playing: boolean
  analyser: boolean
}): boolean {
  return s.running && s.clients > 0 && s.visualizer && s.playing && s.analyser
}

// Main dropped or gained its audience: the renderer resends everything when
// the server (re)starts or the first client connects.
export function needsFullResend(
  prev: { running: boolean; clients: number } | null,
  next: { running: boolean; clients: number }
): boolean {
  if (!next.running) return false
  if (!prev || !prev.running) return true
  return prev.clients === 0 && next.clients > 0
}

export type WidgetStatusLine = { key: string; tone: 'ok' | 'muted' | 'error'; retry: boolean }

export function widgetStatusLine(
  status: { running: boolean; error: 'port-busy' | 'failed' | null } | null
): WidgetStatusLine {
  if (!status) return { key: 'settings.widget.status.starting', tone: 'muted', retry: false }
  if (status.error === 'port-busy') return { key: 'settings.widget.status.portBusy', tone: 'error', retry: true }
  if (status.error === 'failed') return { key: 'settings.widget.status.failed', tone: 'error', retry: true }
  if (status.running) return { key: 'settings.widget.status.running', tone: 'ok', retry: false }
  return { key: 'settings.widget.status.starting', tone: 'muted', retry: false }
}

// Leading + trailing throttle: the first value goes out at once, later ones
// at most every `ms`, and the last value is always sent (trailing), so a
// slider drag ends on the value the user let go at. flush() sends a pending
// value now (slider `change`).
export interface Throttle<T> {
  push: (v: T) => void
  flush: () => void
  cancel: () => void
}

export function createThrottle<T>(send: (v: T) => void, ms: number, clock: () => number = () => Date.now()): Throttle<T> {
  let last = -Infinity
  let pending: { v: T } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const fire = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!pending) return
    const v = pending.v
    pending = null
    last = clock()
    send(v)
  }
  return {
    push(v: T) {
      pending = { v }
      const wait = last + ms - clock()
      if (wait <= 0) fire()
      else if (!timer) timer = setTimeout(fire, wait)
    },
    flush: fire,
    cancel() {
      if (timer) clearTimeout(timer)
      timer = null
      pending = null
    }
  }
}
