// Tests for the browser profile view model (Settings → Account, profile step
// of the chooser) and the i18n keys it relies on. Synthetic data only.
// Node 23.6+ loads .ts directly. Run: node scripts/test-profile-view.mjs
import assert from 'node:assert/strict'
import {
  lastUsedNote,
  profileChoiceSettled,
  profileChooserTrigger,
  profileView,
  settledProfileStatus
} from '../src/renderer/src/lib/profile-view.ts'
import { translate } from '../src/renderer/src/i18n.ts'

const P1 = { id: 'dir-one', name: 'One', email: null, lastUsed: 1_000, isDefault: true }
const P2 = { id: 'dir-two', name: 'Two', email: 'two@example.invalid', lastUsed: 2_000, isDefault: false }

function st(over = {}) {
  return {
    status: 'chosen',
    browser: 'firefox',
    profiles: [P1, P2],
    selectedId: P1.id,
    selectedName: P1.name,
    activeId: P1.id,
    ...over
  }
}

const seenKeys = new Set()
function view(s, browser = 'Firefox') {
  const vm = profileView(s, browser)
  for (const n of vm.notes) seenKeys.add(n.key)
  return vm
}

// ---- profileView ----
{
  for (const s of [null, st({ status: 'not-connected', profiles: [] }), st({ status: 'unsupported', profiles: [] })]) {
    const vm = view(s)
    assert.equal(vm.mode, 'hidden')
    assert.equal(vm.list.length, 0)
    assert.equal(vm.notes.length, 0)
  }
  // unsupported hides even if main sent a list
  assert.equal(view(st({ status: 'unsupported' })).mode, 'hidden')
}
{
  // one profile: a single line, no switcher
  const vm = view(st({ status: 'single', profiles: [P1] }))
  assert.equal(vm.mode, 'line')
  assert.equal(vm.current, P1)
  assert.equal(vm.list.length, 0)
  // single without an active id still names the only profile
  assert.equal(view(st({ status: 'single', profiles: [P2], activeId: null, selectedId: null })).current, P2)
}
{
  // chosen among several: block with rows, the choice pressed
  const vm = view(st())
  assert.equal(vm.mode, 'block')
  assert.equal(vm.current, P1)
  assert.equal(vm.selectedId, P1.id)
  assert.deepEqual(vm.list, [P1, P2])
  assert.equal(vm.notes.length, 0)
  assert.equal(vm.busy, false)
}
{
  // needs-choice: browser default in use (current null), prompt note
  const vm = view(st({ status: 'needs-choice', selectedId: null, selectedName: null, activeId: null }))
  assert.equal(vm.mode, 'block')
  assert.equal(vm.current, null)
  assert.equal(vm.selectedId, null)
  assert.equal(vm.list.length, 2)
  assert.deepEqual(vm.notes, [{ key: 'profile.needsChoice', vars: { browser: 'Firefox' } }])
  assert.equal(vm.showAuto, true)
  assert.equal(view(st()).showAuto, false)
}
{
  // missing: warning naming the lost profile, list to pick from
  const vm = view(st({ status: 'missing', selectedId: 'dir-gone', selectedName: 'Gone', activeId: null }))
  assert.equal(vm.mode, 'block')
  assert.equal(vm.current, null)
  assert.equal(vm.selectedId, null)
  assert.equal(vm.list.length, 2)
  assert.deepEqual(vm.notes, [{ key: 'profile.missing', vars: { name: 'Gone', browser: 'Firefox' } }])
  // the note already says where cookies come from: no second auto line
  assert.equal(vm.showAuto, false)
  // never silent, even with nothing left to pick (and no "pick from the list")
  const empty = view(st({ status: 'missing', profiles: [], selectedId: 'x', selectedName: null, activeId: null }))
  assert.equal(empty.mode, 'block')
  assert.equal(empty.notes[0].key, 'profile.missingNone')
  assert.equal(empty.showAuto, false)
  assert.equal(empty.notes[0].vars.name, '?')
  // one profile left: still shown as a list so it can be picked
  assert.equal(view(st({ status: 'missing', profiles: [P2], selectedId: 'x', activeId: null })).list.length, 1)
}
{
  // loading keeps the known list and marks busy
  const vm = view(st({ status: 'loading' }))
  assert.equal(vm.busy, true)
  assert.equal(vm.mode, 'block')
  assert.equal(vm.current, P1)
  // first enumeration: nothing to show yet
  assert.equal(view(st({ status: 'loading', profiles: [] })).mode, 'hidden')
  // chosen with a single profile left collapses to a line
  assert.equal(view(st({ profiles: [P1] })).mode, 'line')
  // a stale selected id is not pressed
  assert.equal(view(st({ selectedId: 'dir-other', activeId: P2.id })).selectedId, null)
  assert.equal(view(st({ selectedId: 'dir-other', activeId: P2.id })).current, P2)
}

// ---- chooser trigger ----
{
  const nc = st({ status: 'needs-choice', selectedId: null, activeId: null })
  const miss = st({ status: 'missing', selectedId: 'dir-gone', activeId: null })
  const loading = st({ status: 'loading' })
  assert.equal(settledProfileStatus('chosen', loading), 'chosen')
  assert.equal(settledProfileStatus(null, nc), 'needs-choice')

  assert.equal(profileChooserTrigger(null, nc, false), 'needs-choice')
  let prev = settledProfileStatus(null, nc)
  prev = settledProfileStatus(prev, loading)
  assert.equal(profileChooserTrigger(prev, nc, false), null)
  assert.equal(profileChooserTrigger('chosen', miss, false), 'missing')
  assert.equal(profileChooserTrigger('chosen', miss, true), null)
  assert.equal(profileChooserTrigger('missing', miss, false), null)
  assert.equal(profileChooserTrigger(null, st({ status: 'needs-choice', profiles: [] }), false), null)
  // missing with no profile left still opens once (text + Later only)
  const missNone = st({ status: 'missing', profiles: [], selectedId: 'dir-gone', activeId: null })
  assert.equal(profileChooserTrigger('chosen', missNone, false), 'missing')
  assert.equal(profileChooserTrigger(null, missNone, false), 'missing')
  assert.equal(profileChooserTrigger('chosen', missNone, true), null)
  assert.equal(profileChoiceSettled(missNone), false)
  assert.equal(profileChoiceSettled(st({ status: 'needs-choice', profiles: [] })), true)
  assert.equal(profileChooserTrigger(null, st(), false), null)
  assert.equal(profileChooserTrigger(null, st({ status: 'single', profiles: [P1] }), false), null)

  assert.equal(profileChoiceSettled(st()), true)
  assert.equal(profileChoiceSettled(st({ status: 'single' })), true)
  assert.equal(profileChoiceSettled(st({ status: 'not-connected', profiles: [] })), true)
  assert.equal(profileChoiceSettled(nc), false)
  assert.equal(profileChoiceSettled(miss), false)
  assert.equal(profileChoiceSettled(loading), false)
}

// ---- lastUsedNote ----
{
  const now = new Date(2026, 5, 15, 20, 0).getTime()
  assert.equal(lastUsedNote(null, now, 'ru'), null)
  assert.equal(lastUsedNote(0, now, 'ru'), null)
  assert.equal(lastUsedNote(Number.NaN, now, 'ru'), null)

  const today = lastUsedNote(new Date(2026, 5, 15, 18, 30).getTime(), now, 'ru')
  assert.equal(today.key, 'profile.lastUsed.today')
  assert.match(today.vars.time, /18.30/)
  assert.equal(translate('ru', today.key, today.vars), `последний раз: сегодня ${today.vars.time}`)

  const yest = lastUsedNote(new Date(2026, 5, 14, 9, 5).getTime(), now, 'en')
  assert.equal(yest.key, 'profile.lastUsed.yesterday')
  assert.ok(yest.vars.time.length > 0)

  // a few minutes ahead (clock skew) is still today
  assert.equal(lastUsedNote(now + 5 * 60_000, now, 'ru').key, 'profile.lastUsed.today')

  const older = lastUsedNote(new Date(2026, 5, 1, 12, 0).getTime(), now, 'ru')
  assert.equal(older.key, 'profile.lastUsed.date')
  assert.ok(!/2026/.test(older.vars.date), older.vars.date)
  const lastYear = lastUsedNote(new Date(2025, 11, 20, 12, 0).getTime(), now, 'en')
  assert.equal(lastYear.key, 'profile.lastUsed.date')
  assert.match(lastYear.vars.date, /2025/)
  // across a year boundary "yesterday" still works
  const ny = new Date(2027, 0, 1, 1, 0).getTime()
  assert.equal(lastUsedNote(new Date(2026, 11, 31, 23, 0).getTime(), ny, 'ru').key, 'profile.lastUsed.yesterday')
}

// ---- i18n ----
{
  assert.ok(seenKeys.has('profile.missing'))
  assert.ok(seenKeys.has('profile.missingNone'))
  assert.ok(seenKeys.has('profile.needsChoice'))
  const keys = [
    ...seenKeys,
    'settings.profile.title',
    'settings.profile.line',
    'settings.profile.auto',
    'settings.account.youtube',
    'profile.default',
    'profile.lastUsed.today',
    'profile.lastUsed.yesterday',
    'profile.lastUsed.date',
    'profile.switching',
    'profile.selectFailed',
    'profile.selectRetry',
    'profile.chooser.title',
    'profile.chooser.body',
    'profile.chooser.missingBody',
    'profile.chooser.missingNoneBody'
  ]
  for (const k of keys) {
    assert.notEqual(translate('ru', k), k, `ru missing ${k}`)
    assert.notEqual(translate('en', k), k, `en missing ${k}`)
    assert.notEqual(translate('en', k), translate('ru', k), `en falls back to ru for ${k}`)
  }
  const vars = { browser: 'Firefox', name: 'N', time: '10:00', date: '1 Jan' }
  for (const lang of ['ru', 'en']) {
    for (const k of keys) {
      const text = translate(lang, k, vars)
      assert.ok(!text.includes('{'), `${lang} ${k}: ${text}`)
    }
  }
}

console.log('profile-view: all tests passed')
