// Tests for src/main/window-bounds.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-window-bounds.mjs
import assert from 'node:assert/strict'
import {
  MIN_WINDOW,
  clampToWorkArea,
  defaultBounds,
  minSizeFor,
  sameRect
} from '../src/main/window-bounds.ts'

const wa = (width, height, x = 0, y = 0) => ({ x, y, width, height })
const inside = (r, a) =>
  r.x >= a.x && r.y >= a.y && r.x + r.width <= a.x + a.width && r.y + r.height <= a.y + a.height

// Work areas in DIP for common screens and Windows scaling (taskbar ~48 px).
const fhd100 = wa(1920, 1032)
const fhd125 = wa(1536, 824)
const fhd150 = wa(1280, 690)
const hd125 = wa(1093, 574)
const hd150 = wa(910, 480)

// Minimum size never exceeds the work area.
assert.deepEqual(minSizeFor(fhd100), MIN_WINDOW)
assert.deepEqual(minSizeFor(fhd150), { width: 800, height: 520 })
assert.deepEqual(minSizeFor(hd150), { width: 800, height: 480 })
assert.deepEqual(minSizeFor(wa(700, 400)), { width: 700, height: 400 })

// First-run size: capped at 1280x820, 80%/88% of smaller screens, centred.
assert.deepEqual(defaultBounds(fhd100), { x: 320, y: 106, width: 1280, height: 820 })
assert.deepEqual(defaultBounds(fhd125), { x: 154, y: 50, width: 1229, height: 725 })
{
  const b = defaultBounds(fhd150)
  assert.deepEqual(b, { x: 128, y: 42, width: 1024, height: 607 })
  assert.ok(inside(b, fhd150))
}
{
  // 1093*0.8 = 874; 574*0.88 = 505 -> raised to the 520 minimum.
  const b = defaultBounds(hd125)
  assert.equal(b.width, 874)
  assert.equal(b.height, 520)
  assert.ok(inside(b, hd125))
}
{
  // 910*0.8 = 728 -> raised to 800; 480*0.88 = 422 -> min is 480 here.
  const b = defaultBounds(hd150)
  assert.equal(b.width, 800)
  assert.equal(b.height, 480)
  assert.ok(inside(b, hd150))
}
// Offset work area (secondary monitor, taskbar on top).
{
  const a = wa(1280, 690, 1920, 40)
  const b = defaultBounds(a)
  assert.ok(inside(b, a))
  assert.equal(b.x, 1920 + 128)
}

// Clamp: a window saved at 100% scaling (1200x800) restored after a switch
// to 150% shrinks to the work area and moves inside it.
{
  const r = clampToWorkArea({ x: 400, y: 150, width: 1200, height: 800 }, fhd150)
  assert.deepEqual(r, { x: 80, y: 0, width: 1200, height: 690 })
  assert.ok(inside(r, fhd150))
}
// A window that already fits is unchanged.
{
  const b = { x: 100, y: 50, width: 1000, height: 600 }
  assert.ok(sameRect(clampToWorkArea(b, fhd150), b))
}
// Too small (saved below the old minimum, or hand-edited config) grows to the minimum.
{
  const r = clampToWorkArea({ x: 10, y: 10, width: 300, height: 200 }, fhd100)
  assert.equal(r.width, 800)
  assert.equal(r.height, 520)
}
// Partly off the right/bottom edge is pulled back in.
{
  const r = clampToWorkArea({ x: 1800, y: 900, width: 900, height: 600 }, fhd100)
  assert.deepEqual(r, { x: 1020, y: 432, width: 900, height: 600 })
}
// Negative coordinates on a monitor left of the primary.
{
  const left = wa(1280, 690, -1280, 0)
  const r = clampToWorkArea({ x: -1500, y: -20, width: 1000, height: 600 }, left)
  assert.deepEqual(r, { x: -1280, y: 0, width: 1000, height: 600 })
}
// Tiny work area: the result is the work area itself.
{
  const r = clampToWorkArea({ x: 0, y: 0, width: 1200, height: 800 }, hd150)
  assert.deepEqual(r, { x: 0, y: 0, width: 910, height: 480 })
}
// Fractional input is rounded.
{
  const r = clampToWorkArea({ x: 10.4, y: 10.6, width: 900.5, height: 600.2 }, fhd100)
  assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y))
  assert.ok(Number.isInteger(r.width) && Number.isInteger(r.height))
}

console.log('window-bounds: ok')
