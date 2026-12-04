// Shared by the postinstall fetch scripts: download a file and refuse it
// unless its SHA-256 matches the expected value. The binaries fetched here
// ship inside the installer, so an unchecked download would pass whatever
// the server returned on build day straight to every user.
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'

export async function downloadVerified(url, expectedSha256, destPath) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status} ${res.statusText}`)
  const body = Buffer.from(await res.arrayBuffer())
  const actual = createHash('sha256').update(body).digest('hex')
  if (actual !== expectedSha256.toLowerCase()) {
    throw new Error(`${url}: SHA-256 mismatch, expected ${expectedSha256}, got ${actual}`)
  }
  await writeFile(destPath, body)
  return body.length
}

// Picks the hash for `fileName` out of a checksum list in the usual
// "<hash>  <name>" / "<hash> *<name>" format.
export function findChecksum(sums, fileName) {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim())
    if (m && m[2] === fileName) return m[1].toLowerCase()
  }
  return null
}
