// Tests for src/main/cookie-file.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-cookie-file.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  deleteCookieFile,
  filterCookieText,
  isYouTubeAuthDomain,
  parseNetscapeLine,
  promoteCookieDump,
  readYouTubeCookies,
  removeStaleCookieDumps,
  sanitizeCookieFile,
  scratchDumpPath
} from '../src/main/cookie-file.ts'

// Domain matching: exact host or subdomain only.
for (const d of ['.youtube.com', 'youtube.com', 'music.youtube.com', '.google.com', 'accounts.google.com', '.YouTube.com'])
  assert.equal(isYouTubeAuthDomain(d), true, d)
for (const d of ['notgoogle.com', '.google.com.evil.example', 'youtube.com.example', '.github.com', 'google.lv', ''])
  assert.equal(isYouTubeAuthDomain(d), false, d)

// Line parsing.
assert.equal(parseNetscapeLine('# Netscape HTTP Cookie File'), null)
assert.equal(parseNetscapeLine(''), null)
assert.equal(parseNetscapeLine('too\tfew\tfields'), null)
const httpOnly = parseNetscapeLine('#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\tabc\r')
assert.deepEqual(httpOnly, {
  domain: '.youtube.com',
  httpOnly: true,
  path: '/',
  secure: true,
  expires: 1893456000,
  name: 'SAPISID',
  value: 'abc'
})
assert.equal(parseNetscapeLine('.youtube.com\tTRUE\t/\tFALSE\t0\tPREF\tf6=8')?.httpOnly, false)
assert.equal(parseNetscapeLine('.youtube.com\tTRUE\t/\tFALSE\t0\tBAD\tval\0ue'), null)

const dump = [
  '# Netscape HTTP Cookie File',
  '# comment',
  '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\tyt',
  '.google.com\tTRUE\t/\tTRUE\t1893456000\tSID\tg',
  '#HttpOnly_.github.com\tTRUE\t/\tTRUE\t1893456000\tuser_session\tSECRET1',
  '.discord.com\tTRUE\t/\tTRUE\t1893456000\ttoken\tSECRET2',
  '.notgoogle.com\tTRUE\t/\tTRUE\t1893456000\tx\tSECRET3',
  ''
].join('\r\n')

const filtered = filterCookieText(dump)
assert.equal(filtered.kept, 2)
assert.equal(filtered.dropped, 3)
for (const s of ['SECRET1', 'SECRET2', 'SECRET3']) assert.ok(!filtered.text.includes(s), s)
assert.ok(filtered.text.startsWith('# Netscape HTTP Cookie File\n'))
assert.ok(!filtered.text.includes('\r'))

const dir = mkdtempSync(join(tmpdir(), 'ecoda-cookie-test-'))
const real = join(dir, 'youtube-cookies.txt')
const scratch = join(dir, 'youtube-cookies.dump.txt')

// Promoting a dump: only Google lines survive, the dump is gone.
writeFileSync(scratch, dump)
assert.deepEqual(promoteCookieDump(scratch, real), { kept: 2, dropped: 3 })
assert.equal(existsSync(scratch), false)
assert.ok(!readFileSync(real, 'utf-8').includes('SECRET'))
assert.deepEqual(
  readYouTubeCookies(real).map((c) => c.name),
  ['SAPISID', 'SID']
)

// Sanitizing an old full-jar file in place; second run is a no-op.
writeFileSync(real, dump)
assert.equal(sanitizeCookieFile(real), 3)
assert.ok(!readFileSync(real, 'utf-8').includes('SECRET'))
assert.equal(sanitizeCookieFile(real), 0)

// Scratch dumps: a distinct name per read, all removable at startup.
const d1 = scratchDumpPath(real)
const d2 = scratchDumpPath(real)
assert.notEqual(d1, d2)
assert.ok(d1.startsWith(`${real}.`) && d1.endsWith('.dump'))
writeFileSync(d1, dump)
writeFileSync(d2, dump)
writeFileSync(`${real}.dump`, dump) // name used before per-read scratch files
writeFileSync(join(dir, 'unrelated.dump'), 'x')
assert.equal(removeStaleCookieDumps(real), 3)
assert.equal(existsSync(d1) || existsSync(d2) || existsSync(`${real}.dump`), false)
assert.equal(existsSync(join(dir, 'unrelated.dump')), true)
assert.equal(existsSync(real), true)

// Deleting.
deleteCookieFile(real)
assert.equal(existsSync(real), false)
assert.deepEqual(readYouTubeCookies(real), [])
assert.equal(sanitizeCookieFile(real), 0)

console.log('ok')
