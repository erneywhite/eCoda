// Tests for src/main/account-parse.ts with synthetic InnerTube fixtures (no
// real names, emails or channel ids). Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-account-parse.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  decideStatus,
  emailKey,
  idTail,
  isAccountKey,
  isChannelId,
  isPremiumFromMenu,
  menuItems,
  parseAccountMenu,
  pageKey,
  parseAccountsListEmail,
  parseAccountsListIdentities,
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
// Region where Premium isn't sold: no upsell AND no paid-memberships item
// -> not Premium (it used to read as Premium because the upsell was absent).
{
  const item = (title, iconType, browseId = null) => ({ title, endpoint: '', iconType, browseId, pageType: null })
  const base = [item('Мой канал', 'ACCOUNT_BOX', 'UCxxxxxxxxxxxxxxxxxxxxxx'), item('Настройки', 'SETTINGS'), item('История', 'WATCH_HISTORY', 'FEmusic_history')]
  assert.equal(isPremiumFromMenu(base), false)
  // Premium (payer or family member): paid memberships item, matched by id or icon.
  assert.equal(isPremiumFromMenu([...base, item('Платные подписки', 'MONETIZATION_ON', 'FEmemberships_and_purchases')]), true)
  assert.equal(isPremiumFromMenu([...base, item('Paid memberships', 'MONETIZATION_ON')]), true)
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
const acc = (index, channelId, pageId = null, parentKey = null) => ({
  index,
  channelId,
  name: 'n',
  handle: null,
  photo: null,
  email: null,
  premium: null,
  pageId,
  parentKey
})
const two = [acc(0, CH_A), acc(1, CH_B)]
assert.deepEqual(pickIndex(two, CH_B), { index: 1, pageId: null })
assert.equal(pickIndex(two, 'UC' + 'z'.repeat(22)), null)
assert.equal(pickIndex(two, null), null)

const C = { connected: true, failed: false, complete: true }
assert.deepEqual(decideStatus({ ...C, connected: false, accounts: two, selectedChannelId: CH_A }), {
  status: 'not-connected',
  activeIndex: 0, activePageId: null,
  autoSelect: null
})
assert.deepEqual(decideStatus({ ...C, accounts: [], selectedChannelId: null, failed: true }), {
  status: 'error',
  activeIndex: null, activePageId: null,
  autoSelect: null
})
// A browser with no signed-in account is its own state, not an error.
assert.deepEqual(decideStatus({ ...C, accounts: [], selectedChannelId: CH_A }), {
  status: 'empty',
  activeIndex: 0, activePageId: null,
  autoSelect: null
})
assert.deepEqual(decideStatus({ ...C, accounts: two, selectedChannelId: CH_B }), {
  status: 'ok',
  activeIndex: 1, activePageId: null,
  autoSelect: null
})
assert.deepEqual(decideStatus({ ...C, accounts: two, selectedChannelId: 'UC' + 'z'.repeat(22) }), {
  status: 'missing',
  activeIndex: 0, activePageId: null,
  autoSelect: null
})
// The walk stopped on a rejected index: a selected account not seen so far
// is not 'missing', the current index stays.
assert.deepEqual(decideStatus({ ...C, complete: false, accounts: [two[0]], selectedChannelId: CH_B }), {
  status: 'error',
  activeIndex: null, activePageId: null,
  autoSelect: null,
  incomplete: true
})
// ...but one found before the rejected index is fine.
assert.equal(decideStatus({ ...C, complete: false, accounts: [two[0]], selectedChannelId: CH_A }).status, 'ok')
{
  const d = decideStatus({ ...C, accounts: [two[0]], selectedChannelId: null })
  assert.equal(d.status, 'ok')
  assert.equal(d.activeIndex, 0)
  assert.equal(d.autoSelect, two[0])
}
// One account found before a rejected index: there may be more, so no auto-select.
assert.equal(decideStatus({ ...C, complete: false, accounts: [two[0]], selectedChannelId: null }).status, 'needs-choice')
assert.deepEqual(decideStatus({ ...C, accounts: two, selectedChannelId: null }), {
  status: 'needs-choice',
  activeIndex: 0, activePageId: null,
  autoSelect: null
})
// Index 0 signed in without any key, index 1 with a channel, nothing chosen:
// the chooser, never an auto-select of index 1.
{
  const noKey = { ...acc(0, ''), selectable: false }
  const d = decideStatus({ ...C, accounts: [noKey, two[1]], selectedChannelId: null })
  assert.deepEqual(d, { status: 'needs-choice', activeIndex: 0, activePageId: null, autoSelect: null })
  // Such an entry never matches a selection.
  assert.equal(pickIndex([noKey], ''), null)
  // The only signed-in account has no key: plain 'ok' on it, nothing saved.
  assert.deepEqual(decideStatus({ ...C, accounts: [noKey], selectedChannelId: null }), {
    status: 'ok',
    activeIndex: 0, activePageId: null,
    autoSelect: null
  })
}
// A no-channel account keyed by email is selectable like any other.
{
  const em = emailKey('Someone@Example.invalid')
  assert.match(em, /^em:[0-9a-f]{16}$/)
  assert.equal(emailKey(' someone@example.invalid '), em, 'case and spaces do not change the key')
  assert.notEqual(emailKey('other@example.invalid'), em)
  const byEmail = acc(0, em)
  const d = decideStatus({ ...C, accounts: [byEmail, two[1]], selectedChannelId: em })
  assert.deepEqual(d, { status: 'ok', activeIndex: 0, activePageId: null, autoSelect: null })
  assert.equal(decideStatus({ ...C, accounts: [byEmail], selectedChannelId: null }).autoSelect, byEmail)
  assert.equal(isAccountKey(em), true)
  assert.equal(idTail(em), '(email key)', 'the hash never reaches the log')
}
assert.equal(isAccountKey(CH_A), true)
assert.equal(isAccountKey('em:' + 'g'.repeat(16)), false)
assert.equal(isAccountKey('em:' + 'a'.repeat(15)), false)
assert.equal(isAccountKey(''), false)
assert.equal(isAccountKey(7), false)

assert.equal(idTail(CH_A), '…aaaa')
assert.equal(idTail(''), '(none)')

// ---- Brand channels ----

// accounts_list identities, real responses (anonymised).
{
  const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
  const plain = fixture('accounts-list-plain.json')
  const p = parseAccountsListIdentities(plain)
  assert.equal(p.email, 'test.user@example.com')
  assert.deepEqual(p.own, {
    channelId: 'UC' + 'C'.repeat(22),
    name: 'Main Person',
    handle: '@MainPerson',
    photo: 'https://yt3.ggpht.com/photo=s176-c-k-c0x00ffffff-no-rj'
  })
  assert.deepEqual(p.brands, [])
  assert.equal(parseAccountsListEmail(plain), 'test.user@example.com')

  const brand = fixture('accounts-list-brand.json')
  const b = parseAccountsListIdentities(brand)
  assert.equal(b.email, 'test.user@example.com')
  assert.equal(b.own.channelId, 'UC' + 'A'.repeat(22))
  assert.equal(b.own.name, 'Test Person')
  assert.equal(b.own.handle, '@TestPerson-x1')
  assert.deepEqual(b.brands, [
    {
      channelId: 'UC' + 'B'.repeat(22),
      pageId: '1'.repeat(21),
      name: 'Brand Channel',
      handle: '@BrandChannel',
      photo: 'https://yt3.ggpht.com/photo=s176-c-k-c0x00ffffff-no-rj'
    }
  ])
  assert.equal(parseAccountsListEmail(brand), 'test.user@example.com')
}

// accounts_list identities, synthetic edge cases.
{
  const item = ({ name, pageId, cacheKey, disabled, handle, hasChannel } = {}) => {
    const tokens = []
    if (pageId !== undefined) tokens.push({ pageIdToken: pageId === null ? {} : { pageId } })
    if (cacheKey) tokens.push({ offlineCacheKeyToken: { clientCacheKey: cacheKey } })
    return {
      accountItem: {
        accountName: runs(name ?? 'n'),
        channelHandle: runs(handle ?? ''),
        isDisabled: !!disabled,
        ...(hasChannel === undefined ? {} : { hasChannel }),
        serviceEndpoint: { selectActiveIdentityEndpoint: { supportedTokens: tokens } }
      }
    }
  }
  const list = (items, email = 'x@example.invalid') => ({
    actions: [
      {
        getMultiPageMenuAction: {
          menu: {
            multiPageMenuRenderer: {
              sections: [
                {
                  accountSectionListRenderer: {
                    header: { googleAccountHeaderRenderer: { email: runs(email) } },
                    contents: [{ accountItemSectionRenderer: { contents: items } }]
                  }
                }
              ]
            }
          }
        }
      }
    ]
  })
  // No items at all.
  assert.deepEqual(parseAccountsListIdentities(list([])), { email: 'x@example.invalid', own: null, brands: [] })
  assert.deepEqual(parseAccountsListIdentities({}), { email: null, own: null, brands: [] })
  assert.deepEqual(parseAccountsListIdentities(null), { email: null, own: null, brands: [] })
  const r = parseAccountsListIdentities(
    list([
      item({ name: 'Own', cacheKey: 'o'.repeat(22), handle: '@own' }),
      // Brand without a usable cache key: keyed by its pageId.
      item({ name: 'NoKey', pageId: '123456' }),
      // Disabled: skipped.
      item({ name: 'Off', pageId: '222', cacheKey: 'd'.repeat(22), disabled: true }),
      // pageIdToken without a (valid) pageId: skipped.
      item({ name: 'NoPage', pageId: null, cacheKey: 'e'.repeat(22) }),
      item({ name: 'BadPage', pageId: '12ab', cacheKey: 'f'.repeat(22) }),
      // Cache key that doesn't make a channel id: falls back to the pg: key.
      item({ name: 'Short', pageId: '333', cacheKey: 'short' }),
      item({ name: 'Good', pageId: '444', cacheKey: 'g'.repeat(22), handle: 'not-a-handle' }),
      // Same brand twice: listed once.
      item({ name: 'Good again', pageId: '444', cacheKey: 'g'.repeat(22) }),
      // A second item without a pageId is not taken as the own identity.
      item({ name: 'Second own', cacheKey: 'h'.repeat(22) })
    ])
  )
  assert.deepEqual(r.own, { channelId: 'UC' + 'o'.repeat(22), name: 'Own', handle: '@own', photo: null })
  assert.deepEqual(
    r.brands.map((x) => [x.channelId, x.pageId, x.name, x.handle]),
    [
      ['pg:123456', '123456', 'NoKey', null],
      ['pg:333', '333', 'Short', null],
      ['UC' + 'g'.repeat(22), '444', 'Good', null]
    ]
  )
  // Own identity without a channel: its cache key is not taken as a channel id.
  assert.deepEqual(
    parseAccountsListIdentities(list([item({ name: 'Own', cacheKey: 'o'.repeat(22), hasChannel: false })])).own,
    { channelId: '', name: 'Own', handle: null, photo: null }
  )
  // Own identity disabled: none.
  assert.equal(parseAccountsListIdentities(list([item({ name: 'Own', cacheKey: 'o'.repeat(22), disabled: true })])).own, null)
}

// Brand keys.
assert.equal(isAccountKey('pg:123456789012345678901'), true)
assert.equal(isAccountKey('pg:'), false)
assert.equal(isAccountKey('pg:12a'), false)
assert.equal(isAccountKey('pg:' + '1'.repeat(31)), false)
assert.equal(pageKey('42'), 'pg:42')
assert.equal(idTail('pg:123456'), '(page key)', 'pageIds never reach the log')

// pickIndex / decideStatus with brand channels.
{
  const PAGE = '9'.repeat(21)
  const CH_BRAND = 'UC' + 'q'.repeat(22)
  const google = acc(0, CH_A)
  const brand = acc(0, CH_BRAND, PAGE, CH_A)
  const other = acc(1, CH_B)
  assert.deepEqual(pickIndex([google, brand], CH_BRAND), { index: 0, pageId: PAGE })
  assert.deepEqual(pickIndex([google, brand], CH_A), { index: 0, pageId: null })

  // One Google account with a brand, nothing chosen: its own identity is
  // auto-selected (brands are not separate sign-ins).
  const d1 = decideStatus({ ...C, accounts: [google, brand], selectedChannelId: null })
  assert.equal(d1.status, 'ok')
  assert.equal(d1.activeIndex, 0)
  assert.equal(d1.activePageId, null)
  assert.equal(d1.autoSelect, google)
  // ...but not on an incomplete walk.
  assert.equal(decideStatus({ ...C, complete: false, accounts: [google, brand], selectedChannelId: null }).status, 'needs-choice')
  // Two Google accounts (one with a brand): the chooser.
  assert.deepEqual(decideStatus({ ...C, accounts: [google, brand, other], selectedChannelId: null }), {
    status: 'needs-choice',
    activeIndex: 0,
    activePageId: null,
    autoSelect: null
  })
  // The brand is selected: its index and pageId.
  assert.deepEqual(decideStatus({ ...C, accounts: [google, brand, other], selectedChannelId: CH_BRAND }), {
    status: 'ok',
    activeIndex: 0,
    activePageId: PAGE,
    autoSelect: null
  })
  // A brand at a later index.
  const brand1 = acc(1, CH_BRAND, PAGE, CH_B)
  assert.deepEqual(decideStatus({ ...C, accounts: [google, other, brand1], selectedChannelId: CH_BRAND }), {
    status: 'ok',
    activeIndex: 1,
    activePageId: PAGE,
    autoSelect: null
  })
  // The selected brand is gone: 'missing' on the default Google account...
  assert.deepEqual(decideStatus({ ...C, accounts: [google, other], selectedChannelId: CH_BRAND }), {
    status: 'missing',
    activeIndex: 0,
    activePageId: null,
    autoSelect: null
  })
  // ...unless some brand list could not be read: then it may still exist.
  assert.deepEqual(
    decideStatus({
      ...C,
      brandsComplete: false,
      selectedIsBrand: true,
      accounts: [google, other],
      selectedChannelId: CH_BRAND
    }),
    { status: 'error', activeIndex: null, activePageId: null, autoSelect: null, incomplete: true }
  )
  // A selected Google account not found while some brand list could not be
  // read is not declared gone either: its entry may carry the active brand's
  // channel id (account_menu showed the brand). The identity is kept.
  assert.deepEqual(
    decideStatus({ ...C, brandsComplete: false, selectedIsBrand: false, accounts: [other], selectedChannelId: CH_A }),
    { status: 'error', activeIndex: null, activePageId: null, autoSelect: null, incomplete: true }
  )
  // ...but on a full walk it is 'missing'.
  assert.equal(decideStatus({ ...C, accounts: [other], selectedChannelId: CH_A }).status, 'missing')
  // Auto-select is not saved while brand lists are missing (the key may be a
  // brand's); the index is still used.
  {
    const d = decideStatus({ ...C, brandsComplete: false, accounts: [acc(0, CH_BRAND)], selectedChannelId: null })
    assert.equal(d.status, 'ok')
    assert.equal(d.activeIndex, 0)
    assert.equal(d.autoSelect, null)
  }
  // accounts_list failed and account_menu showed the active brand: the
  // Google-account entry carries the brand's channel id. A brand selection
  // does not take it: the current identity is kept.
  const menuAsBrand = acc(0, CH_BRAND)
  assert.deepEqual(
    decideStatus({
      ...C,
      brandsComplete: false,
      selectedIsBrand: true,
      accounts: [menuAsBrand],
      selectedChannelId: CH_BRAND
    }),
    { status: 'error', activeIndex: null, activePageId: null, autoSelect: null, incomplete: true }
  )
  // A selected Google account is found whatever the brand lists say.
  assert.equal(decideStatus({ ...C, brandsComplete: false, accounts: [google], selectedChannelId: CH_A }).status, 'ok')
  // The only Google account has no key but owns a brand: nothing is saved,
  // the Google account is used, the brand stays selectable.
  const noKey = { ...acc(0, ''), selectable: false }
  const orphan = acc(0, CH_BRAND, PAGE, null)
  assert.deepEqual(decideStatus({ ...C, accounts: [noKey, orphan], selectedChannelId: null }), {
    status: 'ok',
    activeIndex: 0,
    activePageId: null,
    autoSelect: null
  })
}

// Discovery retry from index 0: only for auth-shaped failures on a non-default index.
assert.equal(shouldRetryOnDefaultIndex('auth', 1), true)
assert.equal(shouldRetryOnDefaultIndex('auth', 0), false)
assert.equal(shouldRetryOnDefaultIndex('network', 2), false)
assert.equal(shouldRetryOnDefaultIndex('timeout', 2), false)
assert.equal(shouldRetryOnDefaultIndex(null, 3), false)

console.log('ok')
