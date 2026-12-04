// Rules for which focused element lets a playback hotkey through. The DOM
// lookup lives in App.svelte; this file only sees a plain description of
// the target, so it stays testable without a browser.

export interface KeyTargetInfo {
  tag: string
  type: string
  editable: boolean
  role: string
  // Focus came from a mouse/touch press rather than keyboard navigation.
  focusFromPointer: boolean
}

export type TargetKind = 'text' | 'range' | 'control' | 'none'

const NON_TEXT_INPUT = new Set([
  'range',
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'color',
  'file',
  'image'
])
const CONTROL_INPUT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset'])
const CONTROL_ROLES = new Set(['button', 'link', 'menuitem', 'checkbox', 'switch', 'tab'])

export function targetKind(i: KeyTargetInfo): TargetKind {
  const tag = (i.tag || '').toUpperCase()
  const type = (i.type || '').toLowerCase()
  const role = (i.role || '').toLowerCase()
  if (i.editable || tag === 'TEXTAREA' || tag === 'SELECT') return 'text'
  if (tag === 'INPUT' && !NON_TEXT_INPUT.has(type)) return 'text'
  if ((tag === 'INPUT' && type === 'range') || role === 'slider') return 'range'
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return 'control'
  if (tag === 'INPUT' && CONTROL_INPUT.has(type)) return 'control'
  if (CONTROL_ROLES.has(role)) return 'control'
  return 'none'
}

// Space on a keyboard-focused control keeps its native activation; on a
// control focused by a click it toggles playback instead of re-clicking.
export function spaceTogglesPlay(i: KeyTargetInfo): boolean {
  const k = targetKind(i)
  if (k === 'text') return false
  if (k === 'control') return i.focusFromPointer
  return true
}

// A slider reached with Tab keeps its native arrow steps.
export function plainArrowsSeek(i: KeyTargetInfo): boolean {
  const k = targetKind(i)
  if (k === 'text') return false
  if (k === 'range') return i.focusFromPointer
  return true
}

export function modHotkeysAllowed(i: KeyTargetInfo): boolean {
  return targetKind(i) !== 'text'
}

// Keyboard activation for a role="button"/"link" span. Space activates it
// only when it was reached with the keyboard; after a click, Space is left
// to the window handler, which toggles playback (same rule as native
// buttons under spaceTogglesPlay).
export function activatesSpan(key: string, focusFromPointer: boolean): boolean {
  return key === 'Enter' || (key === ' ' && !focusFromPointer)
}
