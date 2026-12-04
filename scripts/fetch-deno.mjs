// Downloads the Deno runtime into resources/ for the current platform.
// yt-dlp uses Deno to solve YouTube's signature/nsig JS challenges.
// Runs on `npm install` (postinstall). The version is pinned and every
// archive is checked against Deno's published SHA-256; to update, change
// DENO_VERSION and copy the new hashes from the release's
// deno-<target>.zip.sha256sum assets.
import { mkdir, chmod, copyFile, rm, mkdtemp } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { downloadVerified } from './lib/verified-download.mjs'

const run = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const isWin = process.platform === 'win32'
const isMac = process.platform === 'darwin'

const target = isWin
  ? 'x86_64-pc-windows-msvc'
  : isMac
    ? process.arch === 'arm64'
      ? 'aarch64-apple-darwin'
      : 'x86_64-apple-darwin'
    : 'x86_64-unknown-linux-gnu'
const binName = isWin ? 'deno.exe' : 'deno'

const DENO_VERSION = '2.7.14'
const SHA256 = {
  'x86_64-pc-windows-msvc': '25f9871f5c1d9e999d60071f8069767134495fd601d2e2c7ce1e8c641487bda0',
  'aarch64-apple-darwin': 'aeb5825f83b4a9cd7f9355a1c4ddd666205dacf76ccb7b98c2b10e066bc9e4bb',
  'x86_64-apple-darwin': 'c89149513bf8e82ab5b351dac544f8c0cada90753bd2f576f46325fb67997ae1',
  'x86_64-unknown-linux-gnu': '3287efef53606966469cb6a02781327be22b908959397f976e2996dc1b64ae0f'
}
const url = `https://github.com/denoland/deno/releases/download/v${DENO_VERSION}/deno-${target}.zip`

await mkdir(join(root, 'resources'), { recursive: true })
const tmp = await mkdtemp(join(tmpdir(), 'ecoda-deno-'))
const zipPath = join(tmp, 'deno.zip')

console.log(`Downloading Deno ${DENO_VERSION}: ${url}`)
try {
  await downloadVerified(url, SHA256[target], zipPath)
} catch (err) {
  console.error(`Failed to download Deno: ${err.message}`)
  process.exit(1)
}

// tar (bsdtar) ships with Windows 10+ and macOS and extracts .zip archives.
// On Windows use the system one by full path: Git Bash's GNU tar can come
// first on PATH, and it reads the `C:` in `-C C:\...` as a remote host.
const tarExe = isWin ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
await run(tarExe, ['-xf', zipPath, '-C', tmp])

const dest = join(root, 'resources', binName)
await copyFile(join(tmp, binName), dest)
if (!isWin) await chmod(dest, 0o755)
await rm(tmp, { recursive: true, force: true })

console.log(`Saved ${dest}`)
