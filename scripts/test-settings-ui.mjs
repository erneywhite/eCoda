// Tests for the Settings helpers: update view model, update dot, start tab,
// plus the i18n keys they rely on. Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-settings-ui.mjs
import assert from 'node:assert/strict'
import { updateDot, updateView } from '../src/renderer/src/lib/update-view.ts'
import { normalizeStartTab, startEntry } from '../src/renderer/src/lib/start-tab.ts'
import { translate } from '../src/renderer/src/i18n.ts'

const K = 'settings.update.'

function st(over = {}) {
  return {
    currentVersion: '1.8.0',
    phase: 'idle',
    disabledReason: null,
    version: null,
    hasUpdate: false,
    percent: null,
    transferred: null,
    total: null,
    recommended: false,
    recommendedReason: null,
    failed: false,
    autoUpdate: true,
    installOnQuit: false,
    installAfterDownload: false,
    checkedAt: null,
    error: null,
    errorStage: null,
    ...over
  }
}

const CHECK = { action: 'check', labelKey: K + 'check' }
const seenKeys = new Set()
function view(s) {
  const vm = updateView(s)
  for (const x of [vm.line, vm.hint]) if (x) seenKeys.add(x.key)
  for (const b of [vm.primary, vm.secondary]) if (b) seenKeys.add(b.labelKey)
  return vm
}

// ---- updateView ----
{
  // null: still loading
  const vm = view(null)
  assert.deepEqual(vm.line, { key: K + 'current' })
  assert.equal(vm.busy, true)
  assert.equal(vm.primary, null)
  assert.equal(vm.secondary, null)
  assert.equal(vm.tone, 'muted')
}
{
  const dev = view(st({ phase: 'disabled', disabledReason: 'dev' }))
  assert.deepEqual(dev.hint, { key: K + 'dev' })
  assert.equal(dev.line, null)
  assert.equal(dev.primary, null)
  assert.equal(dev.secondary, null)
  assert.equal(dev.busy, false)
  const un = view(st({ phase: 'disabled', disabledReason: 'unsupported' }))
  assert.deepEqual(un.hint, { key: K + 'unsupported' })
  assert.equal(un.primary, null)
  assert.equal(un.secondary, null)
}
{
  const vm = view(st({ phase: 'idle' }))
  assert.deepEqual(vm.hint, { key: K + 'idle' })
  assert.deepEqual(vm.secondary, CHECK)
  assert.equal(vm.primary, null)
  assert.equal(vm.busy, false)
}
{
  const vm = view(st({ phase: 'checking' }))
  assert.deepEqual(vm.line, { key: K + 'checking' })
  assert.deepEqual(vm.secondary, CHECK)
  assert.equal(vm.busy, true)
}
{
  const a = view(st({ phase: 'up-to-date' }))
  assert.deepEqual(a.line, { key: K + 'upToDate' })
  assert.equal(a.hint, null)
  assert.deepEqual(a.secondary, CHECK)
  const b = view(st({ phase: 'up-to-date', checkedAt: 1700000000000 }))
  assert.deepEqual(b.hint, { key: K + 'checkedAt', vars: { at: 1700000000000 } })
}
{
  // available, auto, not failed: downloads by itself, no install button
  const vm = view(st({ phase: 'available', version: '1.9.0', hasUpdate: true }))
  assert.deepEqual(vm.line, { key: K + 'available', vars: { version: '1.9.0' } })
  assert.deepEqual(vm.hint, { key: K + 'autoWillDownload' })
  assert.equal(vm.primary, null)
  assert.deepEqual(vm.secondary, CHECK)
  assert.equal(vm.tone, 'accent')
}
{
  // available, manual
  const vm = view(st({ phase: 'available', version: '1.9.0', autoUpdate: false }))
  assert.deepEqual(vm.hint, { key: K + 'manualHint' })
  assert.deepEqual(vm.primary, { action: 'install', labelKey: K + 'updateTo' })
  assert.deepEqual(vm.secondary, CHECK)
}
{
  // available, failed + auto: never automatic again, the button stays
  const vm = view(st({ phase: 'available', version: '1.9.0', failed: true }))
  assert.deepEqual(vm.hint, { key: K + 'failedHint' })
  assert.deepEqual(vm.primary, { action: 'install', labelKey: K + 'updateTo' })
}
{
  // downloading, auto
  const vm = view(st({ phase: 'downloading', version: '1.9.0', percent: 42.4 }))
  assert.deepEqual(vm.line, { key: K + 'downloading', vars: { version: '1.9.0', percent: 42 } })
  assert.deepEqual(vm.hint, { key: K + 'downloadingAuto' })
  assert.equal(vm.progress, 42)
  assert.equal(vm.busy, true)
  assert.equal(vm.primary, null)
  assert.equal(vm.secondary, null)
  // installAfterDownload wins over auto
  const b = view(st({ phase: 'downloading', version: '1.9.0', percent: 1, installAfterDownload: true }))
  assert.deepEqual(b.hint, { key: K + 'restartAfter' })
  // manual download (auto off) also restarts after
  const c = view(st({ phase: 'downloading', version: '1.9.0', percent: 1, autoUpdate: false }))
  assert.deepEqual(c.hint, { key: K + 'restartAfter' })
  // percent clamp and round
  assert.equal(view(st({ phase: 'downloading', version: 'x', percent: 99.6 })).progress, 100)
  assert.equal(view(st({ phase: 'downloading', version: 'x', percent: -1 })).progress, 0)
  assert.equal(view(st({ phase: 'downloading', version: 'x', percent: 140 })).progress, 100)
  assert.equal(view(st({ phase: 'downloading', version: 'x', percent: null })).progress, 0)
  assert.equal(view(st({ phase: 'downloading', version: 'x', percent: 99.6 })).line.vars.percent, 100)
}
{
  // downloaded, auto: installs on quit
  const vm = view(st({ phase: 'downloaded', version: '1.9.0', installOnQuit: true }))
  assert.deepEqual(vm.line, { key: K + 'available', vars: { version: '1.9.0' } })
  assert.deepEqual(vm.hint, { key: K + 'downloadedAuto' })
  assert.deepEqual(vm.primary, { action: 'install', labelKey: K + 'installNow' })
  assert.equal(vm.secondary, null)
  // downloaded, manual
  const m = view(st({ phase: 'downloaded', version: '1.9.0', autoUpdate: false }))
  assert.deepEqual(m.hint, { key: K + 'downloadedManual' })
  // mac: staged with auto OFF still installs on quit, the hint must say so
  const mac = view(
    st({ phase: 'downloaded', version: '1.9.0', autoUpdate: false, installOnQuit: true })
  )
  assert.deepEqual(mac.hint, { key: K + 'downloadedAuto' })
  // failed wins
  const f = view(st({ phase: 'downloaded', version: '1.9.0', installOnQuit: true, failed: true }))
  assert.deepEqual(f.hint, { key: K + 'failedHint' })
  assert.deepEqual(f.primary, { action: 'install', labelKey: K + 'installNow' })
}
{
  const vm = view(st({ phase: 'installing', version: '1.9.0' }))
  assert.deepEqual(vm.line, { key: K + 'installing' })
  assert.equal(vm.busy, true)
  assert.equal(vm.primary, null)
  assert.equal(vm.secondary, null)
}
{
  // error without a version: retry only
  const a = view(st({ phase: 'error', error: 'net::ERR_INTERNET_DISCONNECTED', errorStage: 'check' }))
  assert.equal(a.line, null)
  assert.equal(a.tone, 'error')
  assert.equal(a.primary, null)
  assert.deepEqual(a.secondary, { action: 'check', labelKey: K + 'retry' })
  // error with a version: update button too
  const b = view(st({ phase: 'error', version: '1.9.0', error: 'boom', errorStage: 'download' }))
  assert.deepEqual(b.primary, { action: 'install', labelKey: K + 'updateTo' })
  assert.deepEqual(b.secondary, { action: 'check', labelKey: K + 'retry' })
  assert.equal(b.showRecommended, false)
}
{
  // recommended: shown only while an update is on the way
  const withReason = view(
    st({ phase: 'available', version: '1.9.0', recommended: true, recommendedReason: 'Fixes playback' })
  )
  assert.equal(withReason.showRecommended, true)
  assert.equal(withReason.recommendedReason, 'Fixes playback')
  const noReason = view(st({ phase: 'downloaded', version: '1.9.0', recommended: true }))
  assert.equal(noReason.showRecommended, true)
  assert.equal(noReason.recommendedReason, null)
  const dl = view(st({ phase: 'downloading', version: '1.9.0', percent: 5, recommended: true }))
  assert.equal(dl.showRecommended, true)
  for (const phase of ['idle', 'checking', 'up-to-date', 'installing', 'error']) {
    const vm = view(st({ phase, recommended: true, recommendedReason: 'x' }))
    assert.equal(vm.showRecommended, false, phase)
    assert.equal(vm.recommendedReason, null, phase)
  }
  const notRec = view(st({ phase: 'available', version: '1.9.0', recommendedReason: 'x' }))
  assert.equal(notRec.showRecommended, false)
  assert.equal(notRec.recommendedReason, null)
}

// ---- updateDot ----
assert.equal(updateDot(null), false)
assert.equal(updateDot(st()), false)
assert.equal(updateDot(st({ phase: 'available', version: '1.9.0', hasUpdate: true })), true)
assert.equal(updateDot(st({ phase: 'error', version: '1.9.0', hasUpdate: true })), true)
assert.equal(updateDot(st({ phase: 'up-to-date', hasUpdate: false })), false)

// ---- start tab ----
assert.equal(normalizeStartTab('search'), 'home')
assert.equal(normalizeStartTab(undefined), 'home')
assert.equal(normalizeStartTab(''), 'home')
assert.equal(normalizeStartTab('x'), 'home')
assert.equal(normalizeStartTab(42), 'home')
assert.equal(normalizeStartTab('home'), 'home')
assert.equal(normalizeStartTab('library'), 'library')
assert.equal(normalizeStartTab('downloaded'), 'downloaded')
assert.deepEqual(startEntry('downloaded', 'DOWNLOADED'), { kind: 'playlist', id: 'DOWNLOADED' })
assert.deepEqual(startEntry('home', 'DOWNLOADED'), { kind: 'home' })
assert.deepEqual(startEntry('library', 'DOWNLOADED'), { kind: 'library' })

// ---- i18n ----
{
  const sections = ['general', 'sound', 'downloads', 'keys', 'account', 'about']
  const updateKeys = [
    'current', 'idle', 'dev', 'unsupported', 'checking', 'upToDate', 'checkedAt', 'available',
    'recommended', 'autoWillDownload', 'manualHint', 'downloading', 'downloadingAuto',
    'restartAfter', 'downloadedAuto', 'downloadedManual', 'failedHint', 'installing', 'check',
    'retry', 'updateTo', 'installNow', 'dot'
  ]
  const keys = new Set([
    ...seenKeys,
    ...sections.map((s) => 'settings.section.' + s),
    ...updateKeys.map((k) => K + k)
  ])
  for (const k of keys) {
    const ru = translate('ru', k)
    const en = translate('en', k)
    assert.notEqual(ru, k, `ru missing ${k}`)
    // en falls back to ru, so a missing en key shows up as en === ru
    assert.notEqual(en, ru, `en missing or same as ru: ${k}`)
  }
  for (const k of [
    'settings.updates.title',
    'settings.behaviour.title',
    'settings.diag.title',
    'settings.about.openGitHub',
    'settings.updates.checkBtn',
    'settings.donate.button'
  ]) {
    assert.equal(translate('ru', k), k, `deleted key still present: ${k}`)
    assert.equal(translate('en', k), k, `deleted key still present (en): ${k}`)
  }
  // vars land in the text
  assert.match(translate('ru', K + 'downloading', { version: '1.9.0', percent: 7 }), /1\.9\.0.*7%/)
  assert.match(translate('en', K + 'updateTo', { version: '1.9.0' }), /1\.9\.0/)
}
{
  // No emoji in any settings.* string, either locale.
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../src/renderer/src/i18n.ts', import.meta.url), 'utf8')
  const settingsKeys = [...new Set([...src.matchAll(/'(settings\.[\w.]+)'\s*:/g)].map((m) => m[1]))]
  assert.ok(settingsKeys.length > 50)
  for (const k of settingsKeys) {
    for (const lang of ['ru', 'en']) {
      const v = translate(lang, k)
      assert.ok(!/\p{Extended_Pictographic}/u.test(v), `emoji in ${lang} ${k}: ${v}`)
    }
  }
}

{
  // The cache hint must read as an instruction about removing a download from
  // disk, not as a side effect that drops tracks from (YouTube) playlists.
  for (const lang of ['ru', 'en']) {
    const v = translate(lang, 'settings.cache.hint')
    assert.notEqual(v, 'settings.cache.hint')
    assert.ok(!/удаляются из плейлистов|from playlists/i.test(v), `${lang} cache hint: ${v}`)
  }
  assert.match(translate('ru', 'settings.cache.hint'), /с диска.*значок загрузки/)
  // One name for the row's download control, in the settings hint and on
  // the empty Downloaded screen alike.
  assert.match(translate('ru', 'downloaded.emptyText'), /значок загрузки/)
  assert.match(translate('en', 'settings.cache.hint'), /download icon/)
  assert.match(translate('en', 'downloaded.emptyText'), /download icon/)
  // The Downloaded subtitle reads the same on the Home tile and in the view.
  for (const lang of ['ru', 'en']) {
    assert.equal(translate(lang, 'downloaded.subtitle'), translate(lang, 'home.downloadedSub'))
  }
}

console.log('test-settings-ui: all passed')
