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
  // index -> channel id signed in there; indices past the end are signed out
  browserAccounts: [],
  // the proxy page is broken (no ytcfg) while the active index is one of these
  brokenPages: new Set(),
  menuFailures: new Map(),
  fetch: null,
  onWrite: null,
  onRead: null,
  readDelay: 0
}
globalThis.__acct = h
register('./fixtures/accounts-loader.mjs', import.meta.url)

const acc = await import('../src/main/accounts.ts')
const { CodedError } = await import('../src/main/errors.ts')
const { getActiveAuthUser } = await import('../src/main/auth-user.ts')

const CH = ['UC' + 'a'.repeat(22), 'UC' + 'b'.repeat(22), 'UC' + 'c'.repeat(22)]
const runs = (t) => ({ runs: [{ text: t }] })

function menu(channelId) {
  if (!channelId) {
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
                  accountName: runs('Name ' + channelId.slice(-1)),
                  channelHandle: runs('@h' + channelId.slice(-1)),
                  accountPhoto: { thumbnails: [{ url: 'https://yt3.example.invalid/p=s108' }] }
                }
              },
              sections: [{ multiPageMenuSectionRenderer: { items: [item] } }]
            }
          }
        }
      }
    ]
  }
}

h.fetch = (endpoint, authUser, activeIndex) => {
  if (h.brokenPages.has(activeIndex)) throw new CodedError('auth', 'proxy-not-logged-in')
  if (endpoint === '/account/accounts_list') return {}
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

console.log('accounts-flow: all tests passed')
