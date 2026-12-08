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
  // Brand channel → its pageId (digits); the Google account itself → null.
  // Optional here so an older preload shape still type-checks; undefined
  // reads as null.
  pageId?: string | null
  // Brand → the parent Google account's channelId key; Google account → null.
  parentKey?: string | null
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
  // pageId of the identity requests go through (a brand channel), or null.
  activePageId?: string | null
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
  // All known accounts grouped as Google account → its brand channels.
  // Settings (when `list` is not empty) and the chooser both render this.
  groups: AccountGroup[]
  // The Google account `current` belongs to when `current` is a brand
  // channel; null otherwise (or when the parent is not in the list).
  currentParent: AccountInfo | null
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

export interface AccountGroup {
  google: AccountInfo
  channels: AccountInfo[]
}

function pageIdOf(a: AccountInfo): string | null {
  return a.pageId ?? null
}

// A brand channel of some Google account (not the account's own identity).
export function isBrand(a: AccountInfo): boolean {
  return pageIdOf(a) !== null
}

// The Google account a brand channel belongs to: by parentKey first, then
// by the shared X-Goog-AuthUser index (brands carry their parent's index).
export function parentOf(list: AccountInfo[], a: AccountInfo): AccountInfo | null {
  if (!isBrand(a)) return null
  if (a.parentKey) {
    const byKey = list.find((g) => !isBrand(g) && g.channelId === a.parentKey)
    if (byKey) return byKey
  }
  return list.find((g) => !isBrand(g) && g.index === a.index) ?? null
}

// Google accounts in list order, each followed by its brand channels.
// A brand whose parent is not in the list is shown as its own top-level
// row (no channels under it).
export function groupAccounts(list: AccountInfo[]): AccountGroup[] {
  const groups: AccountGroup[] = []
  const byGoogle = new Map<AccountInfo, AccountGroup>()
  for (const a of list) {
    if (isBrand(a)) continue
    const g: AccountGroup = { google: a, channels: [] }
    byGoogle.set(a, g)
    groups.push(g)
  }
  for (const a of list) {
    if (!isBrand(a)) continue
    const parent = parentOf(list, a)
    const g = parent ? byGoogle.get(parent) : undefined
    if (g) {
      g.channels.push(a)
    } else {
      // Orphan: keep its place relative to the list order.
      const at = list.indexOf(a)
      const pos = groups.findIndex((x) => list.indexOf(x.google) > at)
      const orphan: AccountGroup = { google: a, channels: [] }
      if (pos < 0) groups.push(orphan)
      else groups.splice(pos, 0, orphan)
    }
  }
  return groups
}

function byChannel(list: AccountInfo[], id: string | null): AccountInfo | null {
  if (!id) return null
  return list.find((a) => a.channelId === id) ?? null
}

// The identity requests go through: (index, pageId). Falls back to the
// Google account at that index, then to anything at that index.
function byIdentity(list: AccountInfo[], index: number, pageId: string | null): AccountInfo | null {
  return (
    list.find((a) => a.index === index && pageIdOf(a) === pageId) ??
    list.find((a) => a.index === index && !isBrand(a)) ??
    list.find((a) => a.index === index) ??
    null
  )
}

export function accountView(s: AccountState | null, browser: string): AccountViewModel {
  const vm: AccountViewModel = {
    card: 'loading',
    current: null,
    list: [],
    groups: [],
    currentParent: null,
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
    (s.status === 'ok' ? selected : null) ??
    byIdentity(accounts, s.activeIndex, s.activePageId ?? null) ??
    selected ??
    accounts[0]
  vm.currentParent = parentOf(accounts, vm.current)
  vm.groups = groupAccounts(accounts)
  if (accounts.length > 1) vm.list = accounts
  if (s.status === 'missing') {
    vm.notes.push({ key: 'account.missing', vars: { name: s.selectedName ?? '?', browser } })
  } else if (s.status === 'needs-choice') {
    vm.notes.push({ key: 'account.needsChoice' })
  }
  // Keyed on the Google account index only: a brand channel streams through
  // its parent account by design, which is not a fallback.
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
