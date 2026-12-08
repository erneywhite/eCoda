// Tests for the account view model (Settings → Account, chooser dialog) and
// the i18n keys it produces. Synthetic data only. Node 23.6+ loads .ts directly.
// Run: node scripts/test-account-view.mjs
import assert from 'node:assert/strict'
import {
  accountKey,
  accountView,
  chooserTrigger,
  groupAccounts,
  initialOf,
  isBrand,
  isSelectable,
  parentOf,
  premiumChipKey,
  settledStatus
} from '../src/renderer/src/lib/account-view.ts'
import { translate } from '../src/renderer/src/i18n.ts'

const A = {
  index: 0,
  channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa',
  name: 'Test One',
  handle: '@test-one',
  photo: 'https://example.invalid/a=s176',
  email: 'one@example.invalid',
  premium: true
}
const B = {
  index: 1,
  channelId: 'UCbbbbbbbbbbbbbbbbbbbbbb',
  name: 'Test Two',
  handle: null,
  photo: null,
  email: null,
  premium: false
}

function st(over = {}) {
  return {
    status: 'ok',
    accounts: [A, B],
    selectedChannelId: A.channelId,
    selectedName: A.name,
    activeIndex: 0,
    audioFollowsAccount: true,
    error: null,
    ...over
  }
}

const seenKeys = new Set()
function view(s, browser = 'Firefox') {
  const vm = accountView(s, browser)
  for (const n of vm.notes) seenKeys.add(n.key)
  return vm
}

// ---- accountView ----
{
  // No state yet: skeleton, but the refresh button stays usable (retry path
  // when the first getState failed and nothing was pushed).
  const vm = view(null)
  assert.equal(vm.card, 'loading')
  assert.equal(vm.busy, false)
  assert.equal(vm.failed, false)
  assert.equal(vm.current, null)
  assert.deepEqual(vm.list, [])
}
{
  const vm = view(st({ status: 'loading', accounts: [] }))
  assert.equal(vm.card, 'loading')
  assert.equal(vm.busy, true)
}
{
  // A refresh keeps the old list: the card stays, the button shows busy.
  const vm = view(st({ status: 'loading' }))
  assert.equal(vm.card, 'account')
  assert.equal(vm.busy, true)
  assert.equal(vm.current, A)
}
{
  const vm = view(st({ status: 'not-connected', accounts: [] }))
  assert.equal(vm.card, 'none')
  assert.equal(vm.busy, false)
}
{
  // Error with no known list: the error card.
  const vm = view(st({ status: 'error', accounts: [], error: 'ECODA_ERR:network: fetch failed' }))
  assert.equal(vm.card, 'error')
  assert.equal(vm.failed, true)
  assert.equal(vm.busy, false)
  assert.deepEqual(vm.notes, [])
}
{
  // Error after a good discovery: the card and the switcher stay, the error
  // is flagged for a note + retry.
  const vm = view(st({ status: 'error', error: 'ECODA_ERR:network: fetch failed', activeIndex: 1, selectedChannelId: B.channelId }))
  assert.equal(vm.card, 'account')
  assert.equal(vm.failed, true)
  assert.equal(vm.current, B)
  assert.deepEqual(vm.list, [A, B])
  assert.equal(vm.selectedId, B.channelId)
}
{
  const vm = view(st())
  assert.equal(vm.failed, false)
}
{
  // ok, two accounts, the second selected and active
  const vm = view(st({ selectedChannelId: B.channelId, selectedName: B.name, activeIndex: 1 }))
  assert.equal(vm.card, 'account')
  assert.equal(vm.current, B)
  assert.equal(vm.selectedId, B.channelId)
  assert.deepEqual(vm.list, [A, B])
  assert.deepEqual(vm.notes, [])
  assert.equal(vm.busy, false)
}
{
  // one account: no switcher list
  const vm = view(st({ accounts: [A] }))
  assert.equal(vm.current, A)
  assert.deepEqual(vm.list, [])
  assert.equal(vm.selectedId, A.channelId)
}
{
  const vm = view(st({ accounts: [] }))
  assert.equal(vm.card, 'empty')
}
{
  // The browser has no signed-in account: the empty card with the
  // sign-in hint, no error, no chooser.
  const s = st({ status: 'empty', accounts: [], error: null })
  const vm = view(s)
  assert.equal(vm.card, 'empty')
  assert.equal(vm.failed, false)
  assert.deepEqual(vm.notes, [])
  assert.equal(chooserTrigger(null, s, false), null)
  const text = translate('ru', 'settings.account.empty', { browser: 'Firefox' })
  assert.ok(text.includes('Firefox') && text.includes('Обновить список'), text)
  assert.ok(!/перезапусти/i.test(text), 'no restart advice')
}
{
  // A signed-in account with no key is listed but cannot be picked; rows
  // keep distinct keys.
  const N = { ...B, index: 0, channelId: '', selectable: false }
  const N2 = { ...N, index: 2 }
  assert.equal(isSelectable(N), false)
  assert.equal(isSelectable(A), true)
  assert.equal(isSelectable({ ...A, selectable: true }), true)
  assert.notEqual(accountKey(N), accountKey(N2))
  assert.equal(accountKey(A), A.channelId)
  const s = st({ status: 'needs-choice', accounts: [N, A], selectedChannelId: null, selectedName: null })
  const vm = view(s)
  assert.equal(vm.list.length, 2)
  assert.equal(vm.selectedId, null)
  assert.equal(chooserTrigger(null, s, false), 'needs-choice')
}
{
  // needs-choice: show what is in use now, nothing pressed, prompt note
  const vm = view(st({ status: 'needs-choice', selectedChannelId: null, selectedName: null }))
  assert.equal(vm.current, A)
  assert.equal(vm.selectedId, null)
  assert.deepEqual(vm.notes, [{ key: 'account.needsChoice' }])
}
{
  // missing: the saved account is gone, index 0 is used, warning names it
  const vm = view(
    st({
      status: 'missing',
      selectedChannelId: 'UCzzzzzzzzzzzzzzzzzzzzzz',
      selectedName: 'Gone Account'
    }),
    'Chrome'
  )
  assert.equal(vm.current, A)
  assert.equal(vm.selectedId, null)
  assert.deepEqual(vm.notes, [
    { key: 'account.missing', vars: { name: 'Gone Account', browser: 'Chrome' } }
  ])
  const text = translate('ru', vm.notes[0].key, vm.notes[0].vars)
  assert.ok(text.includes('Gone Account') && text.includes('Chrome'), text)
}
{
  // missing with nothing signed in
  const vm = view(st({ status: 'missing', accounts: [], selectedName: null }))
  assert.equal(vm.card, 'empty')
  assert.equal(vm.notes[0].key, 'account.missing')
  assert.equal(vm.notes[0].vars.name, '?')
}
{
  // audio warning only when the patch failed AND a non-default index is in use
  assert.deepEqual(view(st({ audioFollowsAccount: false, activeIndex: 0 })).notes, [])
  assert.deepEqual(view(st({ audioFollowsAccount: null, activeIndex: 1, selectedChannelId: B.channelId })).notes, [])
  const vm = view(st({ audioFollowsAccount: false, activeIndex: 1, selectedChannelId: B.channelId }))
  assert.deepEqual(vm.notes, [{ key: 'account.audioFallback' }])
}
{
  // ok but the selected id is not in the list: fall back to the active index
  const vm = view(st({ selectedChannelId: null, activeIndex: 1 }))
  assert.equal(vm.current, B)
  assert.equal(vm.selectedId, null)
}

// ---- brand channels ----
{
  // Google account A (index 0) with two brands, Google account B (index 1)
  // with one; main sends each Google account followed by its brands.
  const Ag = { ...A, pageId: null, parentKey: null }
  const Bg = { ...B, pageId: null, parentKey: null }
  const A1 = {
    index: 0,
    channelId: 'UCa1a1a1a1a1a1a1a1a1a1a1',
    name: 'Brand One',
    handle: '@brand-one',
    photo: null,
    email: A.email,
    premium: true,
    pageId: '111111111111111111111',
    parentKey: A.channelId
  }
  const A2 = { ...A1, channelId: 'pg:222222222222222222222', name: 'Brand Two', handle: null, pageId: '222222222222222222222' }
  const B1 = { ...A1, index: 1, channelId: 'UCb1b1b1b1b1b1b1b1b1b1b1', name: 'Brand B', email: null, premium: false, pageId: '333', parentKey: B.channelId }
  const list = [Ag, A1, A2, Bg, B1]

  assert.equal(isBrand(Ag), false)
  assert.equal(isBrand(A), false, 'no pageId field reads as a Google account')
  assert.equal(isBrand(A1), true)
  assert.equal(parentOf(list, A1), Ag)
  assert.equal(parentOf(list, B1), Bg)
  assert.equal(parentOf(list, Ag), null)
  // parentKey unknown → same index fallback
  assert.equal(parentOf(list, { ...A1, parentKey: 'UCxxxxxxxxxxxxxxxxxxxxxx' }), Ag)

  const groups = groupAccounts(list)
  assert.deepEqual(groups, [
    { google: Ag, channels: [A1, A2] },
    { google: Bg, channels: [B1] }
  ])
  // Brands listed before their parent still land under it.
  assert.deepEqual(groupAccounts([A1, Ag]), [{ google: Ag, channels: [A1] }])
  // Accounts without brands: one group each, no channels (today's look).
  assert.deepEqual(groupAccounts([A, B]), [
    { google: A, channels: [] },
    { google: B, channels: [] }
  ])
  // Orphan brand (parent gone, nothing else at its index): top-level, in order.
  const O = { ...B1, index: 2, parentKey: 'UCgonegonegonegonegonego' }
  assert.deepEqual(groupAccounts([Ag, O, Bg]), [
    { google: Ag, channels: [] },
    { google: O, channels: [] },
    { google: Bg, channels: [] }
  ])
  assert.deepEqual(groupAccounts([]), [])

  // One Google account + its brand: the switcher shows (2 rows), grouped.
  {
    const vm = view(st({ accounts: [Ag, A1], selectedChannelId: Ag.channelId, activePageId: null }))
    assert.equal(vm.current, Ag)
    assert.equal(vm.currentParent, null)
    assert.equal(vm.list.length, 2)
    assert.deepEqual(vm.groups, [{ google: Ag, channels: [A1] }])
  }
  // Brand selected: it is current, its parent is known, no notes.
  {
    const vm = view(st({ accounts: list, selectedChannelId: A1.channelId, selectedName: A1.name, activeIndex: 0, activePageId: A1.pageId }))
    assert.equal(vm.current, A1)
    assert.equal(vm.currentParent, Ag)
    assert.equal(vm.selectedId, A1.channelId)
    assert.deepEqual(vm.notes, [])
    const text = translate('ru', 'account.channelOf', { name: vm.currentParent.name })
    assert.ok(text.includes('Test One'), text)
  }
  // Nothing valid selected: the fallback matches (index, pageId), not just the index.
  {
    const vm = view(st({ accounts: list, selectedChannelId: null, activeIndex: 0, activePageId: A2.pageId }))
    assert.equal(vm.current, A2)
    const vm2 = view(st({ accounts: list, selectedChannelId: null, activeIndex: 0, activePageId: null }))
    assert.equal(vm2.current, Ag)
    // activePageId missing from an older state shape → the Google account
    const vm3 = view(st({ accounts: [A1, Ag], selectedChannelId: null, activeIndex: 0 }))
    assert.equal(vm3.current, Ag)
    // unknown pageId → the Google account at that index
    const vm4 = view(st({ accounts: list, selectedChannelId: null, activeIndex: 1, activePageId: '999' }))
    assert.equal(vm4.current, Bg)
  }
  // A brand on the default index never raises the audio note, even with the
  // patch flagged as failed; a brand on index 1 with a failed patch does
  // (audio really comes from index 0 then).
  {
    const vm = view(st({ accounts: list, selectedChannelId: A1.channelId, activeIndex: 0, activePageId: A1.pageId, audioFollowsAccount: false }))
    assert.deepEqual(vm.notes, [])
    const vm2 = view(st({ accounts: list, selectedChannelId: B1.channelId, activeIndex: 1, activePageId: B1.pageId, audioFollowsAccount: false }))
    assert.deepEqual(vm2.notes, [{ key: 'account.audioFallback' }])
  }
  // A vanished brand: missing note, the chooser groups what is left.
  {
    const s = st({ status: 'missing', accounts: [Ag, A2], selectedChannelId: A1.channelId, selectedName: A1.name, activePageId: null })
    const vm = view(s)
    assert.equal(vm.current, Ag)
    assert.equal(vm.selectedId, null)
    assert.equal(vm.notes[0].key, 'account.missing')
    assert.deepEqual(vm.groups, [{ google: Ag, channels: [A2] }])
    assert.equal(chooserTrigger(null, s, false), 'missing')
  }
  // Keys stay distinct across a Google account and its brands.
  assert.equal(new Set(list.map(accountKey)).size, list.length)
}

// ---- premiumChipKey / initialOf ----
assert.equal(premiumChipKey(true), 'account.premium')
assert.equal(premiumChipKey(false), 'account.noPremium')
assert.equal(premiumChipKey(null), null)
assert.equal(initialOf('test'), 'T')
assert.equal(initialOf('  ёж'), 'Ё')
assert.equal(initialOf(''), '?')
assert.equal(initialOf('\u{1F3B5}x'), '\u{1F3B5}')

// ---- settledStatus / chooserTrigger ----
{
  const nc = st({ status: 'needs-choice', selectedChannelId: null })
  const miss = st({ status: 'missing', selectedChannelId: 'UCzzzzzzzzzzzzzzzzzzzzzz' })
  const loading = st({ status: 'loading' })
  assert.equal(settledStatus('ok', loading), 'ok')
  assert.equal(settledStatus('ok', nc), 'needs-choice')
  assert.equal(settledStatus(null, loading), null)

  // startup / connect: first settled state is needs-choice
  assert.equal(chooserTrigger(null, nc, false), 'needs-choice')
  // a refresh (needs-choice → loading → needs-choice) does not reopen it
  let prev = settledStatus(null, nc)
  prev = settledStatus(prev, loading)
  assert.equal(chooserTrigger(prev, nc, false), null)
  // missing: once per run
  assert.equal(chooserTrigger('ok', miss, false), 'missing')
  assert.equal(chooserTrigger('ok', miss, true), null)
  assert.equal(chooserTrigger('missing', miss, false), null)
  // nothing to choose from
  assert.equal(chooserTrigger(null, st({ status: 'needs-choice', accounts: [] }), false), null)
  assert.equal(chooserTrigger(null, st(), false), null)
  assert.equal(chooserTrigger(null, st({ status: 'error' }), false), null)
}

// ---- i18n ----
{
  const keys = [
    ...seenKeys,
    'account.premium',
    'account.noPremium',
    'account.switching',
    'account.selectFailed',
    'account.selectRetry',
    'account.noChannel',
    'account.channel',
    'account.channelOf',
    'err.reason.accountGone',
    'err.reason.accountPartial',
    'account.chooser.title',
    'account.chooser.body',
    'account.chooser.missingBody',
    'account.chooser.later',
    'settings.account.connected',
    'settings.account.hint',
    'settings.account.disconnect',
    'settings.account.via',
    'settings.account.refresh',
    'settings.account.refreshing',
    'settings.account.retry',
    'settings.account.others',
    'settings.account.empty',
    'err.lead.account'
  ]
  assert.ok(seenKeys.has('account.missing'))
  assert.ok(seenKeys.has('account.needsChoice'))
  assert.ok(seenKeys.has('account.audioFallback'))
  for (const k of keys) {
    assert.notEqual(translate('ru', k), k, `ru missing ${k}`)
    assert.notEqual(translate('en', k), k, `en missing ${k}`)
    // 'Premium' is the same word in both locales.
    if (k !== 'account.premium') {
      assert.notEqual(translate('en', k), translate('ru', k), `en falls back to ru for ${k}`)
    }
  }
  for (const lang of ['ru', 'en']) {
    // eCoda handles brand channels itself now: no advice to switch on YouTube.
    for (const k of ['account.missing', 'account.chooser.missingBody']) {
      const text = translate(lang, k, { name: 'N', browser: 'Firefox' })
      assert.ok(!/бренд|brand/i.test(text), `${lang} ${k}: ${text}`)
    }
    const body = translate(lang, 'account.chooser.missingBody', { name: 'N', browser: 'Firefox' })
    assert.ok(!body.includes('{'), body)
  }
}

console.log('account-view: all tests passed')
