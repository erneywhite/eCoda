// Which Google account eCoda uses.
//
// A browser can be signed in to several Google accounts; the cookies cover
// all of them and YouTube picks one by index (X-Goog-AuthUser /
// ?authuser=N). The order changes when the user signs in or out in the
// browser, so the choice is stored by channel id (config.selectedAccount)
// and the index is re-resolved here on every startup reconnect, connect,
// session refresh and manual refresh. The resolved index goes to every
// request path through setActiveAuthUser (page proxy, harvested tokens),
// resetInnertube (youtubei.js) and the yt-dlp calls, which read it per
// request.
//
// Discovery: account/account_menu for index 0, 1, … until the first index
// that is not signed in (cap MAX_ACCOUNTS); account/accounts_list for the
// email of each signed-in index (optional, failures ignored).

import {
  clearSelectedAccount,
  getBrowser,
  getSelectedAccount,
  setSelectedAccount
} from './auth'
import { getActiveAuthUser } from './auth-user'
import {
  decideStatus,
  shouldRetryOnDefaultIndex,
  idTail,
  isChannelId,
  parseAccountMenu,
  parseAccountsListEmail,
  type AccountInfo,
  type AccountStatus
} from './account-parse'
import { CodedError, codeFromUnknown, isCoded, toCoded } from './errors'
import { getAudioPatchStatus, onAudioPatchStatus } from './ytdlp'
import { innertubeFetch, setActiveAuthUser } from './token-harvest'
import { resetInnertube } from './metadata'
import { clearResolverCache } from './resolver'

export type { AccountInfo, AccountStatus } from './account-parse'

export interface AccountState {
  status: AccountStatus
  accounts: AccountInfo[]
  selectedChannelId: string | null
  selectedName: string | null
  activeIndex: number
  audioFollowsAccount: boolean | null
  error: string | null
}

export type AccountReason = 'startup' | 'connect' | 'session-refresh' | 'refresh' | 'disconnect'

const MAX_ACCOUNTS = 10

let state: AccountState = {
  status: 'loading',
  accounts: [],
  selectedChannelId: null,
  selectedName: null,
  activeIndex: 0,
  audioFollowsAccount: null,
  error: null
}
const listeners = new Set<(s: AccountState) => void>()
// Bumped on disconnect: a discovery that started before it is dropped.
let generation = 0
let discoveryInflight: Promise<AccountInfo[]> | null = null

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
  state = { ...state, ...patch, activeIndex: getActiveAuthUser(), audioFollowsAccount: getAudioPatchStatus() }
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

export function onAccountState(cb: (s: AccountState) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

// Points every later request at account index n. Returns true when it
// changed; caches bound to the old account are dropped.
function applyIndex(n: number): boolean {
  const changed = setActiveAuthUser(n)
  if (changed) {
    resetInnertube()
    clearResolverCache()
    console.log(`[accounts] active account index -> ${getActiveAuthUser()}`)
  }
  return changed
}

// Launch: start on the index the selected account had last time, so the
// first page load is usually already right. Discovery verifies it.
export async function primeAccountIndex(): Promise<void> {
  try {
    const sel = await getSelectedAccount()
    if (sel?.lastIndex !== undefined) setActiveAuthUser(sel.lastIndex)
    setState({ selectedChannelId: sel?.channelId ?? null, selectedName: sel?.name || null })
  } catch (err) {
    console.warn('[accounts] could not read the saved account:', err)
  }
}

async function fetchEmail(index: number): Promise<string | null> {
  try {
    return parseAccountsListEmail(await innertubeFetch('/account/accounts_list', {}, { authUser: index }))
  } catch (err) {
    console.warn(`[accounts] accounts_list for index ${index} failed (ignored): ${codeFromUnknown(err)}`)
    return null
  }
}

async function fetchMenu(index: number): Promise<unknown> {
  try {
    return await innertubeFetch('/account/account_menu', {}, { authUser: index })
  } catch (err) {
    // Past index 0 a transient failure (network, timeout) gets one more try
    // before it throws away the whole list; an auth rejection there means
    // "no such account" and is handled by the caller.
    if (index === 0 || (isCoded(err) && err.code === 'auth')) throw err
    console.warn(`[accounts] account_menu for index ${index} failed, retrying: ${codeFromUnknown(err)}`)
    return innertubeFetch('/account/account_menu', {}, { authUser: index })
  }
}

async function discover(): Promise<AccountInfo[]> {
  const found: AccountInfo[] = []
  const seen = new Set<string>()
  for (let i = 0; i < MAX_ACCOUNTS; i++) {
    let json: unknown
    try {
      json = await fetchMenu(i)
    } catch (err) {
      // Past index 0 an auth rejection means "no such account" as well.
      if (i > 0 && isCoded(err) && err.code === 'auth') break
      throw err
    }
    const parsed = parseAccountMenu(json, i)
    if (!parsed) break
    if (!parsed.channelId) {
      console.log(`[accounts] index ${i}: signed in, no channel (not selectable)`)
      continue
    }
    if (seen.has(parsed.channelId)) continue
    seen.add(parsed.channelId)
    const email = await fetchEmail(i)
    // Names may be logged once per discovery; emails never.
    console.log(
      `[accounts] index ${i}: ${parsed.name} ${idTail(parsed.channelId)} premium=${parsed.premium}`
    )
    found.push({ ...parsed, email })
  }
  return found
}

function discoverShared(): Promise<AccountInfo[]> {
  if (discoveryInflight) return discoveryInflight
  const p = discover().finally(() => {
    if (discoveryInflight === p) discoveryInflight = null
  })
  discoveryInflight = p
  return p
}

// Re-discovers the accounts and points requests at the selected one.
// Returns true when the active index changed (the caller tells the renderer
// to reload). `isCurrent` is asked before applying the result: a discovery
// overtaken by Connect/Disconnect must not touch the new session.
export async function resolveActiveAccount(
  reason: AccountReason,
  isCurrent: () => boolean = () => true
): Promise<boolean> {
  if (reason === 'disconnect' || reason === 'connect') {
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
      const changed = applyIndex(0)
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

  const gen = generation
  const superseded = (): boolean => gen !== generation || !isCurrent()
  if (!(await getBrowser())) {
    setState({ status: 'not-connected', accounts: [], error: null })
    return false
  }
  if (state.accounts.length === 0 || reason === 'refresh' || state.status === 'not-connected') {
    setState({ status: 'loading', error: null })
  }

  // The result reports a change against this, so a retry on index 0 that
  // ends there (or fails there) is announced too.
  const startIndex = getActiveAuthUser()
  let accounts: AccountInfo[] = []
  let failure: unknown = null
  try {
    accounts = await discoverShared()
  } catch (err) {
    failure = err
  }
  if (superseded()) {
    console.log(`[accounts] ${reason}: superseded by connect/disconnect; result dropped`)
    return false
  }
  if (failure !== null && shouldRetryOnDefaultIndex(isCoded(failure) ? failure.code : null, getActiveAuthUser())) {
    // The proxy page is loaded for the active index. If that account is gone
    // from the browser, the page may come back without a usable ytcfg and
    // every probe fails, whatever index it names. Retry once from the
    // default account's page.
    console.warn(`[accounts] ${reason}: discovery failed on index ${getActiveAuthUser()}, retrying from index 0`)
    applyIndex(0)
    failure = null
    try {
      accounts = await discoverShared()
    } catch (err) {
      failure = err
    }
    if (superseded()) {
      console.log(`[accounts] ${reason}: superseded by connect/disconnect; result dropped`)
      return false
    }
  }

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
      failed: failure !== null
    })

    if (d.status === 'error') {
      const err =
        failure !== null
          ? toCoded(failure, codeFromUnknown(failure))
          : new CodedError('auth', 'no signed-in YouTube account in the browser')
      console.warn(
        `[accounts] ${reason}: discovery failed, keeping index ${getActiveAuthUser()}: ${err.message}`
      )
      // The previous list stays visible after a transient failure.
      setState({
        status: 'error',
        selectedChannelId: sel?.channelId ?? null,
        selectedName: sel?.name || null,
        error: err.message
      })
      return getActiveAuthUser() !== startIndex
    }

    let selected = sel
    if (d.autoSelect) {
      const a = d.autoSelect
      selected = { channelId: a.channelId, name: a.name, handle: a.handle, lastIndex: a.index }
      try {
        await setSelectedAccount(selected)
      } catch (err) {
        console.warn('[accounts] could not save the account:', err)
      }
    } else if (d.status === 'ok' && sel && d.activeIndex !== null && sel.lastIndex !== d.activeIndex) {
      // Keep the launch hint (and the display name) current.
      const hit = accounts.find((a) => a.channelId === sel.channelId)
      selected = {
        channelId: sel.channelId,
        name: hit?.name || sel.name,
        handle: hit?.handle ?? sel.handle,
        lastIndex: d.activeIndex
      }
      try {
        await setSelectedAccount(selected)
      } catch (err) {
        console.warn('[accounts] could not save the account:', err)
      }
    }
    if (superseded()) return false

    if (d.activeIndex !== null) applyIndex(d.activeIndex)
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
    return getActiveAuthUser() !== startIndex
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
  if (!isChannelId(channelId)) {
    return { ok: false, changed: false, error: new CodedError('invalid', 'invalid channel id').message }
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
  let target = state.accounts.find((a) => a.channelId === channelId)
  let changedByRefresh = false
  if (!target) {
    // The list may be stale (the user just signed in elsewhere): look again.
    changedByRefresh = await resolveActiveAccount('refresh')
    target = state.accounts.find((a) => a.channelId === channelId)
  }
  if (gen !== generation) return disconnected()
  if (!target) {
    return {
      ok: false,
      changed: changedByRefresh,
      error: new CodedError('invalid', 'account not found in the browser').message
    }
  }
  const t = target
  return exclusive(async () => {
    // Checked inside the queue: a disconnect that came first has cleared
    // the selection, and writing it back would hand the next Connect (maybe
    // with another browser) a foreign choice.
    if (gen !== generation) return disconnected()
    const before = getActiveAuthUser()
    try {
      await setSelectedAccount({
        channelId: t.channelId,
        name: t.name,
        handle: t.handle,
        lastIndex: t.index
      })
    } catch (err) {
      return { ok: false, changed: changedByRefresh, error: toCoded(err, 'unknown').message }
    }
    if (gen !== generation) {
      // Disconnect bumps the generation before it queues its own clear,
      // which runs after this; nothing to undo here.
      return disconnected()
    }
    applyIndex(t.index)
    console.log(`[accounts] selected ${idTail(t.channelId)} at index ${t.index}`)
    setState({
      status: 'ok',
      selectedChannelId: t.channelId,
      selectedName: t.name,
      error: null
    })
    return { ok: true, changed: getActiveAuthUser() !== before || changedByRefresh }
  })
}
