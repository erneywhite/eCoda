// Downloads the yt-dlp zipapp into resources/ for any platform.
// Runs automatically on `npm install` (postinstall); can also be re-run
// manually to update yt-dlp: `node scripts/fetch-ytdlp.mjs`.
//
// We use the cross-platform Python zipapp (single-file archive of the
// yt-dlp source) rather than the PyInstaller binaries. The persistent
// daemon (resources/yt-dlp-daemon.py) imports `yt_dlp` from this
// archive via zipimport; the per-call fallback runs it through a
// bundled Python (resources/python-{mac,win}/) so we don't depend on
// a system Python install.
//
// Historical: we used to fetch `yt-dlp.exe` on Windows and
// `yt-dlp_macos` on macOS. The macOS binary triggered 12-15s of amfid
// validation on every launch (PyInstaller extracts ~100 .so files
// each cold start); the Windows binary paid ~1.5-2s of Python init
// per spawn. The zipapp + bundled Python combo amortises both costs
// across the lifetime of the daemon worker.
import { mkdir, chmod, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { downloadVerified, findChecksum } from './lib/verified-download.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const isWin = process.platform === 'win32'

const fileName = 'yt-dlp'
const dest = join(root, 'resources', fileName)
const releases = 'https://github.com/yt-dlp/yt-dlp/releases'

// Resolve the latest tag first (`releases/latest` redirects to
// `releases/tag/<tag>`), then download that exact tag, so the version we
// record below is guaranteed to match the file. The app's yt-dlp updater
// (src/main/ytdlp-updater.ts) compares this version against the copy it
// may have downloaded into userData and runs the newer one.
//
// The zipapp is checked against the SHA2-256SUMS of that same tag (the
// runtime updater does the same). Unlike Deno and Python it is not pinned:
// a stale yt-dlp stops working within weeks, so builds take the latest.
async function main() {
  const latest = await fetch(`${releases}/latest`, { redirect: 'manual' })
  const m = /\/releases\/tag\/([^/?#]+)/.exec(latest.headers.get('location') ?? '')
  const tag = m ? decodeURIComponent(m[1]) : ''
  if (!/^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/.test(tag)) {
    throw new Error(`could not resolve the latest yt-dlp tag (got "${tag}")`)
  }
  const base = `${releases}/download/${encodeURIComponent(tag)}`
  const sumsRes = await fetch(`${base}/SHA2-256SUMS`, { redirect: 'follow' })
  if (!sumsRes.ok) throw new Error(`SHA2-256SUMS: HTTP ${sumsRes.status}`)
  const sha256 = findChecksum(await sumsRes.text(), 'yt-dlp')
  if (!sha256) throw new Error('no checksum for yt-dlp in SHA2-256SUMS')

  await mkdir(join(root, 'resources'), { recursive: true })
  console.log(`Downloading yt-dlp ${tag}: ${base}/yt-dlp`)
  await downloadVerified(`${base}/yt-dlp`, sha256, dest)
  if (!isWin) await chmod(dest, 0o755)
  await writeFile(`${dest}.version`, `${tag}\n`)
  console.log(`Saved ${dest} (yt-dlp ${tag}, SHA-256 verified)`)
}

try {
  await main()
} catch (err) {
  console.error(`Failed to download yt-dlp: ${err.message}`)
  process.exit(1)
}
