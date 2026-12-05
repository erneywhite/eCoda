// Pure helpers for the OBS widget (settings, payload sanitizing, SSE
// framing, Host guard). No imports, so Node can test them directly:
// node scripts/test-widget-logic.mjs

export type WidgetView = 'card' | 'strip' | 'cover' | 'text'
export type WidgetAnchor =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'center'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right'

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
  accent: 'cover' | 'brand' | 'custom'
  accentColor: string
  accentGradient: boolean
  accentColor2: string
  plateMode: 'cover' | 'dark' | 'light' | 'custom'
  plateColor: string
  plateGradient: boolean
  plateColor2: string
  plateAngle: number
  anchor: WidgetAnchor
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
  accent: 'cover',
  accentColor: '#c97df6',
  accentGradient: false,
  accentColor2: '#ff6dc8',
  plateMode: 'cover',
  plateColor: '#16141c',
  plateGradient: false,
  plateColor2: '#2a1838',
  plateAngle: 135,
  anchor: 'bottom-left'
}

// OBS source size at scale 100: the widget box plus a 20 px margin on
// every side (the page draws the box at left/top 20).
export const WIDGET_BASE_SIZES: Record<WidgetView, { w: number; h: number }> = {
  card: { w: 540, h: 180 },
  strip: { w: 820, h: 104 },
  cover: { w: 340, h: 540 },
  text: { w: 600, h: 140 }
}

export const WIDGET_ANCHORS: readonly WidgetAnchor[] = [
  'top-left',
  'top',
  'top-right',
  'left',
  'center',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right'
]

// One OBS source size for every view: the largest view box at the largest
// scale (150 %). The page places the widget in the chosen corner/edge, so
// switching views or scale never means resizing the source in OBS.
// Recommended size = a full 1080p scene, so the anchor is a point on the
// screen; any size at least as big as the largest box at 150 % works.
export const WIDGET_CANVAS = { w: 1920, h: 1080 }
export const WIDGET_CANVAS_MIN = {
  w: Math.max(...Object.values(WIDGET_BASE_SIZES).map((s) => s.w)) * 1.5,
  h: Math.max(...Object.values(WIDGET_BASE_SIZES).map((s) => s.h)) * 1.5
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
const ACCENTS = ['cover', 'brand', 'custom'] as const
const PLATE_MODES = ['cover', 'dark', 'light', 'custom'] as const

// '#rrggbb' (any case) → lower-case; anything else → undefined.
export function normalizeHex(v: unknown): string | undefined {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : undefined
}

// One field's value, normalized; undefined when the value is unusable.
function fieldValue(key: keyof WidgetSettings, v: unknown): unknown {
  switch (key) {
    case 'view':
      return oneOf(v, WIDGET_VIEWS)
    case 'showMode':
      return oneOf(v, SHOW_MODES)
    case 'accent':
      return oneOf(v, ACCENTS)
    case 'plateMode':
      return oneOf(v, PLATE_MODES)
    case 'anchor':
      return oneOf(v, WIDGET_ANCHORS)
    case 'accentColor':
    case 'accentColor2':
    case 'plateColor':
    case 'plateColor2':
      return normalizeHex(v)
    case 'plateAngle':
      return stepped(v, 0, 345, 15)
    case 'holdSec':
      return stepped(v, 5, 30, 1)
    case 'scale':
      return stepped(v, 50, 150, 5)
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

// A now-playing state with a second cover to try when the first fails to
// load (see resolveWidgetCovers). Both are in the renderer's form
// (https or media://thumb/<id>) until statePayload rewrites them.
export type WidgetStateIn = WidgetNowPlaying & { coverFallback?: string }

// googleusercontent / ggpht covers carry their size in a `=wN-hN` suffix:
// ask for the 544 px one (the cover view shows 300 px). Other hosts → ''.
export function hiResCover(url: unknown): string {
  if (typeof url !== 'string' || !/^https:\/\/[^/]*(googleusercontent\.com|ggpht\.com)\//.test(url)) return ''
  return url.replace(/=w\d+-h\d+/, '=w544-h544')
}

export interface DownloadedCoverInfo {
  // The https thumbnail the downloads manifest kept, or null.
  original: string | null
  // A cached local thumbnail exists (served as /cover/<id>).
  hasThumb: boolean
}

// Downloaded tracks come with the cached 120 px thumb (media://thumb/<id>);
// when the manifest still knows the original googleusercontent URL, the
// page gets its big variant and the local file only as a fallback. An
// https cover of a downloaded track gets the local file as its fallback.
// `lookup` reads the downloads manifest (electron side); errors count as
// "nothing known".
export function resolveWidgetCovers(
  np: WidgetNowPlaying,
  lookup: (videoId: string) => DownloadedCoverInfo
): WidgetStateIn {
  const info = (id: string): DownloadedCoverInfo => {
    try {
      return lookup(id)
    } catch {
      return { original: null, hasThumb: false }
    }
  }
  const local = /^media:\/\/thumb\/([\w-]{11})$/.exec(np.cover)
  if (local) {
    const hi = hiResCover(info(local[1]).original)
    return hi ? { ...np, cover: hi, coverFallback: np.cover } : { ...np, coverFallback: '' }
  }
  if (/^https:\/\//i.test(np.cover) && info(np.id).hasThumb) {
    return { ...np, coverFallback: `media://thumb/${np.id}` }
  }
  return { ...np, coverFallback: '' }
}

// What the page receives as `event: state`.
export function statePayload(
  np: WidgetStateIn | null,
  at: number
): (WidgetNowPlaying & { coverFallback: string; at: number }) | null {
  if (!np) return null
  const cover = rewriteCover(np.cover)
  const fb = rewriteCover(np.coverFallback ?? '')
  return { ...np, cover, coverFallback: fb !== cover ? fb : '', at }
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

// ---- saved looks (presets) ----
// A preset keeps only how the widget looks; when and how long it shows
// (enabled, showMode, holdSec, hideOnPause) stay as the user set them.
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
] as const satisfies readonly (keyof WidgetSettings)[]

export type WidgetLook = Pick<WidgetSettings, (typeof WIDGET_LOOK_KEYS)[number]>

export interface WidgetPreset {
  id: string
  name: string
  look: WidgetLook
}

export const WIDGET_PRESET_CAP = 20
export const WIDGET_PRESET_NAME_MAX = 40

// The look part of settings, normalized; a missing or garbage field →
// default, like the settings themselves.
export function lookOf(raw: unknown): WidgetLook {
  const s = normalizeWidgetSettings(raw)
  const out: Record<string, unknown> = {}
  for (const key of WIDGET_LOOK_KEYS) out[key] = s[key]
  return out as unknown as WidgetLook
}

// Settings with a preset's look applied; everything else unchanged.
export function applyLook(settings: unknown, look: unknown): WidgetSettings {
  return mergeWidgetSettings(settings, lookOf(look))
}

// Trimmed, control characters replaced, at most 40 characters (code
// points, so an emoji isn't cut in half); empty → null.
export function normalizePresetName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  const name = Array.from(clean).slice(0, WIDGET_PRESET_NAME_MAX).join('').trim()
  return name === '' ? null : name
}

export function isPresetId(v: unknown): v is string {
  return typeof v === 'string' && /^[\w-]{1,32}$/.test(v)
}

// Stored list → clean list: garbage entries dropped, a repeated id keeps
// its first entry, at most 20.
export function normalizePresets(raw: unknown): WidgetPreset[] {
  if (!Array.isArray(raw)) return []
  const out: WidgetPreset[] = []
  const seen = new Set<string>()
  for (const p of raw) {
    if (out.length >= WIDGET_PRESET_CAP) break
    if (!isRecord(p) || !isPresetId(p.id) || seen.has(p.id) || !isRecord(p.look)) continue
    const name = normalizePresetName(p.name)
    if (!name) continue
    seen.add(p.id)
    out.push({ id: p.id, name, look: lookOf(p.look) })
  }
  return out
}

// A fresh id not used in `list`. `rand` gives a short random string
// (electron side: crypto); a few retries, then a counter.
export function newPresetId(list: readonly WidgetPreset[], rand: () => string): string {
  const used = new Set(list.map((p) => p.id))
  for (let i = 0; i < 8; i++) {
    const id = rand()
    if (isPresetId(id) && !used.has(id)) return id
  }
  let n = list.length + 1
  while (used.has(`p${n}`)) n++
  return `p${n}`
}

// Saves the current look. With `id`: overwrites that preset's look (and
// its name when a non-empty one is given); an unknown id changes nothing.
// Without: appends a new preset unless the list is full or the name is
// empty.
export function savePresetIn(
  list: readonly WidgetPreset[],
  settings: unknown,
  name: unknown,
  id: unknown,
  rand: () => string
): WidgetPreset[] {
  const look = lookOf(settings)
  const clean = normalizePresetName(name)
  if (id !== undefined && id !== null) {
    return list.map((p) => (p.id === id ? { id: p.id, name: clean ?? p.name, look } : p))
  }
  if (list.length >= WIDGET_PRESET_CAP || !clean) return [...list]
  return [...list, { id: newPresetId(list, rand), name: clean, look }]
}

export function renamePresetIn(list: readonly WidgetPreset[], id: unknown, name: unknown): WidgetPreset[] {
  const clean = normalizePresetName(name)
  if (!clean) return [...list]
  return list.map((p) => (p.id === id ? { ...p, name: clean } : p))
}

export function deletePresetIn(list: readonly WidgetPreset[], id: unknown): WidgetPreset[] {
  return list.filter((p) => p.id !== id)
}
