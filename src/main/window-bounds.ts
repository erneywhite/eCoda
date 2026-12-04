// Window geometry math, kept free of Electron imports so it can be tested
// directly with Node. All sizes are in DIP (what Electron's screen API and
// BrowserWindow use), so Windows display scaling is already folded in:
// 1920x1080 at 150% is a 1280x720 work area minus the taskbar.

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Size {
  width: number
  height: number
}

// Smallest layout the renderer is designed for.
export const MIN_WINDOW: Size = { width: 800, height: 520 }

// Largest first-run size; on bigger screens the window does not need more.
export const DEFAULT_MAX: Size = { width: 1280, height: 820 }

// Minimum size for a given work area: the designed minimum, but never more
// than the screen can show (a 1366x768 laptop at 150% has ~910x480).
export function minSizeFor(workArea: Size): Size {
  return {
    width: Math.max(1, Math.min(MIN_WINDOW.width, Math.floor(workArea.width))),
    height: Math.max(1, Math.min(MIN_WINDOW.height, Math.floor(workArea.height)))
  }
}

// First-run bounds: 80% x 88% of the work area, capped at DEFAULT_MAX,
// never below the minimum (unless the work area itself is smaller), and
// centred on that work area.
export function defaultBounds(workArea: Rect): Rect {
  const min = minSizeFor(workArea)
  const width = Math.min(
    workArea.width,
    Math.max(min.width, Math.min(DEFAULT_MAX.width, Math.round(workArea.width * 0.8)))
  )
  const height = Math.min(
    workArea.height,
    Math.max(min.height, Math.min(DEFAULT_MAX.height, Math.round(workArea.height * 0.88)))
  )
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height
  }
}

// Fit a rect into a work area: shrink it first (never below the minimum
// for that work area, never above the work area), then move it so it lies
// fully inside. A rect that already fits is returned unchanged.
export function clampToWorkArea(b: Rect, workArea: Rect): Rect {
  const min = minSizeFor(workArea)
  const width = Math.max(min.width, Math.min(Math.round(b.width), workArea.width))
  const height = Math.max(min.height, Math.min(Math.round(b.height), workArea.height))
  const maxX = workArea.x + workArea.width - width
  const maxY = workArea.y + workArea.height - height
  const x = Math.min(Math.max(Math.round(b.x), workArea.x), maxX)
  const y = Math.min(Math.max(Math.round(b.y), workArea.y), maxY)
  return { x, y, width, height }
}

export function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}
