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

async function discover(): Promise<AccountInfo[]> {
  const found: AccountInfo[] = []
  const seen = new Set<string>()
  for (let i = 0; i < MAX_ACCOUNTS; i++) {
    let json: unknown
    try {
      json = await innertubeFetch('/account/account_menu', {}, { authUser: i })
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
  }

  const gen = generation
  if (!(await getBrowser())) {
    setState({ status: 'not-connected', accounts: [], error: null })
    return false
  }
  if (state.accounts.length === 0 || reason === 'refresh' || state.status === 'not-connected') {
    setState({ status: 'loading', error: null })
  }

  let accounts: AccountInfo[] = []
  let failure: unknown = null
  try {
    accounts = await discoverShared()
  } catch (err) {
    failure = err
  }
  if (gen !== generation || !isCurrent()) {
    console.log(`[accounts] ${reason}: superseded by connect/disconnect; result dropped`)
    return false
  }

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
    console.warn(`[accounts] ${reason}: discovery failed, keeping index ${getActiveAuthUser()}: ${err.message}`)
    // The previous list stays visible after a transient failure.
    setState({
      status: 'error',
      selectedChannelId: sel?.channelId ?? null,
      selectedName: sel?.name || null,
      error: err.message
    })
    return false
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
  if (gen !== generation || !isCurrent()) return false

  const changed = d.activeIndex !== null ? applyIndex(d.activeIndex) : false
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
  return changed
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
  if (!target) {
    return {
      ok: false,
      changed: changedByRefresh,
      error: new CodedError('invalid', 'account not found in the browser').message
    }
  }
  const gen = generation
  try {
    await setSelectedAccount({
      channelId: target.channelId,
      name: target.name,
      handle: target.handle,
      lastIndex: target.index
    })
  } catch (err) {
    return { ok: false, changed: changedByRefresh, error: toCoded(err, 'unknown').message }
  }
  if (gen !== generation) {
    return { ok: false, changed: changedByRefresh, error: new CodedError('not-connected', 'disconnected').message }
  }
  const changed = applyIndex(target.index)
  console.log(`[accounts] selected ${idTail(target.channelId)} at index ${target.index}`)
  setState({
    status: 'ok',
    selectedChannelId: target.channelId,
    selectedName: target.name,
    error: null
  })
  return { ok: true, changed: changed || changedByRefresh }
}
