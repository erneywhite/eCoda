// Flow tests for src/main/accounts.ts (discovery retry, select vs resolve vs
// disconnect ordering). The Electron-bound modules are replaced by stubs
// (scripts/fixtures/accounts-stubs) through a resolve hook. Synthetic data
// only. Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-accounts-flow.mjs
import assert from 'node:assert/strict'
import { register } from 'node:module'

const h = {
  browser: 'firefox',
  selected: null,
  writes: [],
  writeDelay: 0,
  fetchDelay: 1,
  resets: 0,
  // index -> channel id signed in there, or { email } for a signed-in
  // account without a channel (email null = none either); indices past the
  // end are signed out
  browserAccounts: [],
  // index -> number of auth (401/403) rejections left for account_menu
  menuAuthFailures: new Map(),
  // the proxy page is broken (no ytcfg) while the active index is one of these
  brokenPages: new Set(),
  menuFailures: new Map(),
  // index -> number of accounts_list failures left
  listFailures: new Map(),
  fetch: null,
  onWrite: null,
  onRead: null,
  readDelay: 0
}
globalThis.__acct = h
register('./fixtures/accounts-loader.mjs', import.meta.url)

const acc = await import('../src/main/accounts.ts')
const { CodedError } = await import('../src/main/errors.ts')
const { getActiveAuthUser, getActiveIdentity } = await import('../src/main/auth-user.ts')

const CH = ['UC' + 'a'.repeat(22), 'UC' + 'b'.repeat(22), 'UC' + 'c'.repeat(22)]
const runs = (t) => ({ runs: [{ text: t }] })

function menu(entry) {
  if (!entry) {
    return {
      actions: [
        {
          openPopupAction: {
            popup: { multiPageMenuRenderer: { sections: [{ multiPageMenuSectionRenderer: { items: [] } }] } }
          }
        }
      ]
    }
  }
  // Signed in, but the menu has no account header and no channel link
  // (seen live); only responseContext says signed in.
  if (typeof entry === 'object' && entry.headerless) {
    return {
      responseContext: {
        serviceTrackingParams: [{ service: 'GFEEDBACK', params: [{ key: 'logged_in', value: '1' }] }]
      },
      actions: [
        {
          openPopupAction: {
            popup: { multiPageMenuRenderer: { sections: [{ multiPageMenuSectionRenderer: { items: [] } }] } }
          }
        }
      ]
    }
  }
  // A brand-owning entry: the menu shows whichever identity the browser has
  // active there (menuChannel), by default the Google account's own channel.
  const channelId = typeof entry === 'string' ? entry : (entry.menuChannel ?? entry.channel ?? null)
  const tag = channelId ? channelId.slice(-1) : 'x'
  const item = {
    compactLinkRenderer: {
      title: runs('Your channel'),
      icon: { iconType: 'ACCOUNT_BOX' },
      navigationEndpoint: {
        browseEndpoint: {
          browseId: channelId,
          browseEndpointContextSupportedConfigs: {
            browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_USER_CHANNEL' }
          }
        }
      }
    }
  }
  return {
    actions: [
      {
        openPopupAction: {
          popup: {
            multiPageMenuRenderer: {
              header: {
                activeAccountHeaderRenderer: {
                  accountName: runs('Name ' + tag),
                  channelHandle: runs(channelId ? '@h' + tag : ''),
                  accountPhoto: { thumbnails: [{ url: 'https://yt3.example.invalid/p=s108' }] }
                }
              },
              sections: [{ multiPageMenuSectionRenderer: { items: channelId ? [item] : [] } }]
            }
          }
        }
      }
    ]
  }
}

function emailList(email) {
  return {
    actions: [
      {
        getMultiPageMenuAction: {
          menu: {
            multiPageMenuRenderer: {
              sections: [
                {
                  accountSectionListRenderer: {
                    header: { googleAccountHeaderRenderer: { name: runs('G'), email: runs(email) } }
                  }
                }
              ]
            }
          }
        }
      }
    ]
  }
}

// accounts_list of a Google account with brand channels: its own item
// first, then one item per brand (pageIdToken + offlineCacheKeyToken).
function identityList(entry) {
  const item = (name, cacheKey, pageId) => {
    const tokens = []
    if (pageId) tokens.push({ pageIdToken: { pageId } })
    if (cacheKey) tokens.push({ offlineCacheKeyToken: { clientCacheKey: cacheKey } })
    return {
      accountItem: {
        accountName: runs(name),
        channelHandle: runs('@' + name.replace(/\W/g, '')),
        isDisabled: false,
        serviceEndpoint: { selectActiveIdentityEndpoint: { supportedTokens: tokens } }
      }
    }
  }
  const own = entry.channel ? item('Own ' + entry.channel.slice(-1), entry.channel.slice(2), null) : item('Own', null, null)
  const brands = (entry.brands ?? []).map((b) => item(b.name, b.channelId ? b.channelId.slice(2) : null, b.pageId))
  const j = emailList(entry.email ?? '')
  const section = j.actions[0].getMultiPageMenuAction.menu.multiPageMenuRenderer.sections[0].accountSectionListRenderer
  section.contents = [{ accountItemSectionRenderer: { contents: [own, ...brands] } }]
  return j
}

h.fetch = (endpoint, authUser, activeIndex) => {
  if (h.brokenPages.has(activeIndex)) throw new CodedError('auth', 'proxy-not-logged-in')
  if (endpoint === '/account/accounts_list') {
    const listLeft = h.listFailures.get(authUser) ?? 0
    if (listLeft > 0) {
      h.listFailures.set(authUser, listLeft - 1)
      throw new CodedError('network', 'fetch failed')
    }
    const e = h.browserAccounts[authUser]
    if (e && typeof e === 'object' && (e.channel || e.brands)) return identityList(e)
    return e && typeof e === 'object' && e.email ? emailList(e.email) : {}
  }
  const authLeft = h.menuAuthFailures.get(authUser) ?? 0
  if (authLeft > 0) {
    h.menuAuthFailures.set(authUser, authLeft - 1)
    throw new CodedError('auth', 'http-403')
  }
  const left = h.menuFailures.get(authUser) ?? 0
  if (left > 0) {
    h.menuFailures.set(authUser, left - 1)
    throw new CodedError('network', 'fetch failed')
  }
  return menu(h.browserAccounts[authUser] ?? null)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function reset({ accounts, selected = null, active = 0, broken = [] }) {
  h.browserAccounts = accounts
  h.selected = selected
  h.writes = []
  h.writeDelay = 0
  h.brokenPages = new Set(broken)
  h.menuFailures = new Map()
  h.menuAuthFailures = new Map()
  h.listFailures = new Map()
}

// Single account, nothing selected: auto-select and save.
{
  reset({ accounts: [CH[0]] })
  const changed = await acc.resolveActiveAccount('connect')
  assert.equal(changed, false)
  const s = acc.getAccountState()
  assert.equal(s.status, 'ok')
  assert.equal(s.selectedChannelId, CH[0])
  assert.equal(h.selected.channelId, CH[0])
  assert.equal(h.selected.lastIndex, 0)
}

// Saved account at index 2 is gone and the page for index 2 is broken:
// discovery retries from index 0 and lands on 'missing' on index 0.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[2], name: 'Gone', handle: null, lastIndex: 2 }, broken: [2] })
  await acc.primeAccountIndex()
  assert.equal(getActiveAuthUser(), 2)
  const changed = await acc.resolveActiveAccount('startup')
  assert.equal(changed, true)
  const s = acc.getAccountState()
  assert.equal(s.status, 'missing')
  assert.equal(s.activeIndex, 0)
  assert.equal(s.accounts.length, 2)
  assert.equal(s.selectedName, 'Gone')
}

// Saved account moved from index 2 to 1, page for 2 broken: the retry finds
// it at 1, the launch hint is updated.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[1], name: 'B', handle: null, lastIndex: 2 }, broken: [2] })
  await acc.primeAccountIndex()
  const changed = await acc.resolveActiveAccount('startup')
  assert.equal(changed, true)
  assert.equal(getActiveAuthUser(), 1)
  assert.equal(acc.getAccountState().status, 'ok')
  assert.equal(h.selected.lastIndex, 1)
}

// A network failure on index 0 is not retried from index 0 again: error,
// index kept, previous list kept.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[1], name: 'B', handle: null, lastIndex: 1 } })
  await acc.resolveActiveAccount('refresh')
  assert.equal(getActiveAuthUser(), 1)
  h.brokenPages = new Set()
  h.menuFailures.set(0, 1)
  const changed = await acc.resolveActiveAccount('refresh')
  assert.equal(changed, false)
  const s = acc.getAccountState()
  assert.equal(s.status, 'error')
  assert.equal(s.activeIndex, 1)
  assert.equal(s.accounts.length, 2)
}

// One transient failure on index > 0 is retried, the list survives.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[1], name: 'B', handle: null, lastIndex: 1 } })
  h.menuFailures.set(1, 1)
  await acc.resolveActiveAccount('refresh')
  const s = acc.getAccountState()
  assert.equal(s.status, 'ok')
  assert.equal(s.accounts.length, 2)
}

// The user picks B while a discovery that read A is saving A's moved index:
// B wins in the config, the index and the state.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[0], name: 'A', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('refresh')
  assert.equal(getActiveAuthUser(), 0)
  // A's saved hint is stale, so the next resolve writes it (slowly).
  h.selected = { ...h.selected, lastIndex: 5 }
  h.writeDelay = 30
  let picking = null
  h.onWrite = (w) => {
    // Fires when the discovery starts saving A's new hint.
    if (w.channelId === CH[0] && !picking) picking = acc.selectAccount(CH[1])
  }
  await acc.resolveActiveAccount('session-refresh')
  h.onWrite = null
  assert.ok(picking, 'the discovery did save A')
  const picked = await picking
  assert.equal(picked.ok, true)
  assert.equal(h.selected.channelId, CH[1])
  assert.equal(getActiveAuthUser(), 1)
  const s = acc.getAccountState()
  assert.equal(s.selectedChannelId, CH[1])
  assert.equal(s.activeIndex, 1)
}

// The pick lands between the discovery reading the saved choice (A, with a
// stale hint) and saving it: B must still win.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[0], name: 'A', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('refresh')
  h.selected = { ...h.selected, lastIndex: 5 }
  let picking = null
  h.onRead = () => {
    if (picking) return
    h.onRead = null
    picking = acc.selectAccount(CH[1])
  }
  h.readDelay = 20
  await acc.resolveActiveAccount('session-refresh')
  h.readDelay = 0
  assert.ok(picking)
  const picked = await picking
  assert.equal(picked.ok, true)
  assert.equal(h.selected.channelId, CH[1])
  assert.equal(getActiveAuthUser(), 1)
  assert.equal(acc.getAccountState().selectedChannelId, CH[1])
}

// The pick lands while a discovery is still probing: the discovery reads
// the new choice and keeps it.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[0], name: 'A', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('refresh')
  h.fetchDelay = 10
  const resolving = acc.resolveActiveAccount('session-refresh')
  await sleep(5)
  const picked = await acc.selectAccount(CH[1])
  assert.equal(picked.ok, true)
  await resolving
  h.fetchDelay = 1
  assert.equal(h.selected.channelId, CH[1])
  assert.equal(getActiveAuthUser(), 1)
  assert.equal(acc.getAccountState().selectedChannelId, CH[1])
}

// Disconnect while a select's write is queued: the selection ends cleared.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[0], name: 'A', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('refresh')
  h.writeDelay = 20
  const picking = acc.selectAccount(CH[1])
  await sleep(5)
  const disconnecting = acc.resolveActiveAccount('disconnect')
  const [picked] = await Promise.all([picking, disconnecting])
  assert.equal(picked.ok, false)
  assert.equal(h.selected, null)
  assert.equal(getActiveAuthUser(), 0)
  assert.equal(acc.getAccountState().status, 'not-connected')
}

// Disconnect first, then a select that started before it: no write at all.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[0], name: 'A', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('connect')
  h.writeDelay = 0
  h.writes = []
  const picking = acc.selectAccount(CH[1])
  await acc.resolveActiveAccount('disconnect')
  const picked = await picking
  assert.equal(picked.ok, false)
  assert.equal(h.selected, null)
  assert.ok(!h.writes.includes(CH[1]), 'select must not write after a disconnect')
}


// ---- Risky discovery decisions ----
const { emailKey } = await import('../src/main/account-parse.ts')
const logged = []
const realLog = console.log
const realWarn = console.warn
function captureLogs() {
  logged.length = 0
  console.log = (...a) => logged.push(a.join(' '))
  console.warn = (...a) => logged.push(a.join(' '))
}
function restoreLogs() {
  console.log = realLog
  console.warn = realWarn
}

// Index 0 signed in with no channel (and no email), index 1 with a channel,
// nothing selected: the chooser, not an auto-select of index 1.
{
  reset({ accounts: [{ email: null }, CH[1]] })
  await acc.resolveActiveAccount('connect')
  const s = acc.getAccountState()
  assert.equal(s.status, 'needs-choice')
  assert.equal(s.activeIndex, 0)
  assert.equal(h.selected, null, 'nothing saved')
  assert.equal(s.accounts.length, 2, 'the channel-less account is listed')
  assert.equal(s.accounts[0].selectable, false)
  assert.equal(s.accounts[0].channelId, '')
  assert.equal(s.accounts[1].selectable, undefined)
  // It cannot be picked.
  const r = await acc.selectAccount('')
  assert.equal(r.ok, false)
}

// The same, but the channel-less account has an email: keyed by its hash,
// selectable, and the email never reaches the log.
{
  const email = 'owner@example.invalid'
  reset({ accounts: [{ email }, CH[1]] })
  captureLogs()
  try {
    await acc.resolveActiveAccount('connect')
    const s = acc.getAccountState()
    assert.equal(s.status, 'needs-choice')
    const key = emailKey(email)
    assert.equal(s.accounts[0].channelId, key)
    assert.equal(s.accounts[0].email, email)
    const r = await acc.selectAccount(key)
    assert.equal(r.ok, true)
    assert.equal(h.selected.channelId, key)
    assert.equal(getActiveAuthUser(), 0)
    // Reconnect finds it again by the same key.
    await acc.resolveActiveAccount('session-refresh')
    assert.equal(acc.getAccountState().status, 'ok')
    assert.equal(acc.getAccountState().selectedChannelId, key)
  } finally {
    restoreLogs()
  }
  const all = logged.join('\n')
  assert.ok(!all.includes(email), 'email logged')
  assert.ok(!all.includes(emailKey(email)), 'email hash logged')
  assert.ok(!all.includes(emailKey(email).slice(-4)), 'email hash tail logged')
}

// The only signed-in account has no channel and no email: plain 'ok' on
// index 0, no error, nothing saved.
{
  reset({ accounts: [{ email: null }] })
  await acc.resolveActiveAccount('connect')
  const s = acc.getAccountState()
  assert.equal(s.status, 'ok')
  assert.equal(s.error, null)
  assert.equal(s.activeIndex, 0)
  assert.equal(h.selected, null)
}

// A browser with no signed-in account at all: 'empty', not an error.
{
  reset({ accounts: [], selected: { channelId: CH[0], name: 'A', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('refresh')
  const s = acc.getAccountState()
  assert.equal(s.status, 'empty')
  assert.equal(s.error, null)
  assert.equal(s.accounts.length, 0)
  assert.equal(s.activeIndex, 0)
}

// The selected account sits at index 1 and account_menu for index 1 is
// rejected once (auth): retried, nothing changes.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[1], name: 'B', handle: null, lastIndex: 1 } })
  await acc.resolveActiveAccount('refresh')
  assert.equal(getActiveAuthUser(), 1)
  h.menuAuthFailures.set(1, 1)
  const changed = await acc.resolveActiveAccount('session-refresh')
  assert.equal(changed, false)
  assert.equal(acc.getAccountState().status, 'ok')
  assert.equal(getActiveAuthUser(), 1)
}

// Rejected twice: the walk is incomplete. The selected account was not seen
// before the rejected index, so this is an error that keeps index 1, never
// 'missing' on index 0.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[1], name: 'B', handle: null, lastIndex: 1 } })
  await acc.resolveActiveAccount('refresh')
  h.menuAuthFailures.set(1, 2)
  const changed = await acc.resolveActiveAccount('session-refresh')
  assert.equal(changed, false)
  const s = acc.getAccountState()
  assert.equal(s.status, 'error')
  assert.match(s.error, /ECODA_ERR:account-partial:/)
  assert.equal(s.activeIndex, 1)
  assert.equal(h.selected.channelId, CH[1], 'choice kept')
}

// Rejected twice past the selected account: the selection is still found.
{
  reset({ accounts: [CH[0], CH[1], CH[2]], selected: { channelId: CH[0], name: 'A', handle: null, lastIndex: 0 } })
  h.menuAuthFailures.set(1, 2)
  await acc.resolveActiveAccount('refresh')
  const s = acc.getAccountState()
  assert.equal(s.status, 'ok')
  assert.equal(s.activeIndex, 0)
}

// Selecting from a list where the target moved: the index comes from the
// list current inside the commit queue, not from the one seen at the click.
{
  reset({ accounts: [CH[0], CH[1], CH[2]], selected: { channelId: CH[0], name: 'A', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('refresh')
  // The browser order changes: B moves from index 1 to 2.
  h.browserAccounts = [CH[0], CH[2], CH[1]]
  h.writeDelay = 20
  // A discovery commits slowly (writes A's hint); the pick queues behind it.
  h.selected = { ...h.selected, lastIndex: 7 }
  const resolving = acc.resolveActiveAccount('session-refresh')
  let picking = null
  h.onWrite = (w) => {
    if (w.channelId === CH[0] && !picking) picking = acc.selectAccount(CH[1])
  }
  await resolving
  h.onWrite = null
  assert.ok(picking)
  const picked = await picking
  assert.equal(picked.ok, true)
  assert.equal(h.selected.channelId, CH[1])
  assert.equal(h.selected.lastIndex, 2)
  assert.equal(getActiveAuthUser(), 2)
}

// A pick that is gone from the browser is refused with a coded reason.
{
  reset({ accounts: [CH[0]], selected: { channelId: CH[0], name: 'A', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('refresh')
  const r = await acc.selectAccount(CH[2])
  assert.equal(r.ok, false)
  assert.match(r.error, /ECODA_ERR:account-gone:/)
}

// The retry from index 0 does not override a pick committed while the
// first discovery ran: it runs on the picked index instead.
{
  reset({ accounts: [CH[0], CH[1], CH[2]], selected: { channelId: CH[2], name: 'C', handle: null, lastIndex: 2 } })
  await acc.resolveActiveAccount('refresh')
  assert.equal(getActiveAuthUser(), 2)
  // The page for index 2 is broken; the user picks B (index 1) meanwhile.
  h.brokenPages = new Set([2])
  h.fetchDelay = 10
  const resolving = acc.resolveActiveAccount('session-refresh')
  await sleep(3)
  const picked = await acc.selectAccount(CH[1])
  assert.equal(picked.ok, true)
  await resolving
  h.fetchDelay = 1
  assert.equal(h.selected.channelId, CH[1])
  assert.equal(getActiveAuthUser(), 1)
  assert.equal(acc.getAccountState().status, 'ok')
}

// The retry from index 0 fails too: back to the index the choice points at,
// status error, not a silent stay on index 0.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[1], name: 'B', handle: null, lastIndex: 1 } })
  await acc.resolveActiveAccount('refresh')
  h.brokenPages = new Set([0, 1])
  const changed = await acc.resolveActiveAccount('session-refresh')
  assert.equal(changed, false)
  assert.equal(getActiveAuthUser(), 1)
  assert.equal(acc.getAccountState().status, 'error')
}

// Browser profile switch: the old profile's choice is cleared, requests go
// back to index 0, a discovery still running on the old cookies is dropped,
// and the new profile's discovery starts over (single account auto-picked).
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[1], name: 'B', handle: null, lastIndex: 1 } })
  await acc.resolveActiveAccount('refresh')
  assert.equal(getActiveAuthUser(), 1)
  h.fetchDelay = 10
  const stale = acc.resolveActiveAccount('session-refresh')
  await sleep(3)
  await acc.clearAccountsForProfileSwitch()
  assert.equal(h.selected, null)
  assert.equal(getActiveAuthUser(), 0)
  let s = acc.getAccountState()
  assert.equal(s.status, 'loading')
  assert.equal(s.selectedChannelId, null)
  assert.deepEqual(s.accounts, [])
  // The new profile has one account, signed in at index 0.
  h.browserAccounts = [CH[2]]
  assert.equal(await stale, false)
  assert.equal(h.selected, null)
  h.fetchDelay = 1
  await acc.resolveActiveAccount('profile')
  s = acc.getAccountState()
  assert.equal(s.status, 'ok')
  assert.equal(s.selectedChannelId, CH[2])
  assert.equal(h.selected.channelId, CH[2])
  assert.equal(getActiveAuthUser(), 0)
}

// The saved profile's folder came back (or the fallback while it is
// missing): keepSelection leaves the saved account, which is then
// re-matched by channel id at its index without asking.
{
  reset({ accounts: [CH[0], CH[1]], selected: { channelId: CH[1], name: 'B', handle: null, lastIndex: 1 } })
  await acc.resolveActiveAccount('refresh')
  assert.equal(getActiveAuthUser(), 1)
  await acc.clearAccountsForProfileSwitch({ keepSelection: true })
  assert.equal(h.selected.channelId, CH[1])
  assert.equal(getActiveAuthUser(), 0)
  let s = acc.getAccountState()
  assert.equal(s.status, 'loading')
  assert.equal(s.selectedChannelId, CH[1])
  await acc.resolveActiveAccount('profile')
  s = acc.getAccountState()
  assert.equal(s.status, 'ok')
  assert.equal(s.selectedChannelId, CH[1])
  assert.equal(getActiveAuthUser(), 1)
}


// Browser profile not chosen yet (the gate says no): the only account of
// the fallback profile is used for this session, but not saved. Once the
// gate opens, the next discovery saves it as before.
{
  reset({ accounts: [CH[2]] })
  await acc.resolveActiveAccount('refresh')
  h.selected = null
  h.writes = []
  acc.setAutoSelectGate(() => false)
  try {
    await acc.resolveActiveAccount('connect')
    const s = acc.getAccountState()
    assert.equal(s.status, 'ok')
    assert.equal(s.selectedChannelId, CH[2])
    assert.equal(h.selected, null)
    assert.deepEqual(h.writes, [])
  } finally {
    acc.setAutoSelectGate(() => true)
  }
  await acc.resolveActiveAccount('refresh')
  assert.equal(h.selected.channelId, CH[2])
}

// A session refresh finds another person at the same index (the cookies
// came from another profile): reported as a change so the views reload.
// The same person at the same index is not.
{
  reset({ accounts: [CH[0]] })
  await acc.resolveActiveAccount('refresh')
  assert.equal(getActiveAuthUser(), 0)
  assert.equal(await acc.resolveActiveAccount('session-refresh'), false)
  h.browserAccounts = [CH[1]]
  const changed = await acc.resolveActiveAccount('session-refresh')
  assert.equal(changed, true)
  assert.equal(getActiveAuthUser(), 0)
  assert.equal(acc.getAccountState().status, 'missing')
  // Signed out at index 0 entirely: also a change.
  h.browserAccounts = []
  assert.equal(await acc.resolveActiveAccount('session-refresh'), true)
  assert.equal(acc.getAccountState().status, 'empty')
}

// ---- Brand channels ----
const PAGE = '1'.repeat(21)
const PAGE2 = '2'.repeat(21)
const BR = ['UC' + 'p'.repeat(22), 'UC' + 'r'.repeat(22)]
const withBrand = (channel, brands = [{ channelId: BR[0], pageId: PAGE, name: 'Brand' }], extra = {}) => ({
  channel,
  email: 'g@example.invalid',
  brands,
  ...extra
})

// One Google account with a brand, nothing chosen: its own identity is
// auto-selected; the brand is listed after it with the parent's data.
{
  reset({ accounts: [withBrand(CH[0])] })
  await acc.resolveActiveAccount('connect')
  const s = acc.getAccountState()
  assert.equal(s.status, 'ok')
  assert.equal(s.selectedChannelId, CH[0])
  assert.equal(h.selected.channelId, CH[0])
  assert.equal(h.selected.pageId ?? null, null)
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: null })
  assert.equal(s.activePageId, null)
  assert.equal(s.accounts.length, 2)
  assert.equal(s.accounts[0].pageId, null)
  assert.equal(s.accounts[0].parentKey, null)
  assert.equal(s.accounts[1].channelId, BR[0])
  assert.equal(s.accounts[1].pageId, PAGE)
  assert.equal(s.accounts[1].parentKey, CH[0])
  assert.equal(s.accounts[1].index, 0)
  assert.equal(s.accounts[1].email, 'g@example.invalid')
  assert.equal(s.accounts[1].premium, s.accounts[0].premium)
  assert.equal(s.accounts[1].name, 'Brand')
}

// Selecting the brand on the same index is a real switch; so is going back.
{
  reset({ accounts: [withBrand(CH[0])], selected: { channelId: CH[0], name: 'A', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('refresh')
  const resets = h.resets
  let r = await acc.selectAccount(BR[0])
  assert.deepEqual(r, { ok: true, changed: true })
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: PAGE })
  assert.ok(h.resets > resets, 'youtubei.js reset on a brand switch')
  assert.equal(h.selected.channelId, BR[0])
  assert.equal(h.selected.lastIndex, 0)
  assert.equal(h.selected.pageId, PAGE)
  let s = acc.getAccountState()
  assert.equal(s.selectedChannelId, BR[0])
  assert.equal(s.activePageId, PAGE)
  assert.equal(s.activeIndex, 0)
  // History keys plays by the brand, not the Google account.
  assert.equal(acc.activeAccountIdentity().active, BR[0])
  // Picking it again changes nothing.
  r = await acc.selectAccount(BR[0])
  assert.deepEqual(r, { ok: true, changed: false })
  // A session refresh keeps the brand and reports no change.
  assert.equal(await acc.resolveActiveAccount('session-refresh'), false)
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: PAGE })
  r = await acc.selectAccount(CH[0])
  assert.deepEqual(r, { ok: true, changed: true })
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: null })
  s = acc.getAccountState()
  assert.equal(s.activePageId, null)
  assert.equal(acc.activeAccountIdentity().active, CH[0])
}

// Restart: the saved brand is re-found by key at its new index, its pageId
// taken from the fresh list; the launch hints are updated.
{
  reset({
    accounts: [CH[1], withBrand(CH[0], [{ channelId: BR[0], pageId: PAGE2, name: 'Brand' }])],
    selected: { channelId: BR[0], name: 'Brand', handle: null, lastIndex: 0, pageId: PAGE }
  })
  await acc.primeAccountIndex()
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: PAGE })
  const changed = await acc.resolveActiveAccount('startup')
  assert.equal(changed, true)
  assert.deepEqual(getActiveIdentity(), { authUser: 1, pageId: PAGE2 })
  assert.equal(acc.getAccountState().status, 'ok')
  assert.equal(h.selected.lastIndex, 1)
  assert.equal(h.selected.pageId, PAGE2)
  // Same place on the next start: nothing to update.
  h.writes = []
  await acc.primeAccountIndex()
  assert.equal(await acc.resolveActiveAccount('startup'), false)
  assert.deepEqual(h.writes, [])
}

// A brand without a usable channel id is keyed 'pg:<pageId>' and selectable.
{
  reset({ accounts: [withBrand(CH[0], [{ channelId: null, pageId: PAGE, name: 'NoId' }])] })
  await acc.resolveActiveAccount('connect')
  const key = 'pg:' + PAGE
  assert.equal(acc.getAccountState().accounts[1].channelId, key)
  const r = await acc.selectAccount(key)
  assert.equal(r.ok, true)
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: PAGE })
  assert.equal(h.selected.channelId, key)
}

// The selected brand vanished (deleted, or its Google account signed out):
// 'missing' on the default Google account, reported as a change.
{
  reset({ accounts: [withBrand(CH[0]), CH[1]], selected: { channelId: BR[0], name: 'Brand', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('refresh')
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: PAGE })
  h.browserAccounts = [withBrand(CH[0], []), CH[1]]
  const changed = await acc.resolveActiveAccount('session-refresh')
  assert.equal(changed, true)
  const s = acc.getAccountState()
  assert.equal(s.status, 'missing')
  assert.equal(s.selectedChannelId, BR[0])
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: null })
  assert.equal(h.selected.channelId, BR[0], 'the choice is kept for when it comes back')
}

// accounts_list fails for the brand's index: its brands are unknown, so the
// selected brand is not called missing; the identity stays.
{
  reset({ accounts: [withBrand(CH[0])], selected: { channelId: BR[0], name: 'Brand', handle: null, lastIndex: 0 } })
  await acc.resolveActiveAccount('refresh')
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: PAGE })
  h.listFailures.set(0, 2)
  const changed = await acc.resolveActiveAccount('session-refresh')
  assert.equal(changed, false)
  assert.equal(acc.getAccountState().status, 'error')
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: PAGE })
  assert.equal(h.selected.channelId, BR[0])
}

// The browser has the brand active at that index, so account_menu shows the
// brand: the Google account is still listed under its own channel.
{
  reset({ accounts: [withBrand(CH[0], undefined, { menuChannel: BR[0] })] })
  await acc.resolveActiveAccount('connect')
  const s = acc.getAccountState()
  assert.equal(s.accounts.length, 2)
  assert.equal(s.accounts[0].channelId, CH[0])
  assert.equal(s.accounts[0].name, 'Own a')
  assert.equal(s.accounts[0].pageId, null)
  assert.equal(s.accounts[1].channelId, BR[0])
  assert.equal(s.selectedChannelId, CH[0])
}

// Two Google accounts, one with brands: the chooser, as before.
{
  reset({
    accounts: [
      withBrand(CH[0], [
        { channelId: BR[0], pageId: PAGE, name: 'B1' },
        { channelId: BR[1], pageId: PAGE2, name: 'B2' }
      ]),
      CH[1]
    ]
  })
  await acc.resolveActiveAccount('connect')
  const s = acc.getAccountState()
  assert.equal(s.status, 'needs-choice')
  assert.deepEqual(
    s.accounts.map((a) => [a.channelId, a.index, a.pageId, a.parentKey]),
    [
      [CH[0], 0, null, null],
      [BR[0], 0, PAGE, CH[0]],
      [BR[1], 0, PAGE2, CH[0]],
      [CH[1], 1, null, null]
    ]
  )
  // Switching from one brand to another on the same index is a change.
  assert.equal((await acc.selectAccount(BR[0])).changed, true)
  assert.equal((await acc.selectAccount(BR[1])).changed, true)
  assert.deepEqual(getActiveIdentity(), { authUser: 0, pageId: PAGE2 })
}

// Brand pageIds never reach the log.
{
  reset({ accounts: [withBrand(CH[0])] })
  captureLogs()
  try {
    await acc.resolveActiveAccount('connect')
    await acc.selectAccount(BR[0])
  } finally {
    restoreLogs()
  }
  const all = logged.join('\n')
  assert.ok(!all.includes(PAGE), 'pageId logged')
  assert.match(all, /brands=1/)
}

// A signed-out index in the middle (Google keeps the slot of an account
// signed out there) does not end the walk: the accounts after it, with
// their brands, are still found. Seen live on a Mac Firefox, 2026-12-08.
{
  reset({ accounts: [CH[0], null, withBrand(CH[1])] })
  await acc.resolveActiveAccount('connect')
  const s = acc.getAccountState()
  assert.deepEqual(
    s.accounts.map((a) => [a.channelId, a.index, a.pageId, a.parentKey]),
    [
      [CH[0], 0, null, null],
      [CH[1], 2, null, null],
      [BR[0], 2, PAGE, CH[1]]
    ]
  )
}

// Signed-out indices in a row end the walk: an account past the gap is not
// asked for.
{
  reset({ accounts: [CH[0], null, null, null, CH[1]] })
  const asked = new Set()
  const realFetch = h.fetch
  h.fetch = (endpoint, authUser, activeIndex) => {
    asked.add(authUser)
    return realFetch(endpoint, authUser, activeIndex)
  }
  try {
    await acc.resolveActiveAccount('connect')
  } finally {
    h.fetch = realFetch
  }
  assert.deepEqual(acc.getAccountState().accounts.map((a) => a.channelId), [CH[0]])
  assert.ok(!asked.has(4), 'stopped after three signed-out indices')
}

// A signed-in index whose menu has no header (logged_in=1 only) is an
// account: its identity and brands come from accounts_list.
{
  reset({ accounts: [CH[0], withBrand(CH[1], undefined, { headerless: true })] })
  await acc.resolveActiveAccount('connect')
  const s = acc.getAccountState()
  assert.deepEqual(
    s.accounts.map((a) => [a.channelId, a.index, a.pageId, a.parentKey]),
    [
      [CH[0], 0, null, null],
      [CH[1], 1, null, null],
      [BR[0], 1, PAGE, CH[1]]
    ]
  )
  assert.equal(s.accounts[1].name, 'Own ' + CH[1].slice(-1))
}

console.log('accounts-flow: all tests passed')
