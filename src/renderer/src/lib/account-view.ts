// View model for the YouTube account card in Settings → Account and the
// account chooser dialog. Pure: no imports. The types are structural copies
// of the preload contract, so scripts/test-account-view.mjs can load this
// file in Node.

export interface AccountInfo {
  index: number
  channelId: string
  name: string
  handle: string | null
  photo: string | null
  email: string | null
  premium: boolean | null
  // false: signed in, but no channel and no email to key it by.
  selectable?: boolean
}

export type AccountStatus =
  | 'loading'
  | 'ok'
  | 'needs-choice'
  | 'missing'
  | 'empty'
  | 'error'
  | 'not-connected'

export interface AccountState {
  status: AccountStatus
  accounts: AccountInfo[]
  selectedChannelId: string | null
  selectedName: string | null
  activeIndex: number
  audioFollowsAccount: boolean | null
  error: string | null
}

export interface AccountNote {
  key: string
  vars?: Record<string, string | number>
}

export interface AccountViewModel {
  // What the main card shows:
  //   loading — skeleton; error — humanized state.error + retry (only when
  //   there is no account list to show; see `failed`);
  //   empty — discovery found no signed-in account; none — not connected;
  //   account — `current` with its details.
  card: 'loading' | 'error' | 'empty' | 'account' | 'none'
  // The account requests currently go through (selected one, or the one at
  // activeIndex while nothing valid is selected).
  current: AccountInfo | null
  // Switcher rows, only when there is something to switch between.
  list: AccountInfo[]
  // Row marked aria-pressed: the saved choice, when it is in the list.
  selectedId: string | null
  // Warnings / prompts under the card, in display order.
  notes: AccountNote[]
  // A discovery is running (the refresh button shows it).
  busy: boolean
  // The last discovery failed. With a list still known, the card keeps
  // showing it and the error goes under it as a note, with a retry button.
  failed: boolean
}

function byChannel(list: AccountInfo[], id: string | null): AccountInfo | null {
  if (!id) return null
  return list.find((a) => a.channelId === id) ?? null
}

function byIndex(list: AccountInfo[], index: number): AccountInfo | null {
  return list.find((a) => a.index === index) ?? null
}

export function accountView(s: AccountState | null, browser: string): AccountViewModel {
  const vm: AccountViewModel = {
    card: 'loading',
    current: null,
    list: [],
    selectedId: null,
    notes: [],
    // No state yet (the first getState failed or is still pending): the
    // refresh button must stay usable, it is the only way to retry.
    busy: false,
    failed: false
  }
  if (!s) return vm
  vm.busy = s.status === 'loading'
  vm.failed = s.status === 'error'
  if (s.status === 'not-connected') {
    vm.card = 'none'
    return vm
  }
  if (s.status === 'error' && s.accounts.length === 0) {
    vm.card = 'error'
    return vm
  }
  const accounts = s.accounts
  if (accounts.length === 0) {
    // A refresh keeps the old list in main; an empty one while loading is
    // the very first discovery.
    vm.card = s.status === 'loading' ? 'loading' : 'empty'
    if (s.status === 'missing') {
      vm.notes.push({ key: 'account.missing', vars: { name: s.selectedName ?? '?', browser } })
    }
    return vm
  }
  vm.card = 'account'
  const selected = byChannel(accounts, s.selectedChannelId)
  vm.selectedId = selected ? selected.channelId : null
  vm.current =
    (s.status === 'ok' ? selected : null) ?? byIndex(accounts, s.activeIndex) ?? selected ?? accounts[0]
  if (accounts.length > 1) vm.list = accounts
  if (s.status === 'missing') {
    vm.notes.push({ key: 'account.missing', vars: { name: s.selectedName ?? '?', browser } })
  } else if (s.status === 'needs-choice') {
    vm.notes.push({ key: 'account.needsChoice' })
  }
  if (s.audioFollowsAccount === false && s.activeIndex > 0) {
    vm.notes.push({ key: 'account.audioFallback' })
  }
  return vm
}

// Whether a row can be picked: a signed-in account with no channel and no
// email has no key to store the choice by.
export function isSelectable(a: AccountInfo): boolean {
  return a.selectable !== false && a.channelId !== ''
}

// Key for keyed lists: unselectable rows share the empty channelId.
export function accountKey(a: AccountInfo): string {
  return a.channelId || `idx:${a.index}`
}

export function premiumChipKey(premium: boolean | null): string | null {
  if (premium === true) return 'account.premium'
  if (premium === false) return 'account.noPremium'
  return null
}

// First visible character for the avatar fallback (surrogate-pair safe).
export function initialOf(name: string): string {
  const ch = Array.from(name.trim())[0]
  return ch ? ch.toLocaleUpperCase() : '?'
}

// The last status that was not 'loading'. A refresh passes through
// 'loading'; tracking the settled status keeps a refresh from looking like
// a fresh transition.
export function settledStatus(prev: AccountStatus | null, s: AccountState): AccountStatus | null {
  return s.status === 'loading' ? prev : s.status
}

// Whether the chooser should open for this state update. `prevSettled` is
// settledStatus() before the update. needs-choice opens on every entry into
// it (connect, startup, a refresh that found new accounts after a choice was
// made elsewhere); missing opens once per app run.
export function chooserTrigger(
  prevSettled: AccountStatus | null,
  s: AccountState,
  missingShown: boolean
): 'needs-choice' | 'missing' | null {
  if (s.accounts.length === 0) return null
  if (s.status === 'needs-choice' && prevSettled !== 'needs-choice') return 'needs-choice'
  if (s.status === 'missing' && prevSettled !== 'missing' && !missingShown) return 'missing'
  return null
}
