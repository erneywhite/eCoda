// Pure helpers for the OBS widget (settings, payload sanitizing, SSE
// framing, Host guard). No imports, so Node can test them directly:
// node scripts/test-widget-logic.mjs

export type WidgetView = 'card' | 'strip' | 'cover' | 'text'

export interface WidgetSettings {
  enabled: boolean
  view: WidgetView
  showMode: 'always' | 'onChange'
  holdSec: number
  showNext: boolean
  visualizer: boolean
  hideOnPause: boolean
  scale: number
  plate: number
  accent: 'cover' | 'brand'
}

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

export const WIDGET_VIEWS: readonly WidgetView[] = ['card', 'strip', 'cover', 'text']

export const WIDGET_DEFAULTS: WidgetSettings = {
  enabled: false,
  view: 'card',
  showMode: 'always',
  holdSec: 12,
  showNext: true,
  visualizer: true,
  hideOnPause: true,
  scale: 100,
  plate: 85,
  accent: 'cover'
}

// OBS source size at scale 100: the widget box plus a 20 px margin on
// every side (the page draws the box at left/top 20).
export const WIDGET_BASE_SIZES: Record<WidgetView, { w: number; h: number }> = {
  card: { w: 480, h: 180 },
  strip: { w: 820, h: 104 },
  cover: { w: 340, h: 540 },
  text: { w: 600, h: 140 }
}

export const WIDGET_DEFAULT_PORT = 47823
export const WIDGET_PORT_COUNT = 10
export const BRAND_ACCENT = '#c97df6'
export const SPECTRUM_BANDS = 32
const MAX_TEXT = 300

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

// Finite number → clamped to [min, max] and rounded to a multiple of `step`
// (counted from min). Anything else → undefined (unusable).
function stepped(v: unknown, min: number, max: number, step: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
  const c = Math.min(max, Math.max(min, v))
  return Math.min(max, min + Math.round((c - min) / step) * step)
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | undefined {
  return allowed.includes(v as T) ? (v as T) : undefined
}

const SHOW_MODES = ['always', 'onChange'] as const
const ACCENTS = ['cover', 'brand'] as const

// One field's value, normalized; undefined when the value is unusable.
function fieldValue(key: keyof WidgetSettings, v: unknown): unknown {
  switch (key) {
    case 'view':
      return oneOf(v, WIDGET_VIEWS)
    case 'showMode':
      return oneOf(v, SHOW_MODES)
    case 'accent':
      return oneOf(v, ACCENTS)
    case 'holdSec':
      return stepped(v, 5, 30, 1)
    case 'scale':
      return stepped(v, 80, 150, 5)
    case 'plate':
      return stepped(v, 0, 100, 5)
    default:
      return typeof v === 'boolean' ? v : undefined
  }
}

const KEYS = Object.keys(WIDGET_DEFAULTS) as (keyof WidgetSettings)[]

// Stored/raw value → full settings; a missing or garbage field → default.
export function normalizeWidgetSettings(raw: unknown): WidgetSettings {
  const r = isRecord(raw) ? raw : {}
  const out: Record<string, unknown> = {}
  for (const key of KEYS) out[key] = fieldValue(key, r[key]) ?? WIDGET_DEFAULTS[key]
  return out as unknown as WidgetSettings
}

// Applies the known keys of `patch`; a garbage value for a key keeps the
// current value instead of resetting it.
export function mergeWidgetSettings(current: unknown, patch: unknown): WidgetSettings {
  const out: Record<string, unknown> = { ...normalizeWidgetSettings(current) }
  if (isRecord(patch)) {
    for (const key of KEYS) {
      if (!(key in patch)) continue
      const v = fieldValue(key, patch[key])
      if (v !== undefined) out[key] = v
    }
  }
  return out as unknown as WidgetSettings
}

// Saved port inside the fixed range, else the default.
export function normalizeWidgetPort(raw: unknown): number {
  return typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= WIDGET_DEFAULT_PORT &&
    raw < WIDGET_DEFAULT_PORT + WIDGET_PORT_COUNT
    ? raw
    : WIDGET_DEFAULT_PORT
}

// The ports to try, in order: the saved one first, then the rest of the
// range (wrapping), so the URL in OBS stays the same across launches and
// the whole range matches what Settings tells the user.
export function portCandidates(saved: unknown): number[] {
  const first = normalizeWidgetPort(saved)
  const out: number[] = []
  for (let i = 0; i < WIDGET_PORT_COUNT; i++) {
    out.push(WIDGET_DEFAULT_PORT + ((first - WIDGET_DEFAULT_PORT + i) % WIDGET_PORT_COUNT))
  }
  return out
}

export function isVideoIdLike(v: unknown): v is string {
  return typeof v === 'string' && /^[\w-]{11}$/.test(v)
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.slice(0, MAX_TEXT) : ''
}

function nonNeg(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

// Cover as the renderer sends it → URL the widget page can load:
// downloaded thumbs go through our own /cover/<id>, https passes through,
// anything else (file:, data:, javascript:, media://audio…) is dropped.
export function rewriteCover(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 2048) return ''
  const m = /^media:\/\/thumb\/([\w-]{11})$/.exec(raw)
  if (m) return `/cover/${m[1]}`
  if (/^https:\/\/[^\s"'<>\\]+$/i.test(raw)) return raw
  return ''
}

// Renderer payload → a clean WidgetNowPlaying, or null (nothing playing
// or a malformed payload). The cover is kept as sent; rewriteCover runs
// when it goes out to the page.
export function sanitizeNowPlaying(raw: unknown): WidgetNowPlaying | null {
  if (!isRecord(raw) || !isVideoIdLike(raw.id)) return null
  const cover = typeof raw.cover === 'string' && rewriteCover(raw.cover) !== '' ? raw.cover : ''
  const duration = nonNeg(raw.duration)
  let position = nonNeg(raw.position)
  if (duration > 0 && position > duration) position = duration
  const accent =
    typeof raw.accent === 'string' && /^#[0-9a-f]{6}$/i.test(raw.accent)
      ? raw.accent.toLowerCase()
      : BRAND_ACCENT
  let next: WidgetNowPlaying['next'] = null
  if (isRecord(raw.next)) {
    const title = text(raw.next.title)
    if (title !== '') next = { title, artist: text(raw.next.artist) }
  }
  return {
    id: raw.id,
    title: text(raw.title),
    artist: text(raw.artist),
    cover,
    duration,
    position,
    paused: raw.paused === true,
    accent,
    next
  }
}

// Exactly 32 numbers → ints clamped 0..255; anything else → null.
export function sanitizeSpectrum(raw: unknown): number[] | null {
  if (!Array.isArray(raw) && !(raw instanceof Uint8Array)) return null
  if (raw.length !== SPECTRUM_BANDS) return null
  const out: number[] = []
  for (let i = 0; i < SPECTRUM_BANDS; i++) {
    const v = raw[i]
    if (typeof v !== 'number' || !Number.isFinite(v)) return null
    out.push(Math.min(255, Math.max(0, Math.round(v))))
  }
  return out
}

// What the page receives as `event: state`.
export function statePayload(
  np: WidgetNowPlaying | null,
  at: number
): (WidgetNowPlaying & { at: number }) | null {
  if (!np) return null
  return { ...np, cover: rewriteCover(np.cover), at }
}

// One Server-Sent Events frame. JSON never contains a raw newline, but the
// data is split per line anyway so a stray one can't break the framing.
export function sseFrame(event: string, data: unknown): string {
  const name = event.replace(/[\r\n]/g, '')
  const body = JSON.stringify(data === undefined ? null : data)
  return `event: ${name}\n${body.split(/\r?\n/).map((l) => `data: ${l}`).join('\n')}\n\n`
}

// DNS-rebinding guard: only requests addressed to our loopback origin.
export function hostAllowed(host: unknown, port: number): boolean {
  if (typeof host !== 'string') return false
  const h = host.toLowerCase()
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`
}

// Cross-site guard on top of the Host check: a web page in the user's
// browser can still aim requests at 127.0.0.1:<port> with a correct Host
// (e.g. <img src=…/cover/<id>> to probe the downloads). OBS and the page's
// own subresources send `Sec-Fetch-Site: none` / `same-origin` (or no
// header at all); the Settings iframe loads `/` as a cross-site navigation.
// So: a foreign Origin is always refused; a same-site/cross-site request is
// allowed only as a navigation to `/` (static HTML, no data in it).
export function fetchAllowed(
  path: string,
  headers: { site?: unknown; mode?: unknown; origin?: unknown },
  port: number
): boolean {
  const { site, mode, origin } = headers
  if (typeof origin === 'string') {
    const o = origin.toLowerCase()
    if (o !== `http://127.0.0.1:${port}` && o !== `http://localhost:${port}`) return false
  }
  if (site === undefined || site === 'none' || site === 'same-origin') return true
  return path === '/' && mode === 'navigate'
}

export function widgetUrl(port: number): string {
  return `http://127.0.0.1:${port}/`
}
