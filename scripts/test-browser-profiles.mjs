// Tests for src/main/browser-profiles.ts (profile listing for Firefox-family
// and Chromium browsers, status decision, log labels) and the state flow in
// src/main/profiles.ts with its Electron-bound neighbour (auth.ts) stubbed.
// Synthetic temp dirs, ini and JSON only: no real paths, names or emails.
// Node 23.6+ loads the .ts files directly.
// Run: node scripts/test-browser-profiles.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  decideProfileStatus,
  describeBrowserSpec,
  enumerateChromiumProfiles,
  browserSpec,
  enumerateFirefoxProfiles,
  enumerateProfiles,
  FIREFOX_GROUP_READ_SCRIPT,
  firefoxFolderLabel,
  firefoxGroupDbs,
  profileSourceFor,
  profileSpec,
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
    const stray = join(profiles, 'dddd4444.stray') // not in the ini: a leftover, hidden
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

    // Firefox profile manager: profiles.ini lists one profile with a
    // StoreID; the group database (rows passed in, as profiles.ts reads
    // them with Python) has every profile with the name the user sees.
    // Paths there are relative, with backslashes on Windows. A leftover
    // folder of an older install with the same suffix as the real profile
    // is in neither and stays hidden.
    {
      const pmRoot = join(tmp, 'PM', 'Firefox')
      const pmp = join(pmRoot, 'Profiles')
      touch(join(pmp, 'aaaa0001.default-release', 'cookies.sqlite'), 4_000)
      touch(join(pmp, 'bbbb0002.Profile 1', 'cookies.sqlite'), 3_000)
      touch(join(pmp, 'cccc0003.Profile 2', 'cookies.sqlite'), 2_000)
      touch(join(pmp, 'dddd0004.default-release', 'cookies.sqlite'), 1_000) // leftover
      mkdirSync(join(pmp, 'eeee0005.nocookies'), { recursive: true })
      writeFileSync(
        join(pmRoot, 'profiles.ini'),
        [
          '[Profile0]',
          'Name=default-release',
          'IsRelative=1',
          'Path=Profiles/aaaa0001.default-release',
          'StoreID=ab12cd34',
          '',
          '[Install1234]',
          'Default=Profiles/aaaa0001.default-release',
          ''
        ].join('\n')
      )
      const roots = [{ iniDir: pmRoot, profilesDir: pmp }]
      const dbs = firefoxGroupDbs(roots, nodeProfileFs)
      assert.deepEqual(dbs, [join(pmRoot, 'Profile Groups', 'ab12cd34.sqlite')])
      const groups = new Map([
        [
          dbs[0],
          [
            { path: 'Profiles\\aaaa0001.default-release', name: 'Main' },
            { path: 'Profiles\\bbbb0002.Profile 1', name: 'Streaming' },
            { path: 'Profiles/cccc0003.Profile 2', name: 'Spare' },
            { path: 'Profiles\\eeee0005.nocookies', name: 'Empty' }
          ]
        ]
      ])
      const named = enumerateFirefoxProfiles(roots, nodeProfileFs, true, groups)
      assert.deepEqual(
        named.map((p) => [p.name, p.id, p.isDefault]),
        [
          ['Main', resolve(pmp, 'aaaa0001.default-release'), true],
          ['Spare', resolve(pmp, 'cccc0003.Profile 2'), false],
          ['Streaming', resolve(pmp, 'bbbb0002.Profile 1'), false]
        ]
      )
      // Group database unreadable: ini Name / folder labels, and unlisted
      // folders kept (a real profile must not vanish). The leftover then
      // shares the real profile's label: both get their folder name.
      const fallback = enumerateFirefoxProfiles(roots, nodeProfileFs, true, new Map([[dbs[0], null]]))
      assert.deepEqual(
        fallback.map((p) => p.name),
        ['default-release (aaaa0001.default-release)', 'default-release (dddd0004.default-release)', 'Profile 1', 'Profile 2']
      )
      assert.deepEqual(
        enumerateFirefoxProfiles(roots, nodeProfileFs, true).map((p) => p.name).length,
        4
      )
      // A malformed StoreID is never turned into a path.
      writeFileSync(join(pmRoot, 'profiles.ini'), '[Profile0]\nPath=Profiles/aaaa0001.default-release\nStoreID=../x\n')
      assert.deepEqual(firefoxGroupDbs(roots, nodeProfileFs), [])
      // No StoreID, ini present: only the ini's profiles.
      assert.deepEqual(
        enumerateFirefoxProfiles(roots, nodeProfileFs, true).map((p) => p.name),
        ['default-release']
      )
    }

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
    touch(join(root, 'Profile 2', 'Cookies'), 1_500) // not in Local State: a deleted profile, hidden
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
        ['Profile 1', 'Work', 'someone@example.test', false, 3_000_000]
      ]
    )

    // Corrupt Local State: directory scan only.
    const root2 = join(tmp, 'Edge', 'User Data')
    touch(join(root2, 'Default', 'Network', 'Cookies'), 1_000)
    writeFileSync(join(root2, 'Local State'), '{not json')
    assert.deepEqual(enumerateChromiumProfiles(root2, nodeProfileFs).map((p) => p.name), ['Default'])
    // Local State without any profile in info_cache: directory scan too.
    writeFileSync(join(root2, 'Local State'), '{"profile":{"info_cache":{}}}')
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

  // ---- Profile source and yt-dlp spec (the code auth.ts runs)
  {
    const ff = { id: 'firefox', profileRoot: join(tmp, 'Spec', 'Mozilla', 'Firefox', 'Profiles'), kind: 'native' }
    const fork = { id: 'librewolf', profileRoot: join(tmp, 'Spec', 'librewolf', 'Profiles'), kind: 'firefox-fork' }
    const chrome = { id: 'chrome', profileRoot: join(tmp, 'Spec', 'Chrome', 'User Data'), kind: 'native' }
    const safari = { id: 'safari', profileRoot: join(tmp, 'Spec', 'Safari'), kind: 'native' }
    const opera = { id: 'opera', profileRoot: join(tmp, 'Spec', 'Opera'), kind: 'native' }

    // Sources
    assert.deepEqual(profileSourceFor(ff, { isWin: false, localAppData: '' }), {
      family: 'firefox',
      roots: [{ iniDir: dirname(ff.profileRoot), profilesDir: ff.profileRoot }]
    })
    const store = profileSourceFor(ff, { isWin: true, localAppData: join(tmp, 'LAD') })
    assert.equal(store.roots.length, 2)
    assert.equal(
      store.roots[1].profilesDir,
      join(tmp, 'LAD', 'Packages', 'Mozilla.Firefox_n80bbvh6b1yt2', 'LocalCache', 'Roaming', 'Mozilla', 'Firefox', 'Profiles')
    )
    assert.equal(store.roots[1].iniDir, dirname(store.roots[1].profilesDir))
    // The Store root is Firefox-only.
    assert.equal(profileSourceFor(fork, { isWin: true, localAppData: join(tmp, 'LAD') }).roots.length, 1)
    assert.deepEqual(profileSourceFor(chrome, { isWin: true, localAppData: '' }), { family: 'chromium', root: chrome.profileRoot })
    assert.equal(profileSourceFor(safari, { isWin: false, localAppData: '' }), null)
    assert.equal(profileSourceFor(opera, { isWin: true, localAppData: '' }), null)
    assert.equal(profileSourceFor({ ...chrome, profileRoot: '' }, { isWin: true, localAppData: '' }), null)

    // Specs for one profile
    const ffDir = join(ff.profileRoot, 'aaaa.Work [old]')
    assert.equal(profileSpec(ff, ffDir), `firefox:${globEscapePath(ffDir)}`)
    assert.ok(profileSpec(ff, ffDir).includes('[[]old]'))
    assert.equal(profileSpec(fork, ffDir), `firefox:${globEscapePath(ffDir)}`)
    assert.equal(profileSpec(ff, 'relative.dir'), null)
    assert.equal(profileSpec(chrome, 'Profile 1'), `chrome:${join(chrome.profileRoot, 'Profile 1')}`)
    for (const bad of ['..', '.', 'a/b', 'a\\b', 'C:x', '']) assert.equal(profileSpec(chrome, bad), null, bad)
    assert.equal(profileSpec(safari, 'Default'), null)
    assert.equal(profileSpec(opera, 'Default'), null)

    // Without a usable profile: the old behaviour.
    const newest = (dir) => join(dir, 'zzzz.newest [x]')
    assert.equal(browserSpec(ff, null, newest), 'firefox')
    assert.equal(browserSpec(chrome, null, newest), 'chrome')
    assert.equal(browserSpec(chrome, '../x', newest), 'chrome')
    assert.equal(browserSpec(ff, 'not absolute', newest), 'firefox')
    assert.equal(browserSpec(fork, null, newest), `firefox:${globEscapePath(newest(fork.profileRoot))}`)
    assert.equal(browserSpec(fork, null, () => null), null)
    assert.equal(browserSpec(safari, 'x', newest), 'safari')
    assert.equal(browserSpec(chrome, 'Default', newest), `chrome:${join(chrome.profileRoot, 'Default')}`)

    // End to end: enumerate → id → spec → the daemon's spec parser →
    // yt-dlp's own cookie lookup (bundled zipapp) finds exactly the listed
    // profile's database, never its neighbour.
    touch(join(ff.profileRoot, 'aaaa.Work [old]', 'cookies.sqlite'), 1_000)
    touch(join(ff.profileRoot, 'bbbb.Профиль 1', 'cookies.sqlite'), 3_000)
    touch(join(ff.profileRoot, 'cccc.Work o', 'cookies.sqlite'), 5_000) // decoy for the bracket
    touch(join(chrome.profileRoot, 'Default', 'Network', 'Cookies'), 2_000)
    touch(join(chrome.profileRoot, 'Profile 1', 'Network', 'Cookies'), 1_000)
    writeFileSync(
      join(chrome.profileRoot, 'Local State'),
      JSON.stringify({ profile: { info_cache: { Default: { name: 'A' }, 'Profile 1': { name: 'B' } } } })
    )
    const ffList = enumerateProfiles(profileSourceFor(ff, { isWin: false, localAppData: '' }), nodeProfileFs, true)
    const chList = enumerateProfiles(profileSourceFor(chrome, { isWin: false, localAppData: '' }), nodeProfileFs, true)
    const cases = [
      ...ffList.map((p) => ({ family: 'firefox', spec: profileSpec(ff, p.id), want: join(p.id, 'cookies.sqlite') })),
      ...chList.map((p) => ({
        family: 'chromium',
        spec: profileSpec(chrome, p.id),
        want: join(chrome.profileRoot, p.id, 'Network', 'Cookies')
      }))
    ]
    assert.equal(cases.length, 5)
    const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
    const pythonCandidates = [
      join(repo, 'resources', 'python-win', 'python.exe'),
      join(repo, 'resources', 'python-mac', 'bin', 'python3')
    ]
    const python = pythonCandidates.find((p) => existsSync(p))
    const zipapp = join(repo, 'resources', 'yt-dlp')
    if (!python || !existsSync(zipapp)) {
      console.log('browser-profiles: bundled Python or yt-dlp missing, yt-dlp lookup check skipped')
    } else {
      const r = spawnSync(
        python,
        ['-I', join(repo, 'scripts', 'fixtures', 'spec-probe.py'), zipapp, JSON.stringify(cases.map((c) => c.spec))],
        { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeout: 60_000 }
      )
      assert.equal(r.status, 0, r.stderr)
      const found = JSON.parse(r.stdout)
      const norm = (p) => resolve(p).toLowerCase()
      cases.forEach((c, i) => {
        assert.deepEqual(found[i].map(norm), [norm(c.want)], `${c.family} ${describeBrowserSpec(c.spec)}`)
      })

      // The profile-group reader main runs with the bundled Python reads a
      // database Firefox holds open with its rows still in the WAL, and
      // reports an unreadable one as null.
      const gdir = join(tmp, 'GroupDb')
      mkdirSync(gdir, { recursive: true })
      const g = spawnSync(
        python,
        ['-I', join(repo, 'scripts', 'fixtures', 'group-db-probe.py'), FIREFOX_GROUP_READ_SCRIPT, gdir],
        { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeout: 60_000 }
      )
      assert.equal(g.status, 0, g.stderr)
      const rows = JSON.parse(g.stdout)
      assert.deepEqual(rows[join(gdir, 'Profile Groups', 'ab12.sqlite')], [
        { path: 'Profiles\\aaaa.default-release', name: 'Main' },
        { path: 'Profiles\\bbbb.Профиль 1', name: 'Второй [x]' }
      ])
      assert.equal(rows[join(gdir, 'Profile Groups', 'none.sqlite')], null)
    }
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

    // Profile-manager names: profiles.ts reads the group database the ini
    // names through the reader hook (bundled Python in the app) and labels
    // the profiles with it; a failing reader falls back to folder labels.
    {
      const gRoot = join(tmp, 'Groups', 'Firefox')
      touch(join(gRoot, 'Profiles', 'gggg.default-release', 'cookies.sqlite'), 1_000)
      touch(join(gRoot, 'Profiles', 'hhhh.Profile 1', 'cookies.sqlite'), 2_000)
      writeFileSync(
        join(gRoot, 'profiles.ini'),
        '[Profile0]\nName=default-release\nPath=Profiles/gggg.default-release\nStoreID=00ff\n'
      )
      h.browser = 'firefox'
      h.saved = null
      h.source = { family: 'firefox', roots: [{ iniDir: gRoot, profilesDir: join(gRoot, 'Profiles') }] }
      const asked = []
      pr.setProfileGroupReader(async (dbs) => {
        asked.push(...dbs)
        return {
          [dbs[0]]: [
            { path: 'Profiles\\gggg.default-release', name: 'Mine' },
            { path: 'Profiles\\hhhh.Profile 1', name: 'Stream' }
          ]
        }
      })
      let st = await pr.listProfiles('firefox')
      assert.deepEqual(asked, [join(gRoot, 'Profile Groups', '00ff.sqlite')])
      assert.deepEqual(st.profiles.map((p) => p.name).sort(), ['Mine', 'Stream'])
      pr.setProfileGroupReader(async () => {
        throw new Error('python missing')
      })
      st = await pr.listProfiles('firefox')
      assert.deepEqual(st.profiles.map((p) => p.name).sort(), ['Profile 1', 'default-release'])

      // Startup with a saved choice does not wait for the group read: the
      // saved folder is applied at once, the names follow in the background.
      // An orphan folder (in neither the ini nor the group db) is in the
      // provisional list only.
      touch(join(gRoot, 'Profiles', 'iiii.orphan', 'cookies.sqlite'), 500)
      const gggg = resolve(join(gRoot, 'Profiles', 'gggg.default-release'))
      h.saved = { browser: 'firefox', id: gggg, name: 'Mine' }
      let releaseGroups
      const groupsGate = new Promise((r) => (releaseGroups = r))
      let groupReads = 0
      pr.setProfileGroupReader(async (dbs) => {
        groupReads++
        await groupsGate
        return {
          [dbs[0]]: [
            { path: 'Profiles\\gggg.default-release', name: 'Mine' },
            { path: 'Profiles\\hhhh.Profile 1', name: 'Stream' }
          ]
        }
      })
      await pr.resolveProfile('startup')
      st = pr.getProfileState()
      assert.equal(groupReads, 0)
      assert.equal(st.activeId, gggg)
      assert.equal(st.selectedName, 'Mine')
      assert.equal(st.profiles.length, 3)
      assert.deepEqual(ap.getActiveProfile(), { browser: 'firefox', id: gggg })
      releaseGroups()
      await pr.withProfileLock(async () => undefined)
      st = pr.getProfileState()
      assert.equal(groupReads, 1)
      assert.equal(st.activeId, gggg)
      assert.deepEqual(st.profiles.map((p) => p.name).sort(), ['Mine', 'Stream'])
      assert.equal(st.status, 'chosen')
      rmSync(join(gRoot, 'Profiles', 'iiii.orphan'), { recursive: true, force: true })
      h.saved = null
      pr.setProfileGroupReader(async () => ({}))
    }

    // Every state push is a copy.
    assert.ok(states.length >= 6)
    states[0].profiles.length = 0
    assert.notEqual(pr.getProfileState(), states.at(-1))
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log('ok')
