// Tests for src/main/browser-profiles.ts (profile listing for Firefox-family
// and Chromium browsers, status decision, log labels) and the state flow in
// src/main/profiles.ts with its Electron-bound neighbour (auth.ts) stubbed.
// Synthetic temp dirs, ini and JSON only: no real paths, names or emails.
// Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-browser-profiles.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  decideProfileStatus,
  describeBrowserSpec,
  enumerateChromiumProfiles,
  enumerateFirefoxProfiles,
  firefoxFolderLabel,
  getActiveProfile,
  globEscapePath,
  isChromiumProfileDir,
  nodeProfileFs,
  parseIni,
  parseLocalState,
  profileLogLabel,
  scrubHome,
  storeActiveProfile
} from '../src/main/browser-profiles.ts'

const tmp = mkdtempSync(join(tmpdir(), 'ecoda-profiles-'))
const touch = (p, sec) => {
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, '')
  if (sec !== undefined) utimesSync(p, sec, sec)
}

try {
  // ---- parseIni / labels
  {
    const ini = parseIni('\uFEFF[General]\r\nStartWithLastProfile=1\n; comment\n[Profile0]\nName = main \nPath=Profiles/x.y\n\nbad line\n')
    assert.deepEqual(ini, [
      { name: 'General', values: { StartWithLastProfile: '1' } },
      { name: 'Profile0', values: { Name: 'main', Path: 'Profiles/x.y' } }
    ])
    assert.equal(firefoxFolderLabel('Ge1Q4wMz.Профиль 1'), 'Профиль 1')
    assert.equal(firefoxFolderLabel('abcd1234.default-release'), 'default-release')
    assert.equal(firefoxFolderLabel('plainfolder'), 'plainfolder')
    assert.equal(firefoxFolderLabel('trailingdot.'), 'trailingdot.')
  }

  // ---- Firefox family
  {
    const root = join(tmp, 'Mozilla', 'Firefox')
    const profiles = join(root, 'Profiles')
    const main = join(profiles, 'aaaa1111.default-release')
    const stream = join(profiles, 'bbbb2222.Профиль 1')
    const empty = join(profiles, 'cccc3333.default') // no cookies db: hidden
    const stray = join(profiles, 'dddd4444.stray') // not in the ini
    const outside = join(tmp, 'elsewhere', 'eeee5555.custom') // absolute path in the ini
    touch(join(main, 'cookies.sqlite'), 1_000)
    touch(join(main, 'cookies.sqlite-wal'), 5_000) // WAL is newer: that is "last used"
    touch(join(stream, 'cookies.sqlite'), 2_000)
    mkdirSync(empty, { recursive: true })
    touch(join(stray, 'cookies.sqlite'), 3_000)
    touch(join(outside, 'cookies.sqlite'), 4_000)
    writeFileSync(
      join(root, 'profiles.ini'),
      [
        '[Install308046B0AF4A39CB]',
        'Default=Profiles/aaaa1111.default-release',
        'Locked=1',
        '',
        '[Profile0]',
        'Name=default-release',
        'IsRelative=1',
        'Path=Profiles/aaaa1111.default-release',
        '',
        '[Profile1]',
        'Name=Профиль 1',
        'IsRelative=1',
        'Path=Profiles/bbbb2222.Профиль 1',
        'Default=1',
        '',
        '[Profile2]',
        'Name=default',
        'IsRelative=1',
        'Path=Profiles/cccc3333.default',
        '',
        '[Profile3]',
        'Name=Custom place',
        'IsRelative=0',
        `Path=${outside}`,
        '',
        '[General]',
        'Version=2'
      ].join('\r\n')
    )
    const list = enumerateFirefoxProfiles([{ iniDir: root, profilesDir: profiles }], nodeProfileFs, true)
    // Default first; the rest by name (locale order, so compared by lastUsed
    // here to stay independent of the machine's locale).
    assert.equal(list[0].isDefault, true)
    assert.deepEqual(
      [list[0], ...list.slice(1).sort((a, b) => b.lastUsed - a.lastUsed)].map((p) => [
        p.name,
        p.id,
        p.isDefault,
        p.email,
        p.lastUsed
      ]),
      [
        // Install default first (beats the legacy Default=1 on another one)
        ['default-release', resolve(main), true, null, 5_000_000],
        ['Custom place', resolve(outside), false, null, 4_000_000],
        ['stray', resolve(stray), false, null, 3_000_000],
        ['Профиль 1', resolve(stream), false, null, 2_000_000]
      ]
    )

    // No [Install…] section: the legacy Default=1 marks the default. The
    // same folder listed twice (other case) appears once.
    const legacyRoot = join(tmp, 'Legacy')
    const lp = join(legacyRoot, 'Profiles')
    touch(join(lp, 'ffff6666.one', 'cookies.sqlite'), 1_000)
    touch(join(lp, 'gggg7777.two', 'cookies.sqlite'), 1_000)
    writeFileSync(
      join(legacyRoot, 'profiles.ini'),
      '[Profile0]\nPath=Profiles/ffff6666.one\n[Profile1]\nName=Second\nPath=Profiles/gggg7777.two\nDefault=1\n[Profile2]\nPath=PROFILES/FFFF6666.ONE\n'
    )
    const legacy = enumerateFirefoxProfiles([{ iniDir: legacyRoot, profilesDir: lp }], nodeProfileFs, true)
    assert.deepEqual(
      legacy.map((p) => [p.name, p.isDefault]),
      [
        ['Second', true],
        ['one', false]
      ]
    )

    // No profiles.ini at all: folders with a cookies db still count.
    const bare = join(tmp, 'Bare')
    touch(join(bare, 'Profiles', 'hhhh8888.solo', 'cookies.sqlite'), 1_000)
    const solo = enumerateFirefoxProfiles(
      [{ iniDir: bare, profilesDir: join(bare, 'Profiles') }],
      nodeProfileFs,
      true
    )
    assert.deepEqual(solo.map((p) => p.name), ['solo'])

    // Missing install: empty list, no throw.
    assert.deepEqual(
      enumerateFirefoxProfiles([{ iniDir: join(tmp, 'nope'), profilesDir: join(tmp, 'nope', 'P') }], nodeProfileFs, true),
      []
    )
  }

  // ---- Chromium family
  {
    const root = join(tmp, 'Chrome', 'User Data')
    touch(join(root, 'Default', 'Network', 'Cookies'), 1_000)
    touch(join(root, 'Profile 1', 'Network', 'Cookies'), 2_000)
    touch(join(root, 'Profile 1', 'Cookies'), 3_000) // older layout too: newest wins
    touch(join(root, 'Profile 2', 'Cookies'), 1_500) // not in Local State
    mkdirSync(join(root, 'Profile 3'), { recursive: true }) // no cookies: hidden
    touch(join(root, 'System Profile', 'Network', 'Cookies'), 1_000) // skipped
    touch(join(root, 'Guest Profile', 'Network', 'Cookies'), 1_000) // skipped
    mkdirSync(join(root, 'ShaderCache'), { recursive: true })
    writeFileSync(
      join(root, 'Local State'),
      JSON.stringify({
        profile: {
          info_cache: {
            Default: { name: 'Person 1', user_name: '' },
            'Profile 1': { name: 'Work', user_name: 'someone@example.test' },
            'Profile 3': { name: 'Empty' },
            '../escape': { name: 'Bad' }
          }
        }
      })
    )
    const list = enumerateChromiumProfiles(root, nodeProfileFs)
    assert.deepEqual(
      list.map((p) => [p.id, p.name, p.email, p.isDefault, p.lastUsed]),
      [
        ['Default', 'Person 1', null, true, 1_000_000],
        ['Profile 2', 'Profile 2', null, false, 1_500_000],
        ['Profile 1', 'Work', 'someone@example.test', false, 3_000_000]
      ]
    )

    // Corrupt Local State: directory scan only.
    const root2 = join(tmp, 'Edge', 'User Data')
    touch(join(root2, 'Default', 'Network', 'Cookies'), 1_000)
    writeFileSync(join(root2, 'Local State'), '{not json')
    assert.deepEqual(enumerateChromiumProfiles(root2, nodeProfileFs).map((p) => p.name), ['Default'])
    assert.deepEqual(parseLocalState(null), {})
    assert.deepEqual(parseLocalState('{"profile":{"info_cache":[1]}}'), {})

    for (const ok of ['Default', 'Profile 1', 'Профиль']) assert.ok(isChromiumProfileDir(ok), ok)
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'C:x', 'x\0', 5, null]) assert.ok(!isChromiumProfileDir(bad), String(bad))
  }

  // ---- Status decision
  {
    const p = (id, name = id) => ({ id, name, email: null, lastUsed: null, isDefault: false })
    const A = p('/x/A', 'A')
    const B = p('/x/B', 'B')
    const decide = (o) => decideProfileStatus({ caseInsensitive: false, ...o })

    assert.deepEqual(decide({ supported: false, profiles: [A], saved: null }), {
      status: 'unsupported',
      activeId: null,
      save: null
    })
    // One profile, nothing saved: used and saved silently.
    assert.deepEqual(decide({ supported: true, profiles: [A], saved: null }), {
      status: 'single',
      activeId: '/x/A',
      save: A
    })
    // Several, nothing saved: ask; meanwhile yt-dlp's default.
    assert.deepEqual(decide({ supported: true, profiles: [A, B], saved: null }), {
      status: 'needs-choice',
      activeId: null,
      save: null
    })
    // Saved one present.
    assert.deepEqual(decide({ supported: true, profiles: [A, B], saved: { id: '/x/B', name: 'B' } }), {
      status: 'chosen',
      activeId: '/x/B',
      save: null
    })
    // Saved one present under a new label: label refreshed.
    assert.equal(
      decide({ supported: true, profiles: [A, B], saved: { id: '/x/B', name: 'old' } }).save,
      B
    )
    // Saved one present and it is the only one.
    assert.equal(decide({ supported: true, profiles: [A], saved: { id: '/x/A', name: 'A' } }).status, 'single')
    // Saved one gone: missing, never silent, even with one other left.
    assert.deepEqual(decide({ supported: true, profiles: [B], saved: { id: '/x/A', name: 'A' } }), {
      status: 'missing',
      activeId: null,
      save: null
    })
    assert.equal(decide({ supported: true, profiles: [], saved: { id: '/x/A', name: 'A' } }).status, 'missing')
    // Nothing usable and nothing saved.
    assert.equal(decide({ supported: true, profiles: [], saved: null }).status, 'unsupported')
    // Case-insensitive file systems.
    assert.equal(
      decideProfileStatus({ supported: true, profiles: [A, B], saved: { id: '/X/a', name: 'A' }, caseInsensitive: true })
        .activeId,
      '/x/A'
    )
    assert.equal(
      decideProfileStatus({ supported: true, profiles: [A, B], saved: { id: '/X/a', name: 'A' }, caseInsensitive: false })
        .status,
      'missing'
    )
  }

  // ---- Log labels never carry the full path
  {
    const full = join(tmp, 'Users', 'someone', 'Profiles', 'aaaa1111.default-release')
    assert.equal(profileLogLabel(full), 'aaaa1111.default-release')
    assert.equal(profileLogLabel('Profile 1'), 'Profile 1')
    assert.equal(profileLogLabel(null), 'default')
    assert.equal(describeBrowserSpec(`firefox:${full}`), 'firefox:aaaa1111.default-release')
    assert.equal(describeBrowserSpec('chrome'), 'chrome')
    assert.equal(describeBrowserSpec(`chrome:${join(tmp, 'User Data', 'Profile 2')}`), 'chrome:Profile 2')
    assert.equal(scrubHome('in C:\\Users\\Someone\\x and c:\\users\\someone\\y', 'C:\\Users\\Someone').includes('omeone'), process.platform === 'linux')
    assert.equal(scrubHome('nothing', ''), 'nothing')
    // yt-dlp's Firefox error uses repr() of the path: doubled backslashes.
    const win = 'C:\\Users\\Someone'
    const reprMsg = "could not find firefox cookies database in 'C:\\\\Users\\\\Someone\\\\AppData\\\\Roaming\\\\x'"
    assert.equal(scrubHome(reprMsg, win, 'win32'), "could not find firefox cookies database in '~\\\\AppData\\\\Roaming\\\\x'")
    assert.equal(scrubHome('"C:/Users/someone/AppData" and c:\\users\\SOMEONE', win, 'win32'), '"~/AppData" and ~')
    assert.equal(scrubHome("in '/home/someone/.mozilla' and //home//someone/x", '/home/someone', 'linux'), "in '~/.mozilla' and ~/x")
    assert.equal(scrubHome('/Home/Someone/x', '/home/someone', 'linux'), '/Home/Someone/x')
    assert.equal(scrubHome('/Users/Someone/x', '/Users/someone', 'darwin'), '~/x')
    assert.equal(scrubHome('x', '\\'), 'x')
    // Glob-escaped Firefox paths for yt-dlp, shown plain in logs.
    assert.equal(globEscapePath('C:\\P\\eeee.Work [old]'), 'C:\\P\\eeee.Work [[]old]')
    assert.equal(globEscapePath('/p/a*b?c'), '/p/a[*]b[?]c')
    assert.equal(globEscapePath('/p/plain.default'), '/p/plain.default')
    assert.equal(describeBrowserSpec(`firefox:${globEscapePath(join(tmp, 'eeee.Work [old] *'))}`), 'firefox:eeee.Work [old] *')
  }

  // ---- Active profile holder
  {
    assert.equal(getActiveProfile(), null)
    assert.equal(storeActiveProfile(null), false)
    assert.equal(storeActiveProfile({ browser: 'firefox', id: '/x/A' }, false), true)
    assert.equal(storeActiveProfile({ browser: 'firefox', id: '/x/A' }, false), false)
    assert.equal(storeActiveProfile({ browser: 'firefox', id: '/X/a' }, true), false)
    assert.equal(storeActiveProfile({ browser: 'waterfox', id: '/X/a' }, true), true)
    assert.equal(storeActiveProfile(null), true)
  }

  // ---- profiles.ts flow (auth.ts stubbed; listing from the temp dirs)
  {
    const ffRoot = join(tmp, 'Flow', 'Firefox')
    const prof = (n) => join(ffRoot, 'Profiles', n)
    touch(join(prof('aaaa.one'), 'cookies.sqlite'), 1_000)
    const h = {
      browser: 'firefox',
      saved: null,
      writes: [],
      source: { family: 'firefox', roots: [{ iniDir: ffRoot, profilesDir: join(ffRoot, 'Profiles') }] }
    }
    globalThis.__prof = h
    register('./fixtures/profiles-loader.mjs', import.meta.url)
    const pr = await import('../src/main/profiles.ts')
    const ap = await import('../src/main/browser-profiles.ts')
    const states = []
    pr.onProfileState((s) => states.push(s))

    // Single profile: used and saved without asking.
    let r = await pr.resolveProfile('startup')
    let s = pr.getProfileState()
    assert.equal(s.status, 'single')
    assert.equal(s.activeId, resolve(prof('aaaa.one')))
    assert.equal(r.changed, true)
    assert.deepEqual(h.saved, { browser: 'firefox', id: resolve(prof('aaaa.one')), name: 'one' })
    assert.deepEqual(ap.getActiveProfile(), { browser: 'firefox', id: resolve(prof('aaaa.one')) })

    // A second profile appears: the saved choice stays (chosen).
    touch(join(prof('bbbb.two'), 'cookies.sqlite'), 2_000)
    r = await pr.resolveProfile('refresh')
    s = pr.getProfileState()
    assert.equal(s.status, 'chosen')
    assert.equal(r.changed, false)
    assert.equal(s.profiles.length, 2)

    // User picks the other one.
    const two = s.profiles.find((p) => p.name === 'two')
    r = await pr.withProfileLock(() => pr.commitProfileChoice('firefox', two, s.profiles))
    assert.equal(r.changed, true)
    assert.equal(h.saved.id, two.id)
    assert.equal(pr.getProfileState().status, 'chosen')

    // It disappears: missing, yt-dlp back on its default, choice kept.
    rmSync(prof('bbbb.two'), { recursive: true })
    r = await pr.resolveProfile('startup')
    s = pr.getProfileState()
    assert.equal(s.status, 'missing')
    assert.equal(s.activeId, null)
    assert.equal(s.selectedName, 'two')
    assert.equal(ap.getActiveProfile(), null)
    assert.equal(r.changed, true)
    assert.equal(h.saved.id, two.id)

    // The fallback's cookies could not be read: the session keeps the
    // profile it came from; status and list stay as decided.
    const prevActive = { browser: 'firefox', id: two.id }
    await pr.withProfileLock(async () => pr.restoreActiveProfile(prevActive))
    s = pr.getProfileState()
    assert.equal(s.status, 'missing')
    assert.equal(s.activeId, two.id)
    assert.deepEqual(ap.getActiveProfile(), prevActive)
    await pr.withProfileLock(async () => pr.restoreActiveProfile(null))
    assert.equal(pr.getProfileState().activeId, null)
    assert.equal(ap.getActiveProfile(), null)

    // A saved choice for another browser is dropped.
    h.saved = { browser: 'chrome', id: 'Profile 1', name: 'x' }
    await pr.resolveProfile('connect')
    assert.equal(pr.getProfileState().status, 'single')
    assert.equal(h.saved.browser, 'firefox')

    // Preview does not save or apply.
    h.saved = null
    const before = ap.getActiveProfile()
    touch(join(prof('cccc.three'), 'cookies.sqlite'), 3_000)
    const d = await pr.previewProfile('firefox')
    assert.equal(d.status, 'needs-choice')
    assert.equal(h.saved, null)
    assert.deepEqual(ap.getActiveProfile(), before)

    // Browser without profiles.
    h.source = null
    await pr.resolveProfile('refresh')
    assert.equal(pr.getProfileState().status, 'unsupported')
    assert.equal(ap.getActiveProfile(), null)

    // Disconnect.
    h.browser = null
    h.saved = { browser: 'firefox', id: 'late write', name: '' }
    await pr.resetProfilesForDisconnect()
    assert.equal(pr.getProfileState().status, 'not-connected')
    assert.equal(h.saved, null)

    // Disconnect while a switch holds the lock: the forced reset does not
    // wait, and the locked reset queued behind the switch clears its late
    // write.
    h.browser = 'firefox'
    await pr.resolveProfile('connect')
    let releaseSwitch
    const switchRun = pr.withProfileLock(
      () =>
        new Promise((res) => {
          releaseSwitch = res
        })
    )
    h.browser = null
    const locked = pr.resetProfilesForDisconnect()
    await pr.forceProfilesDisconnected()
    assert.equal(pr.getProfileState().status, 'not-connected')
    assert.equal(ap.getActiveProfile(), null)
    h.saved = { browser: 'firefox', id: 'late write', name: '' }
    releaseSwitch()
    await switchRun
    await locked
    assert.equal(h.saved, null)

    // Every state push is a copy.
    assert.ok(states.length >= 6)
    states[0].profiles.length = 0
    assert.notEqual(pr.getProfileState(), states.at(-1))
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log('ok')
