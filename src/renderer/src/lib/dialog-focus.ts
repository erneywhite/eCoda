// Keyboard focus for modal dialogs and the track context menu.
//
// `dialogFocus` is a Svelte action for a dialog card: it moves focus into
// the card when it opens, keeps Tab / Shift+Tab inside it while it is the
// topmost dialog, and gives focus back to whatever had it before once the
// card goes away. The pure index helpers below are tested in
// scripts/test-renderer-lib.mjs.

const FOCUSABLE = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',')

export function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.getClientRects().length > 0
  )
}

export interface DialogFocusOptions {
  // Selector of the element to focus on open. Missing: the first focusable
  // element. `null`: leave the initial focus to the caller (the account and
  // profile choosers pick their selected row themselves).
  initial?: string | null
  // Where focus goes when `initial` matches nothing: the first focusable
  // element (default) or the card itself.
  fallback?: 'first' | 'node'
}

// Open dialogs, topmost last. Only the topmost one traps Tab.
const stack: HTMLElement[] = []

function onDocumentKeyDown(e: KeyboardEvent): void {
  if (e.key !== 'Tab' || e.defaultPrevented) return
  const node = stack[stack.length - 1]
  if (!node) return
  const items = focusableIn(node)
  const active = document.activeElement
  if (items.length === 0) {
    e.preventDefault()
    node.focus()
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  const inside = active instanceof Node && node.contains(active)
  if (e.shiftKey && (!inside || active === first || active === node)) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && (!inside || active === last)) {
    e.preventDefault()
    first.focus()
  }
}

export function dialogFocus(
  node: HTMLElement,
  opts: DialogFocusOptions = {}
): { destroy: () => void } {
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
  if (stack.length === 0) document.addEventListener('keydown', onDocumentKeyDown, true)
  stack.push(node)
  let raf = 0
  if (opts.initial !== null) {
    raf = requestAnimationFrame(() => {
      // Something inside already took focus (autofocus, a click): keep it.
      if (document.activeElement && node.contains(document.activeElement) && document.activeElement !== node) return
      const picked = opts.initial ? node.querySelector<HTMLElement>(opts.initial) : null
      const target = picked ?? (opts.fallback === 'node' ? node : (focusableIn(node)[0] ?? node))
      target.focus()
    })
  }
  return {
    destroy() {
      cancelAnimationFrame(raf)
      const i = stack.lastIndexOf(node)
      if (i >= 0) stack.splice(i, 1)
      if (stack.length === 0) document.removeEventListener('keydown', onDocumentKeyDown, true)
      // Give focus back only when it would otherwise be lost (still inside
      // the closing card, or dropped to <body>); a dialog that opened on
      // top, or a click elsewhere, keeps its own focus.
      const active = document.activeElement
      const lost = !active || active === document.body || node.contains(active)
      if (lost && previous && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }
}

// Next index for arrow-key navigation in a menu. `enabled[i]` says whether
// item i can take focus. Returns -1 when no item is enabled. ArrowDown /
// ArrowUp wrap around; Home / End go to the first / last enabled item.
export function menuNavIndex(
  current: number,
  enabled: boolean[],
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End'
): number {
  const n = enabled.length
  if (n === 0 || !enabled.some(Boolean)) return -1
  if (key === 'Home') return enabled.indexOf(true)
  if (key === 'End') return enabled.lastIndexOf(true)
  const step = key === 'ArrowDown' ? 1 : -1
  let i = current < 0 || current >= n ? (step === 1 ? -1 : n) : current
  for (let k = 0; k < n; k++) {
    i = (i + step + n) % n
    if (enabled[i]) return i
  }
  return -1
}

// How long a toast stays up: long enough to read, scaled by its length
// (about 40 ms per character), never under 2.5 s or over 6 s.
export function toastDuration(message: string): number {
  return Math.min(6000, Math.max(2500, message.length * 40))
}
