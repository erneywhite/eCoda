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
  // Selector of the element to focus on open, or a list tried in order.
  // Missing: the first focusable element. `null`: leave the initial focus
  // to the caller.
  initial?: string | readonly string[] | null
  // Where focus goes when `initial` matches nothing: the first focusable
  // element (default) or the card itself.
  fallback?: 'first' | 'node'
}

// Where focus goes back to when a dialog or menu closes. Remembers the
// element plus its place among elements of the same kind in its list, so
// when the element itself is gone (a removed row, a view that changed) the
// row that took its place, or the stable container marked with
// `data-focus-fallback`, gets focus instead of <body>.
export interface FocusReturn {
  restore: () => void
}

// Same tag and first class: the "kind" of a row-like element.
function kindSelector(el: HTMLElement): string {
  const cls = el.classList[0]
  return el.tagName.toLowerCase() + (cls ? '.' + CSS.escape(cls) : '')
}

// Index of the element to focus among `count` same-kind elements, given
// the index the original had: the same slot, or the last one when the list
// got shorter; -1 when the list is empty.
export function fallbackIndex(oldIndex: number, count: number): number {
  if (count <= 0) return -1
  return Math.min(Math.max(oldIndex, 0), count - 1)
}

export function rememberFocus(el: HTMLElement | null): FocusReturn {
  if (!el) return { restore: () => undefined }
  const list = el.parentElement?.closest<HTMLElement>('ul, ol, [role="list"], [role="listbox"]') ?? null
  const sel = kindSelector(el)
  const index = list ? Array.from(list.querySelectorAll<HTMLElement>(sel)).indexOf(el) : -1
  const container = el.closest<HTMLElement>('[data-focus-fallback]')
  return {
    restore() {
      if (el.isConnected) {
        el.focus({ preventScroll: true })
        return
      }
      if (list && list.isConnected && index >= 0) {
        const items = Array.from(list.querySelectorAll<HTMLElement>(sel))
        const i = fallbackIndex(index, items.length)
        if (i >= 0) {
          items[i].focus({ preventScroll: true })
          return
        }
      }
      const target =
        container && container.isConnected
          ? container
          : document.querySelector<HTMLElement>('[data-focus-fallback]')
      target?.focus({ preventScroll: true })
    }
  }
}

// Index of the topmost item: the dialogs share one backdrop z-index, so
// the one later in the DOM paints over the others. `isAfter(a, b)` says
// whether a comes after b in the document; on a tie the later-opened item
// wins. -1 for an empty list.
export function topmostIndex<T>(items: readonly T[], isAfter: (a: T, b: T) => boolean): number {
  let best = -1
  for (let i = 0; i < items.length; i++) {
    if (best < 0 || !isAfter(items[best], items[i])) best = i
  }
  return best
}

interface OpenDialog {
  node: HTMLElement
  opts: DialogFocusOptions
  // Focus before this dialog opened, and, when that element sat inside
  // another open dialog, that dialog's own return target.
  previous: FocusReturn
  previousEl: HTMLElement | null
  outer: OpenDialog | null
}

// Open dialogs in the order they opened. The topmost one (by DOM order,
// which is the paint order) traps Tab and takes focus.
const stack: OpenDialog[] = []

function domAfter(a: OpenDialog, b: OpenDialog): boolean {
  if (a.node === b.node) return false
  return !!(b.node.compareDocumentPosition(a.node) & Node.DOCUMENT_POSITION_FOLLOWING)
}

function topEntry(): OpenDialog | undefined {
  const i = topmostIndex(stack, domAfter)
  return i >= 0 ? stack[i] : undefined
}

// The topmost open dialog card, for the Escape handling outside.
export function topDialog(): HTMLElement | null {
  return topEntry()?.node ?? null
}

function focusInitial(d: OpenDialog): void {
  const { node, opts } = d
  if (opts.initial === null) return
  const sels = opts.initial === undefined ? [] : typeof opts.initial === 'string' ? [opts.initial] : opts.initial
  let picked: HTMLElement | null = null
  for (const sel of sels) {
    picked = node.querySelector<HTMLElement>(sel)
    if (picked) break
  }
  const target = picked ?? (opts.fallback === 'node' ? node : (focusableIn(node)[0] ?? node))
  target.focus()
}

function onDocumentKeyDown(e: KeyboardEvent): void {
  if (e.key !== 'Tab' || e.defaultPrevented) return
  const node = topEntry()?.node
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

function restoreFrom(d: OpenDialog): void {
  // The element focused before this dialog sat in a dialog that has
  // closed since: give focus to what that dialog would have returned to.
  if (d.previousEl && !d.previousEl.isConnected && d.outer) restoreFrom(d.outer)
  else d.previous.restore()
}

export function dialogFocus(
  node: HTMLElement,
  opts: DialogFocusOptions = {}
): { destroy: () => void } {
  const prevEl =
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null
  const entry: OpenDialog = {
    node,
    opts,
    previous: rememberFocus(prevEl),
    previousEl: prevEl,
    outer: (prevEl && stack.find((d) => d.node.contains(prevEl))) || null
  }
  if (stack.length === 0) document.addEventListener('keydown', onDocumentKeyDown, true)
  stack.push(entry)
  let raf = 0
  if (opts.initial !== null) {
    raf = requestAnimationFrame(() => {
      // Opened under another dialog (earlier in the DOM): it takes focus
      // once the one on top closes.
      if (topEntry() !== entry) return
      // Something inside already took focus (autofocus, a click): keep it.
      if (document.activeElement && node.contains(document.activeElement) && document.activeElement !== node) return
      focusInitial(entry)
    })
  }
  return {
    destroy() {
      cancelAnimationFrame(raf)
      const i = stack.lastIndexOf(entry)
      if (i >= 0) stack.splice(i, 1)
      if (stack.length === 0) document.removeEventListener('keydown', onDocumentKeyDown, true)
      // Give focus back only when it would otherwise be lost (still inside
      // the closing card, or dropped to <body>); a dialog that opened on
      // top, or a click elsewhere, keeps its own focus.
      const active = document.activeElement
      const lost = !active || active === document.body || node.contains(active)
      if (!lost) return
      // Another dialog is still open: focus goes into the one now on top.
      const top = topEntry()
      if (top) {
        focusInitial(top)
        return
      }
      restoreFrom(entry)
      // The action that closed the dialog may still remove the opener (an
      // optimistic row removal lands on the next update): check once more
      // after it.
      requestAnimationFrame(() => {
        const now = document.activeElement
        if (stack.length === 0 && (!now || now === document.body)) restoreFrom(entry)
      })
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
