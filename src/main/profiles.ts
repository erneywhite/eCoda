// Which profile of the connected browser eCoda reads the cookies from.
//
// Chain: browser → profile (here) → Google account inside that profile
// (accounts.ts). The choice is stored per browser in config.browserProfile
// and re-validated on every startup and connect: the folder must still be
// there and hold a cookies database, otherwise the status is 'missing' and
// yt-dlp falls back to its own pick until the user chooses again (the
// renderer shows a warning, never silent).
//
// The decided profile goes to storeActiveProfile (browser-profiles.ts),
// which ytdlpBrowserArg in auth.ts reads on every yt-dlp call. Switching
// profiles also needs a cookie re-import and an account re-resolve; that
// pipeline lives in index.ts next to the other auth flows and runs inside
// withProfileLock, as does every decision made here.

import {
  clearBrowserProfile,
  getBrowser,
  getBrowserProfile,
  getProfileSource,
  setBrowserProfile
} from './auth'
import {
  decideProfileStatus,
  enumerateProfiles,
  firefoxGroupDbs,
  nodeProfileFs,
  profileLogLabel,
  sameProfileId,
  storeActiveProfile,
  type BrowserProfile,
  type GroupProfile,
  type ProfileDecision,
  type ProfileGroups,
  type ProfileState
} from './browser-profiles'

export type { BrowserProfile, ProfileState, ProfileStatus } from './browser-profiles'

export type ProfileReason = 'startup' | 'connect' | 'refresh' | 'select' | 'disconnect'

// Profile folders compare case-insensitively where the file system does.
const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin'

let state: ProfileState = {
  status: 'loading',
  browser: null,
  profiles: [],
  selectedId: null,
  selectedName: null,
  activeId: null
}
const listeners = new Set<(s: ProfileState) => void>()

function snapshot(): ProfileState {
  return { ...state, profiles: state.profiles.map((p) => ({ ...p })) }
}

function setState(next: ProfileState): void {
  state = next
  const s = snapshot()
  for (const cb of listeners) {
    try {
      cb(s)
    } catch (err) {
      console.warn('[profiles] state listener failed:', err)
    }
  }
}

export function getProfileState(): ProfileState {
  return snapshot()
}

export function onProfileState(cb: (s: ProfileState) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

// Every decision and every switch runs here one at a time, so a refresh
// can't commit an older view over a profile the user has just picked.
let chain: Promise<unknown> = Promise.resolve()
export function withProfileLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn)
  chain = run.catch(() => undefined)
  return run
}

export function sameProfile(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b
  return sameProfileId(a, b, CASE_INSENSITIVE)
}

// Reads Firefox profile-manager databases (path → rows, null = unreadable).
// index.ts sets it to the bundled-Python reader; until then (and in tests)
// nothing is read and the labels come from profiles.ini / folder names.
export type ProfileGroupReader = (dbPaths: string[]) => Promise<Record<string, GroupProfile[] | null>>
let groupReader: ProfileGroupReader = async () => ({})
export function setProfileGroupReader(fn: ProfileGroupReader): void {
  groupReader = fn
}

async function readGroups(dbs: string[]): Promise<ProfileGroups> {
  if (dbs.length === 0) return new Map()
  try {
    return new Map(Object.entries(await groupReader(dbs)))
  } catch (err) {
    // Labels fall back to profiles.ini / folder names; never logs names.
    console.warn('[profiles] could not read the Firefox profile groups:', (err as Error)?.name ?? 'error')
    return new Map()
  }
}

// Fresh list for one browser. supported=false: the browser has no profiles
// to pick from (Safari, Opera).
export async function listProfiles(browser: string): Promise<{ supported: boolean; profiles: BrowserProfile[] }> {
  const source = getProfileSource(browser)
  if (!source) return { supported: false, profiles: [] }
  const groups =
    source.family === 'firefox' ? await readGroups(firefoxGroupDbs(source.roots, nodeProfileFs)) : undefined
  return { supported: true, profiles: enumerateProfiles(source, nodeProfileFs, CASE_INSENSITIVE, groups) }
}

// What a decision for `browser` would be, without saving or applying it.
// Connect uses it to read the right profile before the browser is saved.
export async function previewProfile(browser: string): Promise<ProfileDecision> {
  const saved = await getBrowserProfile().catch(() => null)
  const { supported, profiles } = await listProfiles(browser)
  return decideProfileStatus({
    supported,
    profiles,
    saved: saved && saved.browser === browser ? saved : null,
    caseInsensitive: CASE_INSENSITIVE
  })
}

// Re-reads the browser and the saved choice, lists the profiles, decides,
// saves an automatic choice and applies the result. Returns whether the
// profile yt-dlp uses changed. Call inside withProfileLock.
// `listed` reuses a listing the caller has just made for this browser.
export async function decideAndApplyProfile(
  reason: ProfileReason,
  listed?: { browser: string; supported: boolean; profiles: BrowserProfile[] }
): Promise<{ changed: boolean }> {
  const browser = await getBrowser()
  if (!browser) {
    const changed = storeActiveProfile(null)
    setState({
      status: 'not-connected',
      browser: null,
      profiles: [],
      selectedId: null,
      selectedName: null,
      activeId: null
    })
    return { changed }
  }
  const savedRaw = await getBrowserProfile().catch(() => null)
  let saved = savedRaw && savedRaw.browser === browser ? savedRaw : null
  if (savedRaw && !saved) {
    // Left over from another browser: it can never apply here.
    await clearBrowserProfile().catch((err) => console.warn('[profiles] could not clear the saved profile:', err))
  }
  const { supported, profiles } = listed && listed.browser === browser ? listed : await listProfiles(browser)
  const d = decideProfileStatus({ supported, profiles, saved, caseInsensitive: CASE_INSENSITIVE })
  if (d.save) {
    const next = { browser, id: d.save.id, name: d.save.name }
    try {
      await setBrowserProfile(next)
      saved = next
    } catch (err) {
      console.warn('[profiles] could not save the profile:', err)
    }
  }
  const changed = storeActiveProfile(d.activeId ? { browser, id: d.activeId } : null, CASE_INSENSITIVE)
  console.log(
    `[profiles] ${reason}: ${browser}, ${profiles.length} profile(s), status=${d.status}, active=${profileLogLabel(d.activeId)}${
      d.status === 'missing' ? `, saved=${profileLogLabel(saved?.id)} not found` : ''
    }`
  )
  setState({
    status: d.status,
    browser,
    profiles,
    selectedId: saved?.id ?? null,
    selectedName: saved?.name || null,
    activeId: d.activeId
  })
  return { changed }
}

export function resolveProfile(reason: ProfileReason): Promise<{ changed: boolean }> {
  return withProfileLock(() => (reason === 'startup' ? decideStartup() : decideAndApplyProfile(reason)))
}

// Startup decision without waiting for Firefox's profile-group database.
// Reading it spawns the bundled Python (cold start, antivirus scan), and
// the startup reconnect waits on this decision. With a saved choice the
// decision only needs that folder: it is looked up in the listing without
// group rows (profiles.ini entries plus every folder under Profiles/, a
// superset of the real list), applied right away, and the full listing
// with the profile-manager names follows in the background and replaces
// the provisional list. Without a saved choice, or when the saved folder
// is not in the superset (a group-only profile at an absolute path), the
// normal decision runs and waits for the read.
async function decideStartup(): Promise<{ changed: boolean }> {
  const browser = await getBrowser()
  const source = browser ? getProfileSource(browser) : null
  const savedRaw = browser ? await getBrowserProfile().catch(() => null) : null
  const saved = savedRaw && savedRaw.browser === browser ? savedRaw : null
  if (!browser || !source || source.family !== 'firefox' || !saved) return decideAndApplyProfile('startup')
  if (firefoxGroupDbs(source.roots, nodeProfileFs).length === 0) return decideAndApplyProfile('startup')
  const quick = enumerateProfiles(source, nodeProfileFs, CASE_INSENSITIVE, new Map())
  const hit = quick.find((p) => sameProfile(p.id, saved.id))
  if (!hit) return decideAndApplyProfile('startup')
  const changed = storeActiveProfile({ browser, id: hit.id }, CASE_INSENSITIVE)
  console.log(`[profiles] startup: ${browser}, saved profile ${profileLogLabel(hit.id)} found; names follow`)
  setState({
    status: quick.length === 1 ? 'single' : 'chosen',
    browser,
    profiles: quick,
    selectedId: saved.id,
    // The saved label, not the folder name the provisional list carries.
    selectedName: saved.name || null,
    activeId: hit.id
  })
  // Queued behind this decision (and anything already waiting for the lock).
  void withProfileLock(() => relabelAfterStartup(browser, hit.id)).catch((err) =>
    console.warn('[profiles] startup relabel failed:', err)
  )
  return { changed }
}

// Full listing after the provisional startup decision. Applied as a normal
// decision when it keeps the same active profile (the usual case: it only
// brings the names and drops leftover folders). When the full listing
// would pick another profile, the active one stays: the session holds its
// cookies, and moving needs the switch pipeline (profile:refresh or a pick
// in Settings); only the list is replaced.
async function relabelAfterStartup(browser: string, activeId: string): Promise<void> {
  if ((await getBrowser()) !== browser || !sameProfile(state.activeId, activeId) || state.browser !== browser) {
    return
  }
  const savedRaw = await getBrowserProfile().catch(() => null)
  const saved = savedRaw && savedRaw.browser === browser ? savedRaw : null
  const { supported, profiles } = await listProfiles(browser)
  // Re-checked after the read: a Disconnect or a switch may have run.
  if (state.browser !== browser || !sameProfile(state.activeId, activeId)) return
  const d = decideProfileStatus({ supported, profiles, saved, caseInsensitive: CASE_INSENSITIVE })
  if (sameProfile(d.activeId, activeId)) {
    await decideAndApplyProfile('startup', { browser, supported, profiles })
    return
  }
  console.warn(`[profiles] startup: full listing differs from the saved profile; kept ${profileLogLabel(activeId)}`)
  // A saved profile that the full listing no longer has (removed in the
  // browser's profile manager, folder left on disk) must show as missing,
  // not pass silently.
  setState({ ...state, profiles, status: d.status === 'missing' ? 'missing' : state.status })
}

// The user's pick, after the switch pipeline has read the new profile's
// cookies. `profiles` is the fresh list the pick was validated against.
// Call inside withProfileLock.
export async function commitProfileChoice(
  browser: string,
  profile: BrowserProfile,
  profiles: BrowserProfile[]
): Promise<{ changed: boolean }> {
  await setBrowserProfile({ browser, id: profile.id, name: profile.name })
  const changed = storeActiveProfile({ browser, id: profile.id }, CASE_INSENSITIVE)
  console.log(`[profiles] selected ${browser} profile ${profileLogLabel(profile.id)}`)
  setState({
    status: profiles.length === 1 ? 'single' : 'chosen',
    browser,
    profiles,
    selectedId: profile.id,
    selectedName: profile.name || null,
    activeId: profile.id
  })
  return { changed }
}

// Puts back the profile yt-dlp read before a decision, when the profile the
// decision picked could not be read: the active profile must always be one
// whose cookies the session holds. The rest of the state (status, list,
// saved choice) stays as decided, so a 'missing' warning still shows.
// Call inside withProfileLock.
export function restoreActiveProfile(prev: { browser: string; id: string } | null): void {
  storeActiveProfile(prev, CASE_INSENSITIVE)
  const activeId = prev && prev.browser === state.browser ? prev.id : null
  if (!sameProfile(activeId, state.activeId)) {
    console.log(`[profiles] kept reading ${profileLogLabel(activeId)}`)
    setState({ ...state, activeId })
  }
}

async function applyDisconnected(): Promise<void> {
  if (!(await getBrowser())) {
    await clearBrowserProfile().catch((err) => console.warn('[profiles] could not clear the saved profile:', err))
  }
  storeActiveProfile(null)
  setState({
    status: 'not-connected',
    browser: null,
    profiles: [],
    selectedId: null,
    selectedName: null,
    activeId: null
  })
}

// Disconnect. auth.disconnect() has cleared the config already; cleared
// again here, inside the lock, in case a profile pick that was running
// wrote its choice after that.
export function resetProfilesForDisconnect(): Promise<void> {
  return withProfileLock(applyDisconnected)
}

// Same reset without waiting for the lock, for a Disconnect that must not
// hang behind a profile switch (a cookie read plus account discovery). The
// locked reset queued by resetProfilesForDisconnect still runs after the
// switch and clears whatever it wrote late.
export function forceProfilesDisconnected(): Promise<void> {
  return applyDisconnected()
}
