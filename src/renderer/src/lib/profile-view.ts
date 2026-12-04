// View model for the browser profile picker in Settings → Account and the
// profile step of the chooser dialog. Pure: no imports. The types are
// structural copies of the preload contract, so scripts/test-profile-view.mjs
// can load this file in Node.

export interface BrowserProfile {
  id: string // firefox-family: absolute dir path; chromium: dir name
  name: string // display label
  email: string | null // chromium Google account, if any
  lastUsed: number | null // ms epoch (cookie db mtime)
  isDefault: boolean
}

export type ProfileStatus =
  | 'loading'
  | 'single'
  | 'chosen'
  | 'needs-choice'
  | 'missing'
  | 'unsupported'
  | 'not-connected'

export interface ProfileState {
  status: ProfileStatus
  browser: string | null
  profiles: BrowserProfile[]
  selectedId: string | null
  selectedName: string | null
  activeId: string | null
}

export interface ProfileNote {
  key: string
  vars?: Record<string, string | number>
}

export interface ProfileViewModel {
  // hidden — nothing to show (no browser, no profiles, Safari);
  // line — one profile: a single «Profile: <name>» line;
  // block — label, notes and (when there are several) the switcher rows.
  mode: 'hidden' | 'line' | 'block'
  // The profile yt-dlp reads cookies from; null = the browser default
  // (the most recently used profile).
  current: BrowserProfile | null
  // Switcher rows: only when there is something to pick.
  list: BrowserProfile[]
  // Row marked aria-pressed: the saved choice, when it is in the list.
  selectedId: string | null
  // «Cookies come from the most recently opened profile» line: no known
  // current profile, and no 'missing' note already saying the same.
  showAuto: boolean
  notes: ProfileNote[]
  // An enumeration or a switch is running in main.
  busy: boolean
}

function byId(list: BrowserProfile[], id: string | null): BrowserProfile | null {
  if (!id) return null
  return list.find((p) => p.id === id) ?? null
}

export function profileView(s: ProfileState | null, browser: string): ProfileViewModel {
  const vm: ProfileViewModel = {
    mode: 'hidden',
    current: null,
    list: [],
    selectedId: null,
    showAuto: false,
    notes: [],
    busy: false
  }
  if (!s || s.status === 'not-connected' || s.status === 'unsupported') return vm
  vm.busy = s.status === 'loading'
  const profiles = s.profiles
  const selected = byId(profiles, s.selectedId)
  vm.selectedId = selected ? selected.id : null
  vm.current = byId(profiles, s.activeId) ?? (s.status === 'needs-choice' || s.status === 'missing' ? null : selected)

  if (s.status === 'missing') {
    // Never silent: the warning shows even when no profile is left to pick.
    // The note already says where the cookies come from (no auto line).
    vm.mode = 'block'
    vm.notes.push({
      key: profiles.length > 0 ? 'profile.missing' : 'profile.missingNone',
      vars: { name: s.selectedName ?? '?', browser }
    })
    vm.list = profiles
    return vm
  }
  if (profiles.length === 0) return vm
  if (s.status === 'single' || profiles.length === 1) {
    vm.mode = 'line'
    vm.current = vm.current ?? profiles[0]
    return vm
  }
  vm.mode = 'block'
  vm.list = profiles
  vm.showAuto = vm.current === null
  if (s.status === 'needs-choice') {
    vm.notes.push({ key: 'profile.needsChoice', vars: { browser } })
  }
  return vm
}

// The last status that was not 'loading' (same idea as the account one: a
// refresh passes through 'loading' and must not look like a transition).
export function settledProfileStatus(prev: ProfileStatus | null, s: ProfileState): ProfileStatus | null {
  return s.status === 'loading' ? prev : s.status
}

// Whether the profile step of the chooser should open for this update.
// needs-choice opens on every entry into it; missing once per app run,
// also with no profile left to pick (then the dialog only explains it):
// a missing profile is never silent, and Settings may never be opened.
export function profileChooserTrigger(
  prevSettled: ProfileStatus | null,
  s: ProfileState,
  missingShown: boolean
): 'needs-choice' | 'missing' | null {
  if (s.status === 'needs-choice' && s.profiles.length > 0 && prevSettled !== 'needs-choice') return 'needs-choice'
  if (s.status === 'missing' && prevSettled !== 'missing' && !missingShown) return 'missing'
  return null
}

// The profile step has nothing left to ask in these states.
export function profileChoiceSettled(s: ProfileState): boolean {
  return (
    s.status === 'single' ||
    s.status === 'chosen' ||
    s.status === 'unsupported' ||
    s.status === 'not-connected' ||
    (s.profiles.length === 0 && s.status !== 'missing')
  )
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

// «последний раз: сегодня 18:30» / «вчера 18:30» / a date. Local time.
// A timestamp slightly ahead of `now` (clock skew, a write right now)
// counts as today.
export function lastUsedNote(ts: number | null, now: number, lang: 'ru' | 'en'): ProfileNote | null {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return null
  const locale = lang === 'ru' ? 'ru-RU' : 'en-US'
  const d = new Date(ts)
  const today = new Date(now)
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  if (sameDay(d, today) || (ts > now && ts - now < 36e5)) {
    return { key: 'profile.lastUsed.today', vars: { time } }
  }
  if (sameDay(d, yesterday)) return { key: 'profile.lastUsed.yesterday', vars: { time } }
  const date = d.toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {})
  })
  return { key: 'profile.lastUsed.date', vars: { date } }
}
