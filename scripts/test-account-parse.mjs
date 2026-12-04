// Tests for src/main/account-parse.ts with synthetic InnerTube fixtures (no
// real names, emails or channel ids). Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-account-parse.mjs
import assert from 'node:assert/strict'
import {
  decideStatus,
  idTail,
  isChannelId,
  isPremiumFromMenu,
  menuItems,
  parseAccountMenu,
  parseAccountsListEmail,
  pickIndex,
  shouldRetryOnDefaultIndex,
  upsizePhoto
} from '../src/main/account-parse.ts'

const CH_A = 'UC' + 'a'.repeat(22)
const CH_B = 'UC' + 'b'.repeat(22)

const runs = (t) => ({ runs: [{ text: t }] })

function link(title, nav, iconType) {
  return {
    compactLinkRenderer: {
      title: runs(title),
      ...(iconType ? { icon: { iconType } } : {}),
      navigationEndpoint: nav
    }
  }
}

function channelLink(id) {
  return link(
    'Your channel',
    {
      browseEndpoint: {
        browseId: id,
        browseEndpointContextSupportedConfigs: {
          browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_USER_CHANNEL' }
        }
      }
    },
    'ACCOUNT_BOX'
  )
}

function menu({ signedIn = true, channelId = CH_A, premium = true, upsellText = 'Get Music Premium', photo } = {}) {
  const items = [link('Settings', { applicationSettingsEndpoint: {} }, 'SETTINGS')]
  if (signedIn) {
    items.unshift(channelLink(channelId))
    if (premium) {
      items.push(link('Paid memberships', { browseEndpoint: { browseId: 'FEmemberships_and_purchases' } }, 'PAID'))
    } else {
      items.push(link(upsellText, { urlEndpoint: { url: 'https://music.youtube.com/music_premium' } }, 'UPSELL'))
    }
  }
  const popup = {
    multiPageMenuRenderer: {
      sections: [{ multiPageMenuSectionRenderer: { items } }],
      ...(signedIn
        ? {
            header: {
              activeAccountHeaderRenderer: {
                accountName: runs('Test User'),
                channelHandle: runs('@test-handle'),
                accountPhoto: {
                  thumbnails: [{ url: photo ?? 'https://yt3.example.com/abc=s108-c-k-c0x00ffffff-no-rj', width: 108 }]
                }
              }
            }
          }
        : {})
    }
  }
  return { actions: [{ openPopupAction: { popup } }] }
}

// Signed-in Premium account.
{
  const a = parseAccountMenu(menu(), 0)
  assert.deepEqual(a, {
    index: 0,
    channelId: CH_A,
    name: 'Test User',
    handle: '@test-handle',
    photo: 'https://yt3.example.com/abc=s176-c-k-c0x00ffffff-no-rj',
    premium: true
  })
}

// Non-Premium: upsell item, localised text still contains "Premium".
{
  const a = parseAccountMenu(menu({ premium: false, channelId: CH_B, upsellText: 'Оформить подписку Music Premium' }), 1)
  assert.equal(a.index, 1)
  assert.equal(a.channelId, CH_B)
  assert.equal(a.premium, false)
}
// Upsell recognised by its endpoint even with a text without the word.
{
  const items = menuItems(
    menu({ premium: false, upsellText: 'Try it free' }).actions[0].openPopupAction.popup.multiPageMenuRenderer
  )
  assert.equal(isPremiumFromMenu(items), false)
  assert.equal(isPremiumFromMenu([]), null)
}

// Signed-out index: no header → null.
assert.equal(parseAccountMenu(menu({ signedIn: false }), 3), null)
assert.equal(parseAccountMenu({}, 0), null)
assert.equal(parseAccountMenu(null, 0), null)
assert.equal(parseAccountMenu({ actions: 'x' }, 0), null)

// Signed in but no channel item: channelId '' (not selectable).
{
  const j = menu()
  j.actions[0].openPopupAction.popup.multiPageMenuRenderer.sections[0].multiPageMenuSectionRenderer.items.shift()
  const a = parseAccountMenu(j, 0)
  assert.equal(a.channelId, '')
  assert.equal(a.name, 'Test User')
}

// Handle without '@' is dropped; missing photo is null.
{
  const j = menu()
  const h = j.actions[0].openPopupAction.popup.multiPageMenuRenderer.header.activeAccountHeaderRenderer
  h.channelHandle = runs('no-at')
  delete h.accountPhoto
  const a = parseAccountMenu(j, 0)
  assert.equal(a.handle, null)
  assert.equal(a.photo, null)
}

// upsizePhoto
assert.equal(upsizePhoto('https://x.example/p=s108'), 'https://x.example/p=s176')
assert.equal(upsizePhoto('//x.example/p=s88-c'), 'https://x.example/p=s176-c')
assert.equal(upsizePhoto('https://x.example/p.jpg'), 'https://x.example/p.jpg')
assert.equal(upsizePhoto('http://x.example/p=s108'), null)
assert.equal(upsizePhoto('javascript:alert(1)'), null)
assert.equal(upsizePhoto(''), null)
assert.equal(upsizePhoto(42), null)

// accounts_list email
{
  const j = {
    actions: [
      {
        getMultiPageMenuAction: {
          menu: {
            multiPageMenuRenderer: {
              sections: [
                {
                  accountSectionListRenderer: {
                    header: {
                      googleAccountHeaderRenderer: { name: runs('Test User'), email: runs('user@example.com') }
                    },
                    contents: []
                  }
                }
              ]
            }
          }
        }
      }
    ]
  }
  assert.equal(parseAccountsListEmail(j), 'user@example.com')
  j.actions[0].getMultiPageMenuAction.menu.multiPageMenuRenderer.sections[0].accountSectionListRenderer.header.googleAccountHeaderRenderer.email = runs('')
  assert.equal(parseAccountsListEmail(j), null)
  assert.equal(parseAccountsListEmail({}), null)
}

// isChannelId
assert.equal(isChannelId(CH_A), true)
assert.equal(isChannelId('UC123'), false)
assert.equal(isChannelId('XX' + 'a'.repeat(22)), false)
assert.equal(isChannelId(CH_A + '"'), false)
assert.equal(isChannelId(null), false)

// pickIndex / decideStatus
const acc = (index, channelId) => ({ index, channelId, name: 'n', handle: null, photo: null, email: null, premium: null })
const two = [acc(0, CH_A), acc(1, CH_B)]
assert.equal(pickIndex(two, CH_B), 1)
assert.equal(pickIndex(two, 'UC' + 'z'.repeat(22)), null)
assert.equal(pickIndex(two, null), null)

assert.deepEqual(decideStatus({ connected: false, accounts: two, selectedChannelId: CH_A, failed: false }), {
  status: 'not-connected',
  activeIndex: 0,
  autoSelect: null
})
assert.deepEqual(decideStatus({ connected: true, accounts: [], selectedChannelId: null, failed: true }), {
  status: 'error',
  activeIndex: null,
  autoSelect: null
})
assert.equal(decideStatus({ connected: true, accounts: [], selectedChannelId: null, failed: false }).status, 'error')
assert.deepEqual(decideStatus({ connected: true, accounts: two, selectedChannelId: CH_B, failed: false }), {
  status: 'ok',
  activeIndex: 1,
  autoSelect: null
})
assert.deepEqual(
  decideStatus({ connected: true, accounts: two, selectedChannelId: 'UC' + 'z'.repeat(22), failed: false }),
  { status: 'missing', activeIndex: 0, autoSelect: null }
)
{
  const d = decideStatus({ connected: true, accounts: [two[0]], selectedChannelId: null, failed: false })
  assert.equal(d.status, 'ok')
  assert.equal(d.activeIndex, 0)
  assert.equal(d.autoSelect, two[0])
}
assert.deepEqual(decideStatus({ connected: true, accounts: two, selectedChannelId: null, failed: false }), {
  status: 'needs-choice',
  activeIndex: 0,
  autoSelect: null
})

assert.equal(idTail(CH_A), '…aaaa')
assert.equal(idTail(''), '(none)')

// Discovery retry from index 0: only for auth-shaped failures on a non-default index.
assert.equal(shouldRetryOnDefaultIndex('auth', 1), true)
assert.equal(shouldRetryOnDefaultIndex('auth', 0), false)
assert.equal(shouldRetryOnDefaultIndex('network', 2), false)
assert.equal(shouldRetryOnDefaultIndex('timeout', 2), false)
assert.equal(shouldRetryOnDefaultIndex(null, 3), false)

console.log('ok')
