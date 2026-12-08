// Which Google account eCoda uses.
//
// A browser can be signed in to several Google accounts; the cookies cover
// all of them and YouTube picks one by index (X-Goog-AuthUser /
// ?authuser=N). The order changes when the user signs in or out in the
// browser, so the choice is stored by channel id (config.selectedAccount)
// and the index is re-resolved here on every startup reconnect, connect,
// session refresh and manual refresh. The resolved index goes to every
// request path through setActiveIdentity (page proxy, harvested tokens),
// resetInnertube (youtubei.js) and the yt-dlp calls, which read it per
// request.
//
// Brand channels: each Google account may own some. They share its index;
// requests act for one through its pageId (setActiveIdentity: proxy page
// and youtubei.js). yt-dlp stays on the Google account. Switching between
// identities on one index is a full account switch (caches, history queue,
// views).
//
// Discovery: account/account_menu for index 0, 1, … (cap MAX_ACCOUNTS); a
// signed-out index is skipped and the walk ends after MAX_SIGNED_OUT_GAP of
// them in a row (Google keeps the slot of an account signed out in the
// middle, the accounts after it stay signed in); account/accounts_list for the
// email and the brand channels of each signed-in index (a failure leaves
// them out and marks the brand list incomplete). A signed-in
// index without a channel is keyed by a hash of its email; with neither it
// is listed but not selectable.

import {
  clearSelectedAccount,
  getBrowser,
  getSelectedAccount,
  setSelectedAccount
} from './auth'
import { getActiveAuthUser, getActiveIdentity, getActivePageId, sameIdentity, type Identity } from './auth-user'
import {
  decideStatus,
  emailKey,
  shouldRetryOnDefaultIndex,
  idTail,
  isAccountKey,
  parseAccountMenu,
  parseAccountsListIdentities,
  parseHeaderlessMenu,
  type AccountInfo,
  type AccountsListIdentities,
  type AccountStatus
} from './account-parse'
import { CodedError, codeFromUnknown, isCoded, toCoded } from './errors'
import { getAudioPatchStatus, onAudioPatchStatus } from './ytdlp'
import { loggedInFlag } from './innertube-response'
import { innertubeFetch, setActiveIdentity } from './token-harvest'
import { resetInnertube } from './metadata'
import { clearResolverCache } from './resolver'

export type { AccountInfo, AccountStatus } from './account-parse'

export interface AccountState {
  status: AccountStatus
  accounts: AccountInfo[]
  selectedChannelId: string | null
  selectedName: string | null
  activeIndex: number
  activePageId: string | null
  audioFollowsAccount: boolean | null
  error: string | null
}

// 'profile': the browser profile changed (see profiles.ts); the cookies now
// belong to another set of accounts, so it starts over like 'connect'.
export type AccountReason = 'startup' | 'connect' | 'session-refresh' | 'refresh' | 'disconnect' | 'profile'

const MAX_ACCOUNTS = 10
// Signed-out indices in a row that end the walk. Google leaves a hole where
// an account was signed out: seen live on a Mac Firefox (2026-12-08) as
// index 0 signed in, 1 signed out, 2 and 3 signed in. Stopping at the first
// hole hid both later accounts and their brand channels.
const MAX_SIGNED_OUT_GAP = 3

let state: AccountState = {
  status: 'loading',
  accounts: [],
  selectedChannelId: null,
  selectedName: null,
  activeIndex: 0,
  activePageId: null,
  audioFollowsAccount: null,
  error: null
}
const listeners = new Set<(s: AccountState) => void>()
// Bumped on disconnect: a discovery that started before it is dropped.
let generation = 0
interface Discovery {
  accounts: AccountInfo[]
  // false: YouTube rejected a later index twice, so the walk stopped before
  // reaching a signed-out index and accounts past it are unknown.
  complete: boolean
  // false: accounts_list failed for some index, so its brand channels are
  // unknown this time.
  brandsComplete: boolean
}
// True when status 'error' came from an incomplete walk whose account list
// is current (indices fresh); picks from that list are allowed.
let partialListFresh = false
let discoveryInflight: Promise<Discovery> | null = null
// resolveActiveAccount runs (connected path) in progress. 0 with status
// 'loading' means nothing is discovering: discovery never ran this session.
let resolvesRunning = 0

// Asked before an automatic account choice is saved. index.ts points it at
// the profile state: while the browser profile is still to be chosen
// ('needs-choice') or the chosen one is gone ('missing'), the cookies come
// from whichever profile was used last, maybe someone else's. Its only
// account is then used for this session but not saved; the choice is made
// once the profile is known. Kept as a hook so this module does not import
// profiles.ts.
let autoSelectAllowed: () => boolean = () => true
export function setAutoSelectGate(fn: () => boolean): void {
  autoSelectAllowed = fn
}

// Key (channel id, email key or brand key) of the identity listed at the
// identity's index with its brand pageId (null = the Google account
// itself); null when the list has nothing there.
function accountAt(list: readonly AccountInfo[], id: Identity): string | null {
  return list.find((a) => a.index === id.authUser && (a.pageId ?? null) === (id.pageId ?? null))?.channelId || null
}

// Commit queue: every step that reads or writes the saved selection and
// applies an index (resolve, select, disconnect) runs here one at a time.
// Without it a discovery that read the old choice could save and apply it
// after the user had picked another account (config says B, requests go to
// A), or a select queued behind a disconnect could bring a cleared choice
// back.
let commitChain: Promise<unknown> = Promise.resolve()
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = commitChain.then(fn, fn)
  commitChain = run.catch(() => undefined)
  return run
}

function snapshot(): AccountState {
  return { ...state, accounts: state.accounts.map((a) => ({ ...a })) }
}

function setState(patch: Partial<AccountState>): void {
  state = {
    ...state,
    ...patch,
    activeIndex: getActiveAuthUser(),
    activePageId: getActivePageId(),
    audioFollowsAccount: getAudioPatchStatus()
  }
  const s = snapshot()
  for (const cb of listeners) {
    try {
      cb(s)
    } catch (err) {
      console.warn('[accounts] state listener failed:', err)
    }
  }
}

onAudioPatchStatus(() => setState({}))

export function getAccountState(): AccountState {
  return snapshot()
}

// Who requests go to right now, per the last account discovery: the key
// (channel id, email key or brand key) of the identity active now (index +
// brand pageId), so plays never cross channels. null while
// that is not known: discovery still running, or failed with a list that
// may be stale, or nobody listed at that index. `known`: signed-in
// Google accounts with a key in that list (brands not counted).
// `activeIsBrand`: requests currently act for a brand channel.
// `needsDiscovery`: active is unknown and nothing will fix that by itself
// (the last discovery failed with a stale list, or none ever ran), so a
// caller that needs the account (history flush) may start one.
export function activeAccountIdentity(): {
  active: string | null
  known: number
  activeIsBrand: boolean
  selected: string | null
  needsDiscovery: boolean
} {
  const fresh =
    state.status !== 'loading' && state.status !== 'not-connected' && (state.status !== 'error' || partialListFresh)
  const stale = (state.status === 'error' && !partialListFresh) || state.status === 'loading'
  return {
    active: fresh ? accountAt(state.accounts, getActiveIdentity()) : null,
    // Google accounts only: brand channels are not separate sign-ins.
    known: fresh ? state.accounts.filter((a) => !!a.channelId && !a.pageId).length : 0,
    activeIsBrand: getActiveIdentity().pageId != null,
    selected: state.selectedChannelId,
    needsDiscovery: stale && resolvesRunning === 0
  }
}

export function onAccountState(cb: (s: AccountState) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

// Points every later request at account index n, acting for brand pageId
// (null = the Google account itself). Returns true when either changed;
// caches bound to the old identity are dropped.
function applyIdentity(n: number, pageId: string | null): boolean {
  const changed = setActiveIdentity(n, pageId)
  if (changed) {
    resetInnertube()
    clearResolverCache()
    console.log(
      `[accounts] active account index -> ${getActiveAuthUser()}${getActivePageId() ? ' (brand channel)' : ''}`
    )
  }
  return changed
}

// Launch: start on the identity (index + brand pageId) the selected account
// had last time, so the first page load is usually already right.
// Discovery verifies it.
export async function primeAccountIndex(): Promise<void> {
  try {
    const sel = await getSelectedAccount()
    if (sel?.lastIndex !== undefined) setActiveIdentity(sel.lastIndex, sel.pageId ?? null)
    setState({ selectedChannelId: sel?.channelId ?? null, selectedName: sel?.name || null })
  } catch (err) {
    console.warn('[accounts] could not read the saved account:', err)
  }
}

// The email and brand channels of the Google account at `index`. null =
// the request itself failed (not "no email in the answer"). Always for the
// Google account itself (an explicit index never acts for a brand).
async function fetchIdentities(index: number): Promise<AccountsListIdentities | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const json = await innertubeFetch('/account/accounts_list', {}, { authUser: index })
      return parseAccountsListIdentities(json)
    } catch (err) {
      console.warn(`[accounts] accounts_list for index ${index} failed (try ${attempt + 1}): ${codeFromUnknown(err)}`)
    }
  }
  return null
}

async function fetchMenu(index: number): Promise<unknown> {
  try {
    return await innertubeFetch('/account/account_menu', {}, { authUser: index })
  } catch (err) {
    // Past index 0 any failure (network, timeout, a passing auth rejection)
    // gets one more try before it cuts the list short.
    if (index === 0) throw err
    console.warn(`[accounts] account_menu for index ${index} failed, retrying: ${codeFromUnknown(err)}`)
    return innertubeFetch('/account/account_menu', {}, { authUser: index })
  }
}

async function discover(): Promise<Discovery> {
  const found: AccountInfo[] = []
  const seen = new Set<string>()
  // A channel-less index whose email lookup failed has no key this time; the
  // walk is then incomplete so a saved email-keyed choice is never reported
  // missing because of a passing network error.
  let complete = true
  let brandsComplete = true
  let signedOutRun = 0
  for (let i = 0; i < MAX_ACCOUNTS; i++) {
    let json: unknown
    try {
      json = await fetchMenu(i)
    } catch (err) {
      // Unused indices answer with a signed-out menu, not 401/403, so a
      // rejection here does not mean "end of the list". Stop, but say the
      // walk is incomplete: the caller must not call the selected account
      // missing on this result.
      if (i > 0 && isCoded(err) && err.code === 'auth') {
        console.warn(`[accounts] index ${i}: rejected twice (auth); the account list is incomplete`)
        return { accounts: found, complete: false, brandsComplete }
      }
      throw err
    }
    // No header: signed out, unless the response itself says signed in
    // (a headerless menu seen live, see parseHeaderlessMenu).
    const menu =
      parseAccountMenu(json, i) ?? (loggedInFlag(json) === '1' ? parseHeaderlessMenu(json, i) : null)
    if (!menu) {
      if (++signedOutRun >= MAX_SIGNED_OUT_GAP) break
      continue
    }
    signedOutRun = 0
    const ids = await fetchIdentities(i)
    if (!ids) brandsComplete = false
    const email = ids?.email ?? null
    let parsed = menu
    // The menu belongs to whichever identity the browser has active for this
    // index; with a brand active there it shows the brand. The Google
    // account's own identity then comes from accounts_list.
    if (ids?.own && menu.channelId && ids.brands.some((b) => b.channelId === menu.channelId)) {
      parsed = {
        ...menu,
        channelId: ids.own.channelId,
        name: ids.own.name || menu.name,
        handle: ids.own.handle,
        photo: ids.own.photo
      }
    } else if (ids?.own && !menu.channelId) {
      // The menu links no channel (no "Your channel" item, or no header at
      // all): the account's own identity from accounts_list fills the gaps.
      parsed = {
        ...menu,
        channelId: ids.own.channelId,
        name: menu.name || ids.own.name,
        handle: menu.handle ?? ids.own.handle,
        photo: menu.photo ?? ids.own.photo
      }
    }
    if (!parsed.channelId && !ids) complete = false
    const key = parsed.channelId || (email ? emailKey(email) : '')
    // An index that falls back to an account already listed.
    if (key && seen.has(key)) continue
    if (key) seen.add(key)
    const brands: AccountInfo[] = []
    for (const b of ids?.brands ?? []) {
      if (seen.has(b.channelId)) continue
      seen.add(b.channelId)
      brands.push({
        index: i,
        channelId: b.channelId,
        name: b.name,
        handle: b.handle,
        photo: b.photo,
        // Premium belongs to the Google account.
        premium: parsed.premium,
        email,
        pageId: b.pageId,
        parentKey: key || null
      })
    }
    // Names may be logged once per discovery; emails, their hashes and
    // pageIds never.
    const what = parsed.channelId
      ? idTail(parsed.channelId)
      : key
        ? 'no channel'
        : 'no channel, no email (not selectable)'
    console.log(`[accounts] index ${i}: ${parsed.name} ${what} premium=${parsed.premium} brands=${brands.length}`)
    const info: AccountInfo = { ...parsed, channelId: key, email, pageId: null, parentKey: null }
    if (!key) info.selectable = false
    found.push(info, ...brands)
  }
  return { accounts: found, complete, brandsComplete }
}

function discoverShared(): Promise<Discovery> {
  if (discoveryInflight) return discoveryInflight
  const p = discover().finally(() => {
    if (discoveryInflight === p) discoveryInflight = null
  })
  discoveryInflight = p
  return p
}

// Re-discovers the accounts and points requests at the selected one.
// Returns true when the active account changed (the caller tells the
// renderer to reload): another index, or another person at the same index
// (the cookies now come from another browser profile or the browser's
// accounts were reordered). `isCurrent` is asked before applying the result: a discovery
// overtaken by Connect/Disconnect must not touch the new session.
export async function resolveActiveAccount(
  reason: AccountReason,
  isCurrent: () => boolean = () => true
): Promise<boolean> {
  if (reason === 'disconnect' || reason === 'connect' || reason === 'profile') {
    // A discovery still running belongs to the previous session: its
    // result is dropped, and nobody may join it.
    generation++
    discoveryInflight = null
  }
  if (reason === 'disconnect') {
    // In the commit queue, so a select already writing finishes first and
    // its write is then cleared here, never the other way round.
    return exclusive(async () => {
      try {
        await clearSelectedAccount()
      } catch (err) {
        console.warn('[accounts] could not clear the saved account:', err)
      }
      const changed = applyIdentity(0, null)
      setState({
        status: 'not-connected',
        accounts: [],
        selectedChannelId: null,
        selectedName: null,
        error: null
      })
      return changed
    })
  }

  resolvesRunning++
  try {
    return await resolveConnected(reason, isCurrent)
  } finally {
    resolvesRunning--
  }
}

async function resolveConnected(reason: AccountReason, isCurrent: () => boolean): Promise<boolean> {
  const gen = generation
  const superseded = (): boolean => gen !== generation || !isCurrent()
  if (!(await getBrowser())) {
    setState({ status: 'not-connected', accounts: [], error: null })
    return false
  }
  // A quiet re-discovery after a failed one (the history recheck, every few
  // minutes while offline) keeps showing the error instead of flipping to
  // loading and back.
  const quietRetry = reason === 'session-refresh' && state.status === 'error'
  if (
    !quietRetry &&
    (state.accounts.length === 0 || reason === 'refresh' || state.status === 'not-connected')
  ) {
    setState({ status: 'loading', error: null })
  }

  // The result reports a change against this, so a retry on index 0 that
  // ends there (or fails there) is announced too.
  const start = getActiveIdentity()
  // Who the views on screen were loaded for, when the previous list says.
  const startWho = accountAt(state.accounts, start)
  let found: Discovery = { accounts: [], complete: true, brandsComplete: true }
  let failure: unknown = null
  try {
    found = await discoverShared()
  } catch (err) {
    failure = err
  }
  if (superseded()) {
    console.log(`[accounts] ${reason}: superseded by connect/disconnect; result dropped`)
    return false
  }
  // Identity the retry moved away from; restored if the retry fails too.
  let retriedFrom: Identity | null = null
  const failedOn = getActiveIdentity()
  if (failure !== null && shouldRetryOnDefaultIndex(isCoded(failure) ? failure.code : null, failedOn.authUser)) {
    // The proxy page is loaded for the active index. If that account is gone
    // from the browser, the page may come back without a usable ytcfg and
    // every probe fails, whatever index it names. Retry once from the
    // default account's page. The move to index 0 goes through the commit
    // queue and only happens when no commit (a user's pick) has moved the
    // index meanwhile; otherwise the retry runs on that newer index.
    const moved = await exclusive(async () => {
      if (superseded() || !sameIdentity(getActiveIdentity(), failedOn)) return false
      applyIdentity(0, null)
      return true
    })
    if (superseded()) {
      console.log(`[accounts] ${reason}: superseded by connect/disconnect; result dropped`)
      return false
    }
    console.warn(
      `[accounts] ${reason}: discovery failed on index ${failedOn.authUser}, retrying from index ${getActiveAuthUser()}`
    )
    if (moved) retriedFrom = failedOn
    failure = null
    try {
      found = await discoverShared()
    } catch (err) {
      failure = err
    }
    if (superseded()) {
      console.log(`[accounts] ${reason}: superseded by connect/disconnect; result dropped`)
      return false
    }
  }
  const accounts = found.accounts

  // Decide, save and apply in the commit queue: the saved selection is read
  // inside it, so an account picked by the user while discovery ran (or
  // while this waited) is what gets applied, never this run's older view.
  return exclusive(async () => {
    if (superseded()) return false
    const sel = await getSelectedAccount().catch(() => null)
    const d = decideStatus({
      connected: true,
      accounts,
      selectedChannelId: sel?.channelId ?? null,
      failed: failure !== null,
      complete: found.complete,
      brandsComplete: found.brandsComplete,
      selectedIsBrand: !!sel && (!!sel.pageId || sel.channelId.startsWith('pg:'))
    })

    if (d.status === 'error') {
      const err =
        failure !== null
          ? toCoded(failure, codeFromUnknown(failure))
          : found.complete
            ? new CodedError('account-partial', 'account list incomplete: brand channels could not be read')
            : new CodedError('account-partial', 'account list incomplete: YouTube rejected a later index')
      // The retry moved to index 0 and failed as well: go back to the index
      // the saved choice pointed at, unless a commit moved it meanwhile.
      if (retriedFrom !== null && sameIdentity(getActiveIdentity(), { authUser: 0, pageId: null })) {
        applyIdentity(retriedFrom.authUser, retriedFrom.pageId)
      }
      console.warn(
        `[accounts] ${reason}: discovery failed, keeping index ${getActiveAuthUser()}: ${err.message}`
      )
      // A partial walk still produced a fresh list: publish it so the user can
      // pick an account that was found. A failed walk keeps the previous list.
      partialListFresh = failure === null
      setState({
        ...(partialListFresh ? { accounts } : {}),
        status: 'error',
        selectedChannelId: sel?.channelId ?? null,
        selectedName: sel?.name || null,
        error: err.message
      })
      return !sameIdentity(getActiveIdentity(), start)
    }

    partialListFresh = false
    let selected = sel
    if (d.autoSelect) {
      const a = d.autoSelect
      selected = { channelId: a.channelId, name: a.name, handle: a.handle, lastIndex: a.index, pageId: a.pageId }
      if (!autoSelectAllowed()) {
        console.log('[accounts] browser profile not chosen yet: the only account is used but not saved')
      } else {
        try {
          await setSelectedAccount(selected)
        } catch (err) {
          console.warn('[accounts] could not save the account:', err)
        }
      }
    } else if (
      d.status === 'ok' &&
      sel &&
      d.activeIndex !== null &&
      (sel.lastIndex !== d.activeIndex || (sel.pageId ?? null) !== d.activePageId) &&
      // A brand selection never loses its pageId hint to a match on a
      // Google-account entry (decideStatus refuses that match anyway).
      !(sel.pageId && d.activePageId === null)
    ) {
      // Keep the launch hints (and the display name) current.
      const hit = accounts.find((a) => a.channelId === sel.channelId)
      selected = {
        channelId: sel.channelId,
        name: hit?.name || sel.name,
        handle: hit?.handle ?? sel.handle,
        lastIndex: d.activeIndex,
        pageId: d.activePageId
      }
      try {
        await setSelectedAccount(selected)
      } catch (err) {
        console.warn('[accounts] could not save the account:', err)
      }
    }
    if (superseded()) return false

    if (d.activeIndex !== null) applyIdentity(d.activeIndex, d.activePageId)
    console.log(
      `[accounts] ${reason}: ${accounts.length} account(s), status=${d.status}, index=${getActiveAuthUser()}, selected=${idTail(selected?.channelId ?? '')}`
    )
    setState({
      status: d.status,
      accounts,
      selectedChannelId: selected?.channelId ?? null,
      selectedName: selected?.name || null,
      error: null
    })
    const end = getActiveIdentity()
    if (!sameIdentity(end, start)) return true
    // Same identity, someone else behind it: the views must reload as well.
    return startWho !== null && accountAt(accounts, end) !== startWho
  })
}

// The browser profile is about to change: the saved account belonged to
// the old profile's cookies. Drops any discovery in flight (generation),
// clears the choice in the commit queue (so a select already writing
// finishes first and is then cleared) and goes back to the default index
// until resolveActiveAccount('profile') runs on the new cookies.
//
// `keepSelection`: the saved PROFILE choice did not change (its folder went
// missing and came back, or the fallback while it is missing), so the saved
// account still belongs to it; resolveActiveAccount('profile') re-matches
// it by channel id instead of asking the user again.
export async function clearAccountsForProfileSwitch(opts: { keepSelection?: boolean } = {}): Promise<void> {
  generation++
  discoveryInflight = null
  await exclusive(async () => {
    if (!opts.keepSelection) {
      try {
        await clearSelectedAccount()
      } catch (err) {
        console.warn('[accounts] could not clear the saved account:', err)
      }
    }
    partialListFresh = false
    applyIdentity(0, null)
    setState(
      opts.keepSelection
        ? { status: 'loading', accounts: [], error: null }
        : {
            status: 'loading',
            accounts: [],
            selectedChannelId: null,
            selectedName: null,
            error: null
          }
    )
  })
}

export async function refreshAccounts(): Promise<{ state: AccountState; changed: boolean }> {
  const changed = await resolveActiveAccount('refresh')
  return { state: getAccountState(), changed }
}

// User picked an account in Settings / the chooser.
export async function selectAccount(
  channelId: unknown
): Promise<{ ok: boolean; changed: boolean; error?: string }> {
  if (!isAccountKey(channelId)) {
    return { ok: false, changed: false, error: new CodedError('invalid', 'invalid account id').message }
  }
  const gen = generation
  const disconnected = () => ({
    ok: false,
    changed: false,
    error: new CodedError('not-connected', 'disconnected').message
  })
  if (!(await getBrowser())) {
    return { ok: false, changed: false, error: new CodedError('not-connected', 'no browser connected').message }
  }
  let changedByRefresh = false
  // Not in the list, or the list is what a failed discovery left behind
  // (its indices may be stale): look again first.
  if (state.status === 'error' || !state.accounts.some((a) => a.channelId === channelId)) {
    changedByRefresh = await resolveActiveAccount('refresh')
  }
  if (gen !== generation) return disconnected()
  return exclusive(async () => {
    // Checked inside the queue: a disconnect that came first has cleared
    // the selection, and writing it back would hand the next Connect (maybe
    // with another browser) a foreign choice.
    if (gen !== generation) return disconnected()
    // Looked up here, not before queueing: a discovery that committed in
    // between may have published a list where the account sits at another
    // index.
    if (state.status === 'error' && !partialListFresh) {
      return {
        ok: false,
        changed: changedByRefresh,
        error: state.error ?? new CodedError('unknown', 'account discovery failed').message
      }
    }
    const t = state.accounts.find((a) => a.channelId === channelId && a.selectable !== false)
    if (!t) {
      return {
        ok: false,
        changed: changedByRefresh,
        error: new CodedError('account-gone', 'account not found in the browser').message
      }
    }
    const before = getActiveIdentity()
    try {
      await setSelectedAccount({
        channelId: t.channelId,
        name: t.name,
        handle: t.handle,
        lastIndex: t.index,
        pageId: t.pageId ?? null
      })
    } catch (err) {
      return { ok: false, changed: changedByRefresh, error: toCoded(err, 'unknown').message }
    }
    if (gen !== generation) {
      // Disconnect bumps the generation before it queues its own clear,
      // which runs after this; nothing to undo here.
      return disconnected()
    }
    applyIdentity(t.index, t.pageId ?? null)
    console.log(`[accounts] selected ${idTail(t.channelId)} at index ${t.index}${t.pageId ? ' (brand channel)' : ''}`)
    setState({
      status: 'ok',
      selectedChannelId: t.channelId,
      selectedName: t.name,
      error: null
    })
    // Another brand channel on the same index is a switch too.
    return { ok: true, changed: !sameIdentity(getActiveIdentity(), before) || changedByRefresh }
  })
}
