// Tests for src/main/update-logic.ts and src/main/settings-logic.ts.
// Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-update-logic.mjs
import assert from 'node:assert/strict'
import {
  compareVersions,
  parseRecommendation,
  tagObjectUrl,
  mayAutoInstall,
  willInstallOnQuit,
  checkFailureOutcome,
  judgeStartup,
  addAnnounced,
  shouldAnnounce,
  trayUpdateItem,
  progressShouldEmit,
  updateNotificationText
} from '../src/main/update-logic.ts'
import {
  normalizeAutoContinue,
  normalizeDefaultTab,
  normalizeReportHistory,
  readAutoContinue,
  readReportHistory
} from '../src/main/settings-logic.ts'

// compareVersions
assert.equal(compareVersions('1.10.0', '1.9.0'), 1)
assert.equal(compareVersions('1.9.0', '1.10.0'), -1)
assert.equal(compareVersions('1.8.0-beta', '1.8.0'), -1)
assert.equal(compareVersions('1.8.0', '1.8.0-beta'), 1)
assert.equal(compareVersions('1.8.0-beta.2', '1.8.0-beta.10'), -1)
assert.equal(compareVersions('v1.8.0', '1.8.0'), 0)
assert.equal(compareVersions('v1.8.1', 'v1.8.0'), 1)
assert.equal(compareVersions('2.0.0', '1.99.99'), 1)

// parseRecommendation
assert.deepEqual(parseRecommendation('recommended'), { recommended: true, reason: null })
assert.deepEqual(parseRecommendation('1.8.0\n\nRecommended: причина'), {
  recommended: true,
  reason: 'причина'
})
assert.deepEqual(parseRecommendation('recommended:'), { recommended: true, reason: null })
assert.deepEqual(parseRecommendation('recommended:   '), { recommended: true, reason: null })
assert.deepEqual(parseRecommendation('not recommended'), { recommended: false, reason: null })
assert.deepEqual(parseRecommendation('1.8.0\nsome notes'), { recommended: false, reason: null })
assert.deepEqual(parseRecommendation(null), { recommended: false, reason: null })
assert.deepEqual(parseRecommendation('title\r\n  RECOMMENDED : fixes playback\r\nmore'), {
  recommended: true,
  reason: 'fixes playback'
})
{
  const r = parseRecommendation('recommended: ' + 'x'.repeat(300))
  assert.equal(r.recommended, true)
  assert.equal(r.reason.length, 200)
}

// tagObjectUrl
assert.equal(
  tagObjectUrl({ ref: 'refs/tags/v1.8.0', object: { type: 'tag', url: 'https://api/tag/abc' } }),
  'https://api/tag/abc'
)
assert.equal(tagObjectUrl({ object: { type: 'commit', url: 'https://api/commit/abc' } }), null)
assert.equal(tagObjectUrl(null), null)
assert.equal(tagObjectUrl('garbage'), null)
assert.equal(tagObjectUrl({ message: 'Not Found' }), null)
assert.equal(tagObjectUrl([{ object: { type: 'tag', url: 'x' } }]), null)

// mayAutoInstall
assert.equal(mayAutoInstall('1.8.0', null), true)
assert.equal(mayAutoInstall('1.8.0', '1.8.0'), false)
assert.equal(mayAutoInstall('1.8.1', '1.8.0'), true)

// judgeStartup
const MIN = 60000
const NOW = 10_000_000
// Marker newer than current, old enough: the install failed.
assert.deepEqual(
  judgeStartup({ current: '1.7.0', marker: { version: '1.8.0', at: NOW - MIN }, failedVersion: null, now: NOW }),
  { failedVersion: '1.8.0', notifyFailed: '1.8.0', deleteMarker: true, installed: null }
)
// Marker newer than current, too young: keep everything.
assert.deepEqual(
  judgeStartup({ current: '1.7.0', marker: { version: '1.8.0', at: NOW - 5000 }, failedVersion: null, now: NOW }),
  { failedVersion: null, notifyFailed: null, deleteMarker: false, installed: null }
)
assert.deepEqual(
  judgeStartup({ current: '1.7.0', marker: { version: '1.8.0', at: NOW - 5000 }, failedVersion: '1.7.5', now: NOW }),
  { failedVersion: '1.7.5', notifyFailed: null, deleteMarker: false, installed: null }
)
// Custom minAgeMs.
assert.equal(
  judgeStartup({ current: '1.7.0', marker: { version: '1.8.0', at: NOW - 5000 }, failedVersion: null, now: NOW, minAgeMs: 1000 }).deleteMarker,
  true
)
// Marker equal to current: install succeeded; old failure cleared.
assert.deepEqual(
  judgeStartup({ current: '1.8.0', marker: { version: '1.8.0', at: NOW - 999999 }, failedVersion: '1.8.0', now: NOW }),
  { failedVersion: null, notifyFailed: null, deleteMarker: true, installed: '1.8.0' }
)
// Marker older than current: deleted; a newer failedVersion is kept.
assert.deepEqual(
  judgeStartup({ current: '1.8.1', marker: { version: '1.8.0', at: NOW }, failedVersion: '1.9.0', now: NOW }),
  { failedVersion: '1.9.0', notifyFailed: null, deleteMarker: true, installed: null }
)
// No marker.
assert.deepEqual(
  judgeStartup({ current: '1.8.0', marker: null, failedVersion: '1.7.9', now: NOW }),
  { failedVersion: null, notifyFailed: null, deleteMarker: false, installed: null }
)
assert.deepEqual(
  judgeStartup({ current: '1.8.0', marker: null, failedVersion: '1.9.0', now: NOW }),
  { failedVersion: '1.9.0', notifyFailed: null, deleteMarker: false, installed: null }
)
assert.deepEqual(
  judgeStartup({ current: '1.8.0', marker: null, failedVersion: null, now: NOW }),
  { failedVersion: null, notifyFailed: null, deleteMarker: false, installed: null }
)

// checkFailureOutcome
const nf = 'Cannot find latest.yml in the latest release artifacts: HttpError: 404'
const cf = (o) => checkFailureOutcome({ message: nf, manual: false, prevPhase: 'idle', macStaged: false, ...o })
assert.equal(cf({}), 'up-to-date')
assert.equal(cf({ manual: true, prevPhase: 'available' }), 'up-to-date')
assert.equal(cf({ prevPhase: 'downloaded' }), 'keep')
assert.equal(cf({ manual: true, prevPhase: 'downloaded' }), 'keep')
assert.equal(cf({ prevPhase: 'up-to-date', macStaged: true }), 'keep')
assert.equal(cf({ prevPhase: 'error', macStaged: true }), 'keep')
assert.equal(cf({ message: 'net::ERR_INTERNET_DISCONNECTED', manual: true, prevPhase: 'available' }), 'error')
assert.equal(cf({ message: 'net::ERR_INTERNET_DISCONNECTED', manual: true, prevPhase: 'downloaded' }), 'keep')
assert.equal(cf({ message: 'net::ERR_INTERNET_DISCONNECTED', manual: false, prevPhase: 'idle' }), 'keep')

// willInstallOnQuit
const base = { phase: 'downloaded', autoUpdate: true, failed: false, macStaged: false, suppressed: false }
assert.equal(willInstallOnQuit({ ...base, platform: 'win32' }), true)
assert.equal(willInstallOnQuit({ ...base, platform: 'win32', suppressed: true }), false)
assert.equal(willInstallOnQuit({ ...base, platform: 'win32', failed: true }), false)
assert.equal(willInstallOnQuit({ ...base, platform: 'win32', autoUpdate: false }), false)
assert.equal(willInstallOnQuit({ ...base, platform: 'win32', phase: 'available' }), false)
assert.equal(willInstallOnQuit({ ...base, platform: 'darwin' }), false)
assert.equal(willInstallOnQuit({ ...base, platform: 'darwin', macStaged: true }), true)
assert.equal(willInstallOnQuit({ ...base, platform: 'darwin', macStaged: true, suppressed: true }), false)
assert.equal(willInstallOnQuit({ ...base, platform: 'darwin', macStaged: true, failed: true }), true)
assert.equal(willInstallOnQuit({ ...base, platform: 'darwin', macStaged: false, failed: true }), false)

// trayUpdateItem
const tv = (phase, version = '1.8.0') => trayUpdateItem({ phase, version, installAfterDownload: false })
assert.equal(tv('disabled'), null)
assert.equal(tv('idle', null), null)
assert.equal(tv('checking', null), null)
assert.equal(tv('checking'), null)
assert.equal(tv('up-to-date', null), null)
assert.deepEqual(tv('available'), { kind: 'update', version: '1.8.0', enabled: true })
assert.deepEqual(tv('downloading'), { kind: 'downloading', version: '1.8.0', enabled: false })
assert.deepEqual(tv('downloaded'), { kind: 'install', version: '1.8.0', enabled: true })
assert.equal(tv('installing'), null)
assert.deepEqual(tv('error'), { kind: 'update', version: '1.8.0', enabled: true })
assert.equal(tv('error', null), null)

// addAnnounced / shouldAnnounce
assert.deepEqual(addAnnounced([], '1.8.0'), ['1.8.0'])
assert.deepEqual(addAnnounced(['1.7.0', '1.8.0'], '1.8.0'), ['1.8.0', '1.7.0'])
{
  const many = Array.from({ length: 25 }, (_, i) => `1.0.${i}`)
  const out = addAnnounced(many, '2.0.0')
  assert.equal(out.length, 20)
  assert.equal(out[0], '2.0.0')
  assert.equal(addAnnounced(['a', 'b', 'c'], 'd', 2).length, 2)
}
assert.equal(shouldAnnounce('1.8.0', ['1.8.0']), false)
assert.equal(shouldAnnounce('1.8.1', ['1.8.0']), true)

// progressShouldEmit
assert.equal(progressShouldEmit(null, 0, 0, 0), true)
assert.equal(progressShouldEmit(1.2, 1.8, 1000, 1100), false)
assert.equal(progressShouldEmit(1.8, 2.1, 1000, 1100), true)
assert.equal(progressShouldEmit(1.2, 1.4, 1000, 1500), true)

// updateNotificationText
{
  const a = updateNotificationText('ru', 'recommended', '1.8.0', 'Чинит звук', true)
  assert.equal(a.title, 'Рекомендуется обновить eCoda до 1.8.0')
  assert.equal(a.body, 'Чинит звук\nПоставится, когда выйдешь из eCoda.')
  const b = updateNotificationText('ru', 'recommended', '1.8.0', null, false)
  assert.equal(b.body, 'Обновить можно в «О программе» или в меню трея.')
  const c = updateNotificationText('ru', 'failed', '1.8.0', null, false)
  assert.equal(c.title, 'Обновление до 1.8.0 не установилось')
  const d = updateNotificationText('en', 'recommended', '1.8.0', null, true)
  assert.equal(d.title, 'Recommended update: eCoda 1.8.0')
  assert.equal(d.body, 'It will install when you quit eCoda.')
  const e = updateNotificationText('en', 'failed', '1.8.0', null, true)
  assert.equal(e.title, "Update to 1.8.0 didn't install")
}

// normalizeDefaultTab
assert.equal(normalizeDefaultTab('search'), 'home')
assert.equal(normalizeDefaultTab(undefined), 'home')
assert.equal(normalizeDefaultTab('downloaded'), 'downloaded')
assert.equal(normalizeDefaultTab('library'), 'library')
assert.equal(normalizeDefaultTab(42), 'home')
assert.equal(normalizeDefaultTab('home'), 'home')

// autoContinue: a config from before 1.10 (no key) reads as on; only an
// explicit false turns it off. The setter stores only a real true.
assert.equal(readAutoContinue(undefined), true)
assert.equal(readAutoContinue(null), true)
assert.equal(readAutoContinue(true), true)
assert.equal(readAutoContinue(false), false)
assert.equal(readAutoContinue({}.autoContinue), true)
assert.equal(normalizeAutoContinue(true), true)
assert.equal(normalizeAutoContinue('yes'), false)
assert.equal(normalizeAutoContinue(1), false)
assert.equal(normalizeAutoContinue(undefined), false)
assert.equal(readAutoContinue(normalizeAutoContinue(false)), false)

// reportHistory: same rules, a config from before 1.11 reads as on.
assert.equal(readReportHistory(undefined), true)
assert.equal(readReportHistory(null), true)
assert.equal(readReportHistory(true), true)
assert.equal(readReportHistory(false), false)
assert.equal(readReportHistory({}.reportHistory), true)
assert.equal(normalizeReportHistory(true), true)
assert.equal(normalizeReportHistory('true'), false)
assert.equal(normalizeReportHistory(1), false)
assert.equal(normalizeReportHistory(undefined), false)
assert.equal(readReportHistory(normalizeReportHistory(false)), false)
assert.equal(readReportHistory(normalizeReportHistory(true)), true)

console.log('test-update-logic: all passed')

// isPerMachineInstall
{
  const { isPerMachineInstall } = await import('../src/main/update-logic.ts')
  const r = String.raw
  const env = { ProgramFiles: r`C:\Program Files`, 'ProgramFiles(x86)': r`C:\Program Files (x86)`, ProgramW6432: r`C:\Program Files` }
  assert.equal(isPerMachineInstall(r`C:\Program Files\eCoda\eCoda.exe`, env, 'win32'), true)
  assert.equal(isPerMachineInstall('c:/program files/ecoda/ecoda.exe', env, 'win32'), true)
  assert.equal(isPerMachineInstall(r`C:\Program Files (x86)\eCoda\eCoda.exe`, env, 'win32'), true)
  assert.equal(isPerMachineInstall(r`C:\Users\someone\AppData\Local\Programs\eCoda\eCoda.exe`, env, 'win32'), false)
  // A sibling directory whose name merely starts the same is not inside.
  assert.equal(isPerMachineInstall(r`C:\Program FilesX\eCoda\eCoda.exe`, env, 'win32'), false)
  assert.equal(isPerMachineInstall(r`C:\Program Files\eCoda\eCoda.exe`, env, 'darwin'), false)
  assert.equal(isPerMachineInstall('', env, 'win32'), false)
  assert.equal(isPerMachineInstall(r`C:\Program Files\eCoda\eCoda.exe`, {}, 'win32'), false)
  console.log('isPerMachineInstall: ok')
}
