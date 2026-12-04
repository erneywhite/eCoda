// Checks the BUILT preload (out/preload/index.js) for Node shims.
// The main window runs with sandbox: true. A sandboxed preload in Electron 45
// gets `require` for a handful of modules only and no Buffer, setImmediate or
// Node built-ins, so a bundled polyfill or a stray import breaks the whole
// window.api bridge at startup. The preload must require nothing but electron.
// Run after `npm run build`: node scripts/test-preload-bundle.mjs
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = join(root, 'out', 'preload', 'index.js')

if (!existsSync(file)) {
  // After `npm run build` (postbuild passes --require-build) a missing file is a failure.
  if (process.argv.includes('--require-build')) {
    console.error('test-preload-bundle: out/preload/index.js missing after build')
    process.exit(1)
  }
  console.log('test-preload-bundle: SKIPPED (out/preload/index.js missing, run `npm run build` first)')
  process.exit(0)
}

const src = readFileSync(file, 'utf8')

const requires = [...src.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1])
assert.deepEqual(requires, ['electron'], `preload must require only "electron", got: ${JSON.stringify(requires)}`)

for (const [label, re] of [
  ['Buffer', /\bBuffer\b/],
  ['setImmediate', /\bsetImmediate\b/],
  ['process.binding', /\bprocess\.binding\b/],
  ['node: import', /["']node:[a-z_/]+["']/]
]) {
  assert.equal(re.test(src), false, `preload bundle contains ${label}`)
}

console.log('test-preload-bundle: OK')
