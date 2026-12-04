// Tests for the account view model (Settings → Account, chooser dialog) and
// the i18n keys it produces. Synthetic data only. Node 23.6+ loads .ts directly.
// Run: node scripts/test-account-view.mjs
import assert from 'node:assert/strict'
import {
  accountKey,
  accountView,
  chooserTrigger,
  initialOf,
  isSelectable,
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
    const body = translate(lang, 'account.chooser.missingBody', { name: 'N', browser: 'Firefox' })
    assert.ok(!body.includes('{'), body)
  }
}

console.log('account-view: all tests passed')
