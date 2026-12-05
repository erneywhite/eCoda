// eCoda OBS widget page. Plain browser JS (no build step): the main process
// serves this file as is. Data comes over Server-Sent Events from /events.
// Inline style attributes are blocked by the page CSP, so styles change only
// through classes and the CSSOM (el.style.x = ...).
import {
  BAR_COUNTS,
  DARK_PLATE,
  DEFAULT_SETTINGS,
  accentColors,
  anchorOf,
  applyState,
  barColors,
  createShowModel,
  currentPosition,
  formatTime,
  isVisible,
  parseQuery,
  placeholderState,
  plateColors,
  progressFraction,
  setConnected,
  settleSwap,
  smoothBars,
  spectrumTarget,
  strings,
  textOnPlate
} from './widget-core.js'

const query = parseQuery(location.search)
const stage = document.getElementById('stage')
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

let settings = { ...DEFAULT_SETTINGS }
let gotSettings = false
let state = null // latest state from eCoda
let shown = null // state currently drawn (lags `state` during a track change)
let model = createShowModel()
let spectrum = null
let spectrumAt = 0
let bars = [] // smoothed bar values 0..1
let ui = null // DOM refs of the current view
let builtFor = '' // view + visualizer the DOM was built for
let visible = false
let swapTimers = []
let swapTarget = null // track a running change animation moves to
let swapAccent = false // the accent already shows swapTarget
let rafId = 0
let lastFrame = 0

// ---- DOM helpers ---------------------------------------------------------

function el(tag, cls, ...children) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  for (const c of children) if (c) node.append(c)
  return node
}

function coverImg(cls) {
  const img = el('img', cls ? `${cls} off` : 'off')
  img.alt = ''
  img.decoding = 'async'
  img.addEventListener('load', () => img.classList.remove('off'))
  // A cover that fails to load tries the fallback once (the local thumb of
  // a downloaded track), then leaves the neutral block, never a broken icon.
  img.addEventListener('error', () => {
    const fb = img.dataset.fallback || ''
    img.dataset.fallback = ''
    if (fb && img.getAttribute('src') !== fb) {
      img.src = fb
      return
    }
    img.classList.add('off')
  })
  return img
}

// What an image was asked to show: the cover and its fallback. Compared
// instead of the src attribute, which is the fallback after an error.
function imgKey(src, fallback) {
  return src || fallback ? `${src || ''}|${fallback || ''}` : ''
}

function setImg(img, src, fallback) {
  if (!img) return
  const key = imgKey(src, fallback)
  if ((img.dataset.want || '') === key) return
  img.dataset.want = key
  if (!key) {
    img.dataset.fallback = ''
    img.removeAttribute('src')
    img.classList.add('off')
    return
  }
  img.dataset.fallback = src && fallback && fallback !== src ? fallback : ''
  img.classList.add('off')
  img.src = src || fallback
}

function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text
}

function barsEl(count) {
  const wrap = el('div', 'bars')
  wrap.setAttribute('aria-hidden', 'true')
  const list = []
  for (let i = 0; i < count; i++) {
    const b = el('span', 'bar')
    list.push(b)
    wrap.append(b)
  }
  return { wrap, list }
}

function nextEl() {
  const n = el('div', 'next ell')
  return n
}

function view() {
  return query.view || settings.view
}

// ---- views -----------------------------------------------------------------

function buildCard(withBars) {
  const bdA = coverImg('bd')
  const bdB = coverImg('bd')
  // `pfill` is the user's own plate colour; it fades in over the blurred
  // cover when «Свой цвет» is on.
  const plate = el('div', 'plate', bdA, bdB, el('div', 'scrim'), el('div', 'pfill'))
  const img = coverImg()
  const cover = el('div', 'cover', img)
  const title = el('div', 'title ell')
  const artist = el('div', 'artist ell')
  const b = withBars ? barsEl(BAR_COUNTS.card) : null
  const pos = el('span', 'time')
  const dur = el('span', 'time')
  const fill = el('div', 'fill')
  const next = nextEl()
  const meta = el(
    'div',
    'meta',
    el('div', 'row1', el('div', 'titles', title, artist), b && b.wrap),
    el('div', 'prog', pos, el('div', 'track', fill), dur),
    next
  )
  const content = el('div', 'content', cover, meta)
  const root = el('div', 'w v-card hidden', plate, content)
  return { root, content, img, backdrops: [bdA, bdB], title, artist, pos, dur, fill, next, bars: b && b.list }
}

function buildStrip(withBars) {
  const img = coverImg()
  const cover = el('div', 'cover', img)
  const b = withBars ? barsEl(BAR_COUNTS.strip) : null
  const title = el('span', 'title')
  const artist = el('span', 'artist')
  const line = el('div', 'line ell', title, artist)
  const time = el('span', 'time')
  const divider = el('span', 'divider')
  const next = el('span', 'next ell')
  const fill = el('div', 'fill')
  const content = el('div', 'content', cover, b && b.wrap, line, time, divider, next)
  const root = el('div', 'w v-strip hidden', el('div', 'plate'), content, el('div', 'track', fill))
  return { root, content, img, title, artist, time, divider, next, fill, bars: b && b.list }
}

function buildCover(withBars) {
  const glow = coverImg('glow')
  const img = coverImg()
  const art = el('div', 'art', glow, el('div', 'cover', img))
  const b = withBars ? barsEl(BAR_COUNTS.cover) : null
  if (b) b.list.forEach((bar, i) => (bar.style.opacity = String(1 - i / 60)))
  const title = el('div', 'title ell')
  const artist = el('div', 'artist ell')
  const next = nextEl()
  const tplate = el('div', 'tplate', title, artist, next)
  const content = el('div', 'content', art, b && b.wrap, tplate)
  const root = el('div', 'w v-cover hidden', content)
  return { root, content, img, glow, title, artist, next, bars: b && b.list }
}

function buildText(withBars) {
  const b = withBars ? barsEl(BAR_COUNTS.text) : null
  const title = el('span', 'title ell')
  const artist = el('span', 'artist ell')
  const content = el('div', 'content', title, artist)
  const root = el('div', 'w v-text hidden', b && b.wrap, content)
  return { root, content, title, artist, bars: b && b.list }
}

const BUILDERS = { card: buildCard, strip: buildStrip, cover: buildCover, text: buildText }

function rebuildIfNeeded() {
  const key = `${view()}|${settings.visualizer}`
  if (key === builtFor) return
  builtFor = key
  // A rebuild in the middle of a track change finishes the change instead
  // of dropping it, or the old track would stay drawn.
  shown = settleSwap(shown, swapTarget, state)
  cancelSwap()
  stage.textContent = ''
  ui = BUILDERS[view()](settings.visualizer)
  ui.backdropOn = 0
  bars = new Array(ui.bars ? ui.bars.length : 0).fill(0)
  stage.append(ui.root)
  void ui.root.offsetWidth // commit the hidden state so showing it fades in
  visible = false
  drawTrack(shown, true)
  updateAccent()
}

// ---- drawing ------------------------------------------------------------------

function displayState() {
  if (shown) return shown
  return query.preview ? placeholderState(settings.lang, Date.now()) : null
}

function nextText(s) {
  if (!settings.showNext || !s || !s.next) return null
  return s.next
}

function fillNext(node, s) {
  if (!node) return
  const n = nextText(s)
  node.hidden = !n
  if (ui.divider) ui.divider.hidden = !n
  if (!n) return
  const label = strings(settings.lang).next
  const key = `${label}|${n.title}|${n.artist}`
  if (node.dataset.key === key) return
  node.dataset.key = key
  node.textContent = ''
  const b = document.createElement('b')
  b.textContent = n.title
  node.append(label, b, n.artist ? ` · ${n.artist}` : '')
}

// Static parts of a track: texts and covers. `textsOnly` leaves the images
// alone (a settings frame in the middle of a track change must not snap
// the backdrop back to the old cover).
function drawTrack(s0, instantBackdrop, textsOnly) {
  if (!ui) return
  const s = s0 || displayState()
  if (!s) return
  if (ui.root.classList.contains('v-strip')) {
    setText(ui.title, s.title)
    setText(ui.artist, s.artist ? ` · ${s.artist}` : '')
  } else {
    setText(ui.title, s.title)
    setText(ui.artist, s.artist)
  }
  if (!textsOnly) {
    setImg(ui.img, s.cover, s.coverFallback)
    setImg(ui.glow, s.cover, s.coverFallback)
    if (ui.backdrops) setBackdrop(s.cover, s.coverFallback, instantBackdrop)
  }
  fillNext(ui.next, s)
}

function setBackdrop(src, fallback, instant) {
  const [a, b] = ui.backdrops
  const cur = ui.backdropOn === 0 ? a : b
  if ((cur.dataset.want || '') === imgKey(src, fallback)) return
  const other = cur === a ? b : a
  if (instant || reducedMotion.matches) {
    setImg(cur, src, fallback)
    cur.classList.add('on')
    other.classList.remove('on')
    return
  }
  // Crossfade: the new cover fades in over the old one.
  setImg(other, src, fallback)
  other.classList.add('on')
  cur.classList.remove('on')
  ui.backdropOn = ui.backdropOn === 0 ? 1 : 0
}

// Moving parts: progress, times, bars. Runs every animation frame.
function drawFrame(now, dt) {
  const s = displayState()
  if (!ui || !s) return
  const live = state && shown && state.id === shown.id ? state : s
  const frac = progressFraction(live, now)
  // Clipped, not scaled: the fill keeps the full track width, so an accent
  // gradient spans the whole track and the progress only reveals it.
  if (ui.fill) ui.fill.style.clipPath = `inset(0 ${((1 - frac) * 100).toFixed(3)}% 0 0)`
  const pos = formatTime(currentPosition(live, now))
  const dur = live.duration > 0 ? formatTime(live.duration) : ''
  if (ui.pos) {
    setText(ui.pos, pos)
    setText(ui.dur, dur)
  }
  if (ui.time) setText(ui.time, dur ? `${pos} / ${dur}` : pos)
  if (ui.bars) {
    const paused = !state || state.paused
    const target = spectrumTarget(spectrum, ui.bars.length, spectrumAt, paused, now)
    bars = smoothBars(bars, target, reducedMotion.matches ? 1000 : dt)
    for (let i = 0; i < ui.bars.length; i++) {
      ui.bars[i].style.transform = `scaleY(${Math.max(0.06, bars[i]).toFixed(3)})`
    }
  }
}

function applySettingsToStage() {
  stage.style.zoom = String(settings.scale / 100)
  // The Settings preview shows the widget box itself (the 3x3 picker shows
  // the position), so it stays in the top-left corner there.
  document.body.dataset.anchor = query.preview ? 'top-left' : anchorOf(settings)
  stage.style.setProperty('--plate', String(settings.plate / 100))
  // Plate colours are registered custom properties, so a change crossfades.
  const pc = plateColors(settings)
  stage.style.setProperty('--plate-c1', pc ? pc.c1 : DARK_PLATE)
  stage.style.setProperty('--plate-c2', pc ? pc.c2 : DARK_PLATE)
  stage.style.setProperty('--plate-angle', `${pc ? pc.angle : 135}deg`)
  stage.classList.toggle('plate-custom', !!pc)
  // The text view has no plate: its text stays white.
  const dark = !!pc && view() !== 'text' && textOnPlate([pc.c1, pc.c2], settings.plate) === 'dark'
  stage.classList.toggle('dark-text', dark)
  updateAccent()
}

// During a track change the accent moves to the next track at 250 ms
// (`swapAccent`), while `shown` still holds the old one until 650 ms.
function accentSource() {
  if (swapTarget && swapAccent) return settleSwap(shown, swapTarget, state)
  return shown || state
}

function updateAccent() {
  const { c1, c2 } = accentColors(settings, accentSource())
  stage.style.setProperty('--accent', c1)
  stage.style.setProperty('--accent2', c2 || c1)
  paintBars(c1, c2)
}

// Accent gradient: each bar takes the colour at its x position. Written
// only when the colours or the bar count change.
function paintBars(c1, c2) {
  if (!ui || !ui.bars) return
  const key = c2 ? `${c1}|${c2}|${ui.bars.length}` : ''
  if (ui.barKey === key) return
  ui.barKey = key
  const colors = c2 ? barColors(c1, c2, ui.bars.length) : null
  ui.bars.forEach((b, i) => {
    b.style.backgroundColor = colors ? colors[i] : ''
  })
}

// ---- track change sequence ---------------------------------------------------

function cancelSwap() {
  for (const t of swapTimers) clearTimeout(t)
  swapTimers = []
  swapTarget = null
  swapAccent = false
  if (ui) ui.content.classList.remove('out', 'enter', 'in')
}

function later(ms, fn) {
  swapTimers.push(setTimeout(fn, ms))
}

// ~1 s: old content out (0–250 ms), backdrop crossfade (250–650 ms), new
// content in from the right (650–1000 ms). Instant when hidden or with
// reduced motion.
function changeTrack(next) {
  cancelSwap()
  if (!ui || !visible || reducedMotion.matches) {
    shown = next
    drawTrack(shown, true)
    updateAccent()
    return
  }
  swapTarget = next
  const c = ui.content
  c.classList.add('out')
  later(250, () => {
    const to = settleSwap(shown, next, state)
    if (ui.backdrops) setBackdrop(to.cover, to.coverFallback, false)
    // The accent follows the next track from here on.
    swapAccent = true
    updateAccent()
  })
  later(650, () => {
    shown = settleSwap(shown, next, state)
    swapTarget = null
    swapAccent = false
    drawTrack(shown, false)
    updateAccent()
    c.classList.remove('out')
    c.classList.add('enter')
    void c.offsetWidth // commit the start position before animating
    c.classList.remove('enter')
    c.classList.add('in')
  })
  later(1000, () => {
    c.classList.remove('in')
    swapTimers = []
    swapTarget = null
    swapAccent = false
    // Same-track updates that arrived during the change were held back.
    if (state && shown && state.id === shown.id && state !== shown) {
      shown = state
      drawTrack(shown, false)
    }
    updateAccent()
  })
}

// ---- visibility + animation loop -------------------------------------------

function refresh() {
  if (!gotSettings && !query.preview) return
  rebuildIfNeeded()
  const now = Date.now()
  // Outside the preview the latest state decides (a stopped player hides
  // the widget even though the last track is still drawn for the fade).
  const want = isVisible(model, state, settings, query.preview, now) && !!displayState()
  if (want !== visible) {
    visible = want
    ui.root.classList.toggle('hidden', !want)
  }
  if (visible) startLoop()
}

function startLoop() {
  if (rafId) return
  lastFrame = performance.now()
  rafId = requestAnimationFrame(loop)
}

function loop(t) {
  const dt = Math.min(100, t - lastFrame)
  lastFrame = t
  drawFrame(Date.now(), dt)
  // Keep animating while visible, plus a little after hiding so the fade
  // out doesn't freeze mid-frame.
  if (visible) {
    rafId = requestAnimationFrame(loop)
  } else {
    rafId = 0
  }
}

// Time-based rules (hold time, hide on pause, disconnect) are checked here.
setInterval(refresh, 250)

// ---- events ----------------------------------------------------------------------

function onSettings(data) {
  if (!data || typeof data !== 'object') return
  const hadSettings = gotSettings
  settings = { ...DEFAULT_SETTINGS, ...data }
  gotSettings = true
  // In «on change» mode the widget is usually hidden; any settings change
  // after the first frame shows it for the hold time, so the streamer sees
  // what the change did right in OBS.
  if (hadSettings && settings.showMode === 'onChange') {
    model = { ...model, changedAt: Date.now() }
  }
  applySettingsToStage()
  rebuildIfNeeded()
  // A track change still running owns the covers and the backdrop: only
  // texts and the next line follow the new settings (a rebuild above has
  // already settled the change if the view changed).
  drawTrack(shown, true, swapTimers.length > 0)
  refresh()
}

function onState(data) {
  const s = data && typeof data === 'object' && typeof data.id === 'string' ? data : null
  const now = Date.now()
  const r = applyState(model, s, now, settings)
  model = r.model
  state = s
  if (!s) {
    if (query.preview) {
      // The preview stays up and falls back to the sample track.
      cancelSwap()
      shown = null
      drawTrack(null, true)
      updateAccent()
    }
    // Otherwise the widget fades out with the last track still drawn.
    refresh()
    return
  }
  // A drawn track that isn't the current one with no change running (a
  // swap was cut short somewhere) is redrawn like a new track.
  const stale = !!shown && s.id !== shown.id && swapTimers.length === 0
  if (r.isNew || !shown || stale) {
    // Not visible yet (first track, or «on change» was hidden): swap at
    // once, the widget then fades in with the new track.
    const wasVisible = visible
    if (!wasVisible) {
      cancelSwap()
      shown = s
      drawTrack(shown, true)
      updateAccent()
    } else {
      changeTrack(s)
    }
  } else if (shown && s.id === shown.id && swapTimers.length === 0) {
    shown = s
    drawTrack(shown, false)
    updateAccent()
  }
  refresh()
}

function onSpectrum(data) {
  if (!Array.isArray(data)) return
  spectrum = data
  spectrumAt = Date.now()
}

function parse(e) {
  try {
    return JSON.parse(e.data)
  } catch {
    return undefined
  }
}

let source = null
function connect() {
  source = new EventSource('/events')
  source.addEventListener('open', () => {
    model = setConnected(model, true, Date.now())
  })
  source.addEventListener('settings', (e) => onSettings(parse(e)))
  source.addEventListener('state', (e) => onState(parse(e)))
  source.addEventListener('spectrum', (e) => onSpectrum(parse(e)))
  source.addEventListener('error', () => {
    // Keep the last frame for a few seconds (refresh() hides it later).
    model = setConnected(model, false, Date.now())
    spectrum = null
    // EventSource retries by itself unless the stream was refused; then
    // try again on our own.
    if (source.readyState === EventSource.CLOSED) {
      source.close()
      setTimeout(connect, 3000)
    }
  })
}

applySettingsToStage()
connect()
refresh()
