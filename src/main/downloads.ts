import { app } from 'electron'
import { join, dirname, delimiter } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, readdirSync, statSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { getAudioQuality, type AudioQuality } from './auth'
import { ytdlpInvocation } from './ytdlp'
import { homedir } from 'node:os'
import { scrubHome } from './browser-profiles'
import { assertVideoId, isHttpsUrl, isVideoId } from './validate'
import {
  AUDIO_EXTS,
  BatchRegistry,
  RowRequests,
  STALE_PARTIAL_MS,
  cancelledError,
  finishedAudioFile,
  parseAudioFileName,
  parseManifest,
  partialFileId,
  partialFilesFor,
  rowCancelKills,
  type DownloadBatch
} from './download-logic'
import { loadDurableSync, writeDurableSync } from './durable-file'

// Cross-platform binary paths. Resolved at runtime (rather than via
// Vite's `?asset` import) so the same compiled main bundle works on
// any platform — the build machine doesn't need both .exe and bare
// binaries present at build time. Packaged: under app.asar.unpacked
// (binaries are listed in asarUnpack so spawn() can reach them — see
// 0.0.8 gotcha for why .asar paths don't work with spawn). Dev: the
// `resources/` folder at the repo root.
const isWin = process.platform === 'win32'
const binDir = app.isPackaged
  ? join(process.resourcesPath, 'app.asar.unpacked', 'resources')
  : join(app.getAppPath(), 'resources')
// Deno is a native binary so it stays platform-named; yt-dlp itself
// goes through ytdlpInvocation() (which handles the zipapp + bundled
// Python plumbing for us), so we don't need a yt-dlp path constant
// here any more.
const denoPath = join(binDir, isWin ? 'deno.exe' : 'deno')

// Map<videoId, ChildProcess> of in-flight yt-dlp downloads so cancel
// requests can target the right process. Each bulk download is its own
// batch (download-logic.ts) with its own cancel flag.
const runningProcesses = new Map<string, ReturnType<typeof spawn>>()
const batches = new BatchRegistry()
// Downloads in flight by video id: a second request for the same track (a
// row click while a playlist download reaches it) joins the first instead
// of starting a second yt-dlp on the same files.
interface InflightDownload {
  run: Promise<DownloadedTrack>
  // The bulk batch that started it (its cancel kills the process). Cleared
  // when the process must outlive that batch's cancel.
  owner?: DownloadBatch
  // Single-track (row) requests waiting on it (the one that started it
  // included): a bulk cancel leaves the process running for them.
  rowWaiters: number
  // Bulk batches that joined it instead of starting their own (a playlist
  // download reaching a track a row already downloads). While one of them
  // is still going, a row ✕ leaves the process running for it.
  joinedBatches: Set<DownloadBatch>
  // Ended by a cancel: 'bulk' (the owner batch was cancelled) or 'row' (a
  // row ✕ with no batch or other row left on it): a later request for the
  // track starts it again. 'all' (quitting for an update): nothing restarts
  // it. Also stops a download that has not spawned yt-dlp yet.
  stopped: false | 'bulk' | 'row' | 'all'
}
const inflightDownloads = new Map<string, InflightDownload>()
// Row requests by id, each cancellable on its own (row ✕).
const rowRequests = new RowRequests()

// A download dying from a cancel that a new request should start again
// once it has ended.
function restartable(e: InflightDownload): boolean {
  return e.stopped === 'bulk' || e.stopped === 'row'
}

function killProcess(id: string, why: string): void {
  const proc = runningProcesses.get(id)
  if (!proc) return
  try {
    proc.kill()
  } catch (err) {
    console.warn(`[downloads] ${why} kill failed for ${id}:`, err)
  }
}

// The row's ✕ (per-track ↓ in the playlist row or the player-bar chip).
// Ends the row's request for the track: it rejects with cancelledError,
// also while it waits for a cancelled download to end before starting
// again (nothing is started for it then). The yt-dlp process is killed
// only when nothing else needs it: a bulk batch still going that owns it
// keeps it (the batch finishes the track), and so does another row
// request. Returns true if a request was ended or a kill attempted.
// A bulk batch still going needs the process: the one that started it or
// one that joined it.
function batchNeedsIt(e: InflightDownload): boolean {
  if (e.owner && !e.owner.cancelled) return true
  for (const b of e.joinedBatches) if (!b.cancelled) return true
  return false
}

export function cancelDownload(videoId: string): boolean {
  const cancelled = rowRequests.cancel(videoId)
  const entry = inflightDownloads.get(videoId)
  if (!entry) {
    // Nothing in flight under this id (the request was waiting to restart).
    return cancelled > 0
  }
  if (!rowCancelKills({ ownerLive: batchNeedsIt(entry), rowWaiters: entry.rowWaiters })) {
    console.log(`[downloads] row cancel ${videoId}: the download continues for a batch / another request`)
    return cancelled > 0
  }
  // Also stops it before yt-dlp has spawned.
  if (entry.stopped === false) entry.stopped = 'row'
  if (!runningProcesses.has(videoId)) return true
  killProcess(videoId, 'row cancel')
  return true
}

// The bulk-download cancel button: stops every running downloadMany batch
// and kills only the processes those batches started. Single-track
// downloads started from a row keep going. Tracks that already finished
// stay on disk; the killed one's partial file is removed by downloadOne.
export function cancelBulkDownloads(): void {
  const running = batches.size
  const ids = new Set(batches.cancelAll())
  // Also the downloads batches only joined (a row ✕ left them running for
  // the batch): no batch started them, so they are not in `ids`.
  for (const [id, entry] of inflightDownloads) {
    if (entry.joinedBatches.size > 0 && entry.stopped === false) ids.add(id)
  }
  let killed = 0
  for (const id of ids) {
    const entry = inflightDownloads.get(id)
    if (entry && entry.rowWaiters > 0) {
      // A row download of the same track joined this one: it keeps going
      // for the row, no longer tied to the cancelled batch.
      entry.owner = undefined
      continue
    }
    if (entry) entry.stopped = 'bulk'
    killProcess(id, 'bulk cancel')
    killed++
  }
  if (running > 0) console.log(`[downloads] bulk cancel: ${running} batch(es), ${killed} process(es) killed`)
}

// Everything, single downloads included: the app is about to install an
// update and quit.
export function cancelAllDownloads(): void {
  batches.cancelAll()
  // Nothing restarts a download killed here (see downloadOne).
  for (const entry of inflightDownloads.values()) entry.stopped = 'all'
  for (const id of [...runningProcesses.keys()]) killProcess(id, 'cancelAll')
  runningProcesses.clear()
}

// Wraps yt-dlp in a streaming spawn so the caller can react to live
// progress lines. We add --newline so yt-dlp emits one progress update
// per line (instead of \r-overwriting), which makes parsing trivial.
// Resolves cleanly when the process exits 0; rejects with an Error
// carrying stderr/stdout when it exits non-zero, matching the shape
// summarizeDownloadError() expects.
async function runYtdlp(
  args: string[],
  onProgress?: (percent: number) => void,
  videoId?: string
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    // The account index is fixed here for the whole download: switching
    // accounts mid-download doesn't move it to the other account.
    const [cmd, spawnArgs, extraEnv] = ytdlpInvocation(args)
    const proc = spawn(cmd, spawnArgs, { env: { ...ytdlpEnv, ...extraEnv } })
    let stderr = ''
    let stdout = ''
    let lastPct = -1

    // Register the proc so cancelDownload can find it. Always cleared
    // in the close handler so a finished download doesn't leak into
    // the map indefinitely.
    if (videoId) runningProcesses.set(videoId, proc)

    proc.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stdout += text
      if (!onProgress) return
      // yt-dlp prints e.g. `[download]  42.5% of  3.45MiB at 1.20MiB/s ETA 00:02`.
      // Multiple progress lines can land in one chunk if the OS pipe
      // buffered things together — pick the last percentage seen.
      let m: RegExpExecArray | null
      const re = /\[download\]\s+(\d+(?:\.\d+)?)%/g
      let captured: number | null = null
      while ((m = re.exec(text)) !== null) captured = parseFloat(m[1])
      if (captured !== null && captured !== lastPct) {
        lastPct = captured
        try {
          onProgress(captured)
        } catch {
          // ignore — progress reporting must not abort the download
        }
      }
    })
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    proc.on('error', (err) => {
      if (videoId) runningProcesses.delete(videoId)
      reject(err)
    })
    proc.on('close', (code, signal) => {
      if (videoId) runningProcesses.delete(videoId)
      if (code === 0) {
        resolve()
      } else {
        // Killed-by-signal (proc.kill from cancelDownload) ends with
        // code=null + a signal name. Tag the rejection so the renderer
        // can show "cancelled" rather than a real failure.
        const wasCancelled = code === null && signal != null
        const err = new Error(
          wasCancelled ? 'cancelled' : `yt-dlp exited with code ${code}`
        ) as Error & { stderr: string; stdout: string; cancelled?: boolean }
        err.stderr = stderr
        err.stdout = stdout
        if (wasCancelled) err.cancelled = true
        reject(err)
      }
    })
  })
}

// Cache layout:
//   <userData>/offline/<videoId>.<ext>     — actual audio files
//   <userData>/offline/thumbs/<videoId>.jpg — cached thumbnails
//   <userData>/offline/manifest.json       — index keyed by videoId
//
// The manifest mirrors the on-disk reality. We keep both because
//   - the file is the source of truth for "is this track playable offline"
//   - the manifest carries metadata (title/artist/thumbnail) so the UI
//     can render saved tracks without going back to the server.
//
// HISTORICAL NOTE: this used to be `<userData>/cache/`. On Windows
// (case-insensitive file system) that path resolves to the SAME directory
// as Chromium's internal `Cache/`. Chromium owns its HTTP cache and
// evicts large entries under size pressure — our audio files (50–200 MB
// .webm Opus each) got wiped between launches that way. Renamed to
// `offline/` to escape the collision; migrateLegacyCache() below tries to
// copy any pre-rename leftovers exactly once.

export interface DownloadedTrack {
  videoId: string
  title: string
  artist: string
  thumbnail: string
  ext: string
  sizeBytes: number
  downloadedAt: number
  // True after we've also pulled the cover thumbnail down to disk. UI
  // can then render it from media://thumb/<id> and stay independent of
  // Google CDN throttling.
  hasThumb?: boolean
}

interface Manifest {
  version: 1
  tracks: Record<string, DownloadedTrack>
}

function getCacheDir(): string {
  // `offline/` — see HISTORICAL NOTE at the top of this file for why
  // this isn't called `cache/` even though that's the obvious name.
  const dir = join(app.getPath('userData'), 'offline')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    // Best-effort one-shot migration from the old cache/ location. After
    // it runs the directory creation is idempotent and migrate is a no-op
    // because there's nothing left to copy.
    migrateLegacyCache(dir)
  }
  return dir
}

// One-time copy of any surviving files from <userData>/cache/ to the new
// <userData>/offline/ location. Most users will have nothing left here
// (Chromium long since cleaned them) — this is just so the few who
// caught their audio files in the same launch window don't lose them.
let legacyMigrated = false
function migrateLegacyCache(target: string): void {
  if (legacyMigrated) return
  legacyMigrated = true
  const legacyDir = join(app.getPath('userData'), 'cache')
  if (!existsSync(legacyDir)) return
  try {
    let migrated = 0
    const files = readdirSync(legacyDir)
    for (const name of files) {
      const dot = name.indexOf('.')
      // Only adopt files that look like our naming: <11 char id>.<ext>
      // or `manifest.json` or `thumbs/`. Chromium's own files have wildly
      // different shapes; ignore them.
      if (name === 'manifest.json') {
        try {
          const buf = readFileSync(join(legacyDir, name))
          writeFileSync(join(target, name), buf)
          migrated++
        } catch (err) {
          console.warn(`[downloads] migrate: copy manifest failed:`, err)
        }
        continue
      }
      if (name === 'thumbs') {
        try {
          const subdir = join(legacyDir, 'thumbs')
          const tgtSub = join(target, 'thumbs')
          if (!existsSync(tgtSub)) mkdirSync(tgtSub, { recursive: true })
          for (const tn of readdirSync(subdir)) {
            try {
              const buf = readFileSync(join(subdir, tn))
              writeFileSync(join(tgtSub, tn), buf)
              migrated++
            } catch (err) {
              console.warn(`[downloads] migrate: copy thumb ${tn} failed:`, err)
            }
          }
        } catch (err) {
          console.warn('[downloads] migrate: thumbs dir failed:', err)
        }
        continue
      }
      if (dot !== 11) continue
      try {
        const buf = readFileSync(join(legacyDir, name))
        writeFileSync(join(target, name), buf)
        migrated++
      } catch (err) {
        console.warn(`[downloads] migrate: copy ${name} failed:`, err)
      }
    }
    console.log(`[downloads] migrate from legacy cache/: ${migrated} file(s) copied`)
  } catch (err) {
    console.warn('[downloads] migrate: enumeration failed:', err)
  }
}

function getManifestPath(): string {
  return join(getCacheDir(), 'manifest.json')
}

// The manifest on disk is a good copy (read and parsed, or just saved): the
// next save keeps it as manifest.json.bak before replacing it. Not after a
// failed read, so a torn file never overwrites a good backup.
let manifestDiskGood = false

function loadManifest(): Manifest {
  const path = getManifestPath()
  // A broken file is moved aside as manifest.corrupt-<ts>.json (never
  // written over: titles and covers of the whole offline library are in
  // there) and manifest.json.bak used instead; without a usable backup the
  // library starts empty and "Check cache" re-adopts the audio files.
  // shortcut: a save while the file is locked (source 'unreadable') still
  // writes over it; add a writable flag like config.json's if that ever
  // shows up.
  const r = loadDurableSync<Manifest>(
    path,
    (text) => parseManifest(text) as unknown as Manifest | null,
    (m) => JSON.stringify(m, null, 2),
    { log: (msg) => console.warn(`[downloads] loadManifest: ${msg}`) }
  )
  manifestDiskGood = r.diskGood
  return r.value ?? { version: 1, tracks: {} }
}

// Durable (durable-file.ts): temp file + fsync + rename, the previous good
// manifest kept as manifest.json.bak. A crash or power loss mid-write
// leaves the old or the new manifest, or at worst the backup.
function saveManifest(m: Manifest): void {
  writeDurableSync(getManifestPath(), JSON.stringify(m, null, 2), manifestDiskGood)
  manifestDiskGood = true
}

// True when a manifest extension names a finished audio file (entries
// adopted from a `.part` file by older versions don't).
function entryExtOk(ext: string): boolean {
  return AUDIO_EXTS.has(ext)
}

function getThumbsDir(): string {
  const dir = join(getCacheDir(), 'thumbs')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

// File path of a cached thumbnail. Null if we don't have one. We pick a
// `.jpg` extension regardless of the source content-type — every UI
// place that displays it uses `background-image` so the browser sniffs
// the real format.
export function getCachedThumbPath(videoId: string): string | null {
  const path = join(getThumbsDir(), `${videoId}.jpg`)
  return existsSync(path) ? path : null
}

// The original (https) thumbnail URL the manifest keeps for a downloaded
// track, or null (not downloaded, or no usable URL). The OBS widget uses it
// to show a big cover instead of the small cached file.
export function getDownloadedThumbnailUrl(videoId: string): string | null {
  const entry = loadManifest().tracks[videoId]
  const url = entry?.thumbnail
  return typeof url === 'string' && isHttpsUrl(url) ? url : null
}

// File path of a cached track. Null if not downloaded. Repairs a stale
// extension automatically (same recovery path as getDownloadedStatus).
export function getCachedFilePath(videoId: string): string | null {
  const m = loadManifest()
  const entry = m.tracks[videoId]
  if (!entry) return null
  const cacheDir = getCacheDir()
  const expected = join(cacheDir, `${videoId}.${entry.ext}`)
  if (entryExtOk(entry.ext) && existsSync(expected)) return expected
  // Manifest's extension drifted (or points at a partial file)? Try the
  // actual finished file.
  const stillThere = findCachedFile(cacheDir, videoId)
  if (stillThere) {
    const newExt = stillThere.slice(videoId.length + 1)
    console.warn(
      `[downloads] getCachedFilePath: ${videoId} repaired — manifest ext "${entry.ext}" vs disk "${newExt}"`
    )
    m.tracks[videoId] = { ...entry, ext: newExt }
    saveManifest(m)
    return join(cacheDir, stillThere)
  }
  // Trust but verify: if the file disappeared from disk, drop it from
  // the manifest so we don't keep serving a dead path.
  console.warn(
    `[downloads] getCachedFilePath: ${videoId} dropped — file missing at ${expected}`
  )
  delete m.tracks[videoId]
  saveManifest(m)
  return null
}

// Returns a Set of videoIds out of the input list that are present on disk.
// We also try to recover from the case where the manifest entry's stored
// extension stopped matching what's actually on disk (e.g. yt-dlp picked a
// different container on a re-download) — instead of dropping the entry we
// repair it. That stops the "cache appears empty after restart" failure
// mode the user hit on packaged builds.
export function getDownloadedStatus(videoIds: string[]): string[] {
  const m = loadManifest()
  const cacheDir = getCacheDir()
  const out: string[] = []
  let mutated = false
  for (const id of videoIds) {
    const entry = m.tracks[id]
    if (!entry) continue
    const expected = join(cacheDir, `${id}.${entry.ext}`)
    if (entryExtOk(entry.ext) && existsSync(expected)) {
      out.push(id)
      continue
    }
    // Look for any file in cacheDir whose stem matches this id —
    // covers the "manifest says .webm, file on disk is .m4a" case.
    const stillThere = findCachedFile(cacheDir, id)
    if (stillThere) {
      const newExt = stillThere.slice(id.length + 1)
      console.warn(
        `[downloads] getDownloadedStatus: ${id} repaired — manifest ext "${entry.ext}" vs disk "${newExt}"`
      )
      m.tracks[id] = { ...entry, ext: newExt }
      mutated = true
      out.push(id)
      continue
    }
    console.warn(
      `[downloads] getDownloadedStatus: ${id} dropped — file missing at ${expected}`
    )
    delete m.tracks[id]
    mutated = true
  }
  if (mutated) saveManifest(m)
  return out
}

// Finds the finished audio file `<id>.<ext>` in `dir` (case-sensitive —
// videoIds are case-sensitive; partial files never count). Returns just
// the file name, or null if none. Used by status/path lookups to survive a
// drifting manifest extension, and after a download. Several candidates
// (re-downloaded in another container): the newest wins.
function findCachedFile(dir: string, id: string): string | null {
  try {
    return finishedAudioFile(readdirSync(dir), id, (a, b) => mtimeOf(join(dir, b)) - mtimeOf(join(dir, a)))
  } catch {
    return null
  }
}

function mtimeOf(path: string): number {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

// File size, or -1 when it can't be read.
function sizeOf(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return -1
  }
}

// Removes the partial files yt-dlp left for `id`.
function removePartials(dir: string, id: string): void {
  try {
    for (const f of partialFilesFor(readdirSync(dir), id)) {
      try {
        unlinkSync(join(dir, f))
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

// Lists every cached track (for a future "Downloaded" library tab).
export function listDownloadedTracks(): DownloadedTrack[] {
  const m = loadManifest()
  return Object.values(m.tracks).sort((a, b) => b.downloadedAt - a.downloadedAt)
}

// Materialises the offline cache as a synthetic playlist so the renderer
// can show it under the same UI as any other playlist (cover + track
// list + per-track controls). Sorted newest-first by download time.
// Thumbnails resolve to media://thumb/<id> when we have a local copy —
// otherwise we fall back to the YT CDN URL captured at download time.
export interface DownloadsPlaylistView {
  title: string
  subtitle: string
  thumbnail: string
  totalBytes: number
  tracks: Array<{
    id: string
    title: string
    artist: string
    duration: string
    thumbnail: string
    sizeBytes: number
  }>
}

export function getDownloadsAsPlaylist(): DownloadsPlaylistView {
  const m = loadManifest()
  const sorted = Object.values(m.tracks).sort((a, b) => b.downloadedAt - a.downloadedAt)
  let totalBytes = 0
  const tracks = sorted.map((t) => {
    totalBytes += t.sizeBytes ?? 0
    return {
      id: t.videoId,
      title: t.title,
      artist: t.artist,
      duration: '',
      // Prefer the locally-cached thumbnail when we have one — that
      // makes the row independent of the YT CDN, same as the per-track
      // thumbnailFor() helper in the renderer.
      thumbnail: t.hasThumb ? `media://thumb/${t.videoId}` : t.thumbnail,
      sizeBytes: t.sizeBytes ?? 0
    }
  })
  // Cover comes from whichever track was downloaded most recently —
  // gives the virtual playlist a real-looking thumbnail without having
  // to ship a generic placeholder.
  const cover = sorted[0]?.hasThumb
    ? `media://thumb/${sorted[0].videoId}`
    : sorted[0]?.thumbnail ?? ''
  return {
    // Title + subtitle filled by the renderer (locale-bound).
    title: '',
    subtitle: '',
    thumbnail: cover,
    totalBytes,
    tracks
  }
}

// Aggregate disk usage of the cache directory (audio + thumbnails) so
// Settings can render "Cache: 1.4 GB · 73 tracks" without the renderer
// having to walk anything itself.
export function getCacheStats(): { tracks: number; bytes: number } {
  const m = loadManifest()
  let bytes = 0
  for (const t of Object.values(m.tracks)) bytes += t.sizeBytes ?? 0
  return { tracks: Object.keys(m.tracks).length, bytes }
}

// Reconcile the manifest with what's actually on disk. Two failure modes
// it patches up:
//   1. Manifest entry, no file → drop the dead entry
//   2. File on disk, no manifest entry → adopt the orphan with a
//      placeholder title; user can re-download it later to fix metadata
// The summary is shown in Settings → Diagnostics so the user can see
// "Cache: removed 0 dead entries, recovered 7 orphans" after a flaky
// restart.
export interface CacheVerifyResult {
  manifestEntries: number
  filesOnDisk: number
  removedDeadEntries: number
  recoveredOrphans: number
  totalAfter: number
}

export function verifyCache(): CacheVerifyResult {
  const cacheDir = getCacheDir()
  const m = loadManifest()
  const initialEntries = Object.keys(m.tracks).length
  let removedDead = 0
  let recovered = 0
  let mutated = false

  // Scan disk first — anything that matches "<11 char id>.<ext>" is a
  // candidate audio file. Anything else (manifest.json, thumbs/, etc.)
  // is ignored.
  // Only finished audio files (`<id>.<known audio ext>`) count: a `.part`
  // left by a cut-off download is not a track. Partial files older than a
  // day whose track is not downloading right now are removed.
  const onDisk = new Set<string>()
  const fileByIdOnDisk = new Map<string, string>()
  const namesById = new Map<string, string[]>()
  const now = Date.now()
  try {
    for (const name of readdirSync(cacheDir)) {
      const partialId = partialFileId(name)
      if (partialId) {
        const full = join(cacheDir, name)
        const busy = runningProcesses.has(partialId) || inflightDownloads.has(partialId)
        if (!busy && now - mtimeOf(full) > STALE_PARTIAL_MS) {
          try {
            unlinkSync(full)
            console.warn(`[downloads] verifyCache: stale partial ${name} removed`)
          } catch {
            // ignore
          }
        }
        continue
      }
      const parsed = parseAudioFileName(name)
      if (!parsed) continue
      onDisk.add(parsed.id)
      const names = namesById.get(parsed.id)
      if (names) names.push(name)
      else namesById.set(parsed.id, [name])
    }
  } catch (err) {
    console.warn('[downloads] verifyCache: readdir failed:', err)
  }
  // One directory read for the whole check (a readdir per track made it
  // quadratic and blocked main on a big library). The newest file wins
  // when a track has several, same as findCachedFile.
  const newest = (a: string, b: string): number => mtimeOf(join(cacheDir, b)) - mtimeOf(join(cacheDir, a))
  for (const [id, names] of namesById) {
    fileByIdOnDisk.set(id, finishedAudioFile(names, id, newest) ?? names[0])
  }

  // Drop manifest entries whose file is missing on disk; point entries at
  // the real file when their extension names another one (an adopted
  // `.part` from an older version, a re-download in another container).
  for (const id of Object.keys(m.tracks)) {
    const onDiskName = fileByIdOnDisk.get(id)
    const diskExt = onDiskName ? onDiskName.slice(id.length + 1) : null
    if (onDiskName && diskExt && m.tracks[id].ext !== diskExt) {
      console.warn(`[downloads] verifyCache: ${id} ext "${m.tracks[id].ext}" -> "${diskExt}"`)
      m.tracks[id] = { ...m.tracks[id], ext: diskExt, sizeBytes: Math.max(0, sizeOf(join(cacheDir, onDiskName))) }
      mutated = true
    }
    if (!onDisk.has(id)) {
      console.warn(`[downloads] verifyCache: dead entry ${id} → removed`)
      delete m.tracks[id]
      removedDead++
      mutated = true
    }
  }

  // Recover files on disk that aren't in the manifest. Metadata is
  // minimal (placeholder title = id) — the user can re-trigger the row
  // from the playlist to populate it properly.
  for (const id of onDisk) {
    if (m.tracks[id]) continue
    const name = fileByIdOnDisk.get(id) ?? ''
    const ext = name.slice(id.length + 1)
    const sizeBytes = sizeOf(join(cacheDir, name))
    // not readable — skip
    if (sizeBytes < 0) continue
    console.warn(`[downloads] verifyCache: orphan ${name} → adopted as ${id}`)
    m.tracks[id] = {
      videoId: id,
      title: `(${id})`,
      artist: '',
      thumbnail: '',
      ext,
      sizeBytes,
      downloadedAt: Date.now(),
      hasThumb: existsSync(join(getThumbsDir(), `${id}.jpg`))
    }
    recovered++
    mutated = true
  }

  if (mutated) saveManifest(m)
  const totalAfter = Object.keys(m.tracks).length
  console.log(
    `[downloads] verifyCache: initialEntries=${initialEntries} onDisk=${onDisk.size} removedDead=${removedDead} recovered=${recovered} totalAfter=${totalAfter} cacheDir=${cacheDir}`
  )
  return {
    manifestEntries: initialEntries,
    filesOnDisk: onDisk.size,
    removedDeadEntries: removedDead,
    recoveredOrphans: recovered,
    totalAfter
  }
}

// Nukes the entire offline cache (audio files, thumbnails, manifest).
// Used by the Settings "Clear cache" button when the user wants to
// reclaim disk space.
export function clearAllDownloads(): number {
  const m = loadManifest()
  const ids = Object.keys(m.tracks)
  for (const id of ids) deleteDownloadedTrack(id)
  return ids.length
}

export function deleteDownloadedTrack(videoId: string): boolean {
  if (!isVideoId(videoId)) return false
  const m = loadManifest()
  const entry = m.tracks[videoId]
  if (!entry) return false
  const path = join(getCacheDir(), `${videoId}.${entry.ext}`)
  try {
    if (existsSync(path)) unlinkSync(path)
  } catch (err) {
    console.warn(`[downloads] failed to delete ${path}:`, err)
  }
  // Drop the thumbnail too — they're cheap to re-download next time.
  const thumbPath = join(getThumbsDir(), `${videoId}.jpg`)
  try {
    if (existsSync(thumbPath)) unlinkSync(thumbPath)
  } catch {
    // ignore
  }
  delete m.tracks[videoId]
  saveManifest(m)
  return true
}

// yt-dlp environment (Deno on PATH, UTF-8 locale).
const ytdlpEnv: NodeJS.ProcessEnv = {
  ...process.env,
  PATH: `${dirname(denoPath)}${delimiter}${process.env.PATH ?? ''}`,
  PYTHONIOENCODING: 'utf-8',
  PYTHONUTF8: '1'
}

export interface TrackInfo {
  videoId: string
  title: string
  artist: string
  thumbnail: string
}

// Maps the user-picked AudioQuality preset to a yt-dlp `-f` format
// selector. The selector reaches into YouTube's own format ladder —
// every option here is a stream YouTube already encodes server-side, so
// there's never any local re-encoding (ffmpeg-free, CPU-cheap).
//
//   best:   bestaudio                  → Format 251, Opus ~160 kbps  (Premium ceiling)
//   medium: bestaudio[abr<=128]/...    → Format 140, AAC ~128 kbps   (Premium tier)
//   low:    bestaudio[abr<=80]/...     → Format 250, Opus ~70 kbps   (general)
//
// The trailing `/bestaudio` fallback in medium/low covers tracks that
// don't expose the constrained tier (very short, rare formats, etc.).
function formatSelectorFor(q: AudioQuality): string {
  switch (q) {
    case 'medium':
      return 'bestaudio[abr<=128]/bestaudio'
    case 'low':
      return 'bestaudio[abr<=80]/bestaudio'
    case 'best':
    default:
      return 'bestaudio'
  }
}

// Downloads one track to <offline>/<videoId>.<ext> via yt-dlp. The
// resulting extension depends on yt-dlp's format choice (typically
// .webm Opus for Premium "best", .m4a AAC for "medium", .webm Opus for
// "low"). Returns the DownloadedTrack entry added to the manifest.
//
// onProgress, when supplied, is called every time yt-dlp prints a new
// percentage line during the actual byte transfer (0–100). The caller
// uses it to drive a progress ring in the UI; we never read the value
// back, only forward it.
//
// A download of the same track already running is joined, not repeated.
// `owner`: the bulk batch starting it; the batch's cancel kills only the
// processes it started (see cancelBulkDownloads).
export function downloadOne(
  info: TrackInfo,
  browser: string,
  onProgress?: (percent: number) => void,
  owner?: DownloadBatch
): Promise<DownloadedTrack> {
  try {
    // The id becomes a file name and a yt-dlp argument.
    assertVideoId(info.videoId)
  } catch (err) {
    return Promise.reject(err)
  }
  // A batch cancelled while it waited (below) starts nothing new: its
  // cancel has already run and would not kill the process.
  if (owner?.cancelled) return Promise.reject(cancelledError())
  const id = info.videoId
  const running = inflightDownloads.get(id)
  if (running) {
    // Dying from a bulk cancel (a playlist download restarted right after
    // ✕ reaches the killed track first): wait for it to end, then start
    // the track again instead of reporting someone else's cancel.
    if (restartable(running) && !owner?.cancelled) {
      // A row request waiting here is a row request like any other: its ✕
      // ends it and nothing is started for it. Quitting for an update
      // ('all' meanwhile) starts nothing either.
      let rowCancelled = false
      const restart = (): Promise<DownloadedTrack> => {
        if (rowCancelled || running.stopped === 'all' || owner?.cancelled) return Promise.reject(cancelledError())
        return downloadOne(info, browser, onProgress, owner)
      }
      const chained = running.run.then(restart, restart)
      if (owner) return chained
      return rowRequests.attach(id, chained, undefined, () => {
        rowCancelled = true
      })
    }
    if (owner) {
      // A batch that only joined: if a cancel kills it (a bulk cancel of
      // the batch that started it, or the ✕ of the row that did), and this
      // batch is still going, start again.
      running.joinedBatches.add(owner)
      return running.run
        .finally(() => {
          running.joinedBatches.delete(owner)
        })
        .catch((err: unknown) => {
          if (restartable(running) && !owner.cancelled) return downloadOne(info, browser, onProgress, owner)
          throw err
        })
    }
    running.rowWaiters++
    return rowRequests.attach(id, running.run, () => {
      running.rowWaiters--
    })
  }
  if (owner) owner.current = id
  // `run` is filled in right below, before anything can read the entry.
  const entry = { owner, rowWaiters: owner ? 0 : 1, joinedBatches: new Set(), stopped: false } as InflightDownload
  const run = doDownloadOne(info, browser, onProgress, () => entry.stopped !== false).finally(() => {
    if (inflightDownloads.get(id) === entry) inflightDownloads.delete(id)
    if (owner && owner.current === id) owner.current = null
  })
  entry.run = run
  inflightDownloads.set(id, entry)
  if (owner) return run
  return rowRequests.attach(id, run, () => {
    entry.rowWaiters--
  })
}

async function doDownloadOne(
  info: TrackInfo,
  browser: string,
  onProgress: ((percent: number) => void) | undefined,
  isStopped: () => boolean
): Promise<DownloadedTrack> {
  const cacheDir = getCacheDir()
  // Already downloaded? short-circuit — we don't re-download to a higher
  // quality if the user bumps the preset later. They can delete + redownload
  // a specific track if they want.
  const existing = getCachedFilePath(info.videoId)
  if (existing) {
    return loadManifest().tracks[info.videoId]
  }

  const quality = await getAudioQuality()
  const formatSelector = formatSelectorFor(quality)
  const outTemplate = join(cacheDir, `${info.videoId}.%(ext)s`)
  // Cancelled while the quality setting was read: there is no process to
  // kill yet, so don't start one.
  if (isStopped()) throw cancelledError()
  try {
    await runYtdlp(
      [
        '-f',
        formatSelector,
        '--no-playlist',
        '--no-warnings',
        // --newline ensures yt-dlp prints each progress update on its own
        // line instead of \r-overwriting, so our line-oriented regex
        // catches every percentage tick. --progress is the default, so no
        // need to add it; we just removed the old --no-progress.
        '--newline',
        // YT Music client first, mobile web as fallback — same reason as
        // resolveAudio in ytdlp.ts. Some Premium / region-fenced tracks
        // come back "Video unavailable" under the default web client but
        // resolve cleanly via web_music. Using the music.youtube.com
        // host also nudges the extractor toward the Music code paths.
        '--extractor-args',
        'youtube:player_client=web_music,mweb',
        '--cookies-from-browser',
        browser,
        // Explicit JS runtime — yt-dlp 2026.x on macOS no longer
        // auto-discovers Deno on PATH. Without this the n-challenge
        // falls back to a slow retry loop. See ytdlp.ts/resolveAudio
        // for the same rationale.
        '--js-runtimes',
        `deno:${denoPath}`,
        '-o',
        outTemplate,
        // `--` ends option parsing: nothing after it is read as a flag.
        '--',
        `https://music.youtube.com/watch?v=${info.videoId}`
      ],
      onProgress,
      info.videoId
    )
  } catch (err) {
    // Any failure (a cancel, a dropped connection, a yt-dlp error) sweeps
    // the partial files yt-dlp left (`<id>.<ext>.part`, `.ytdl`,
    // fragments), so nothing half-downloaded is ever taken for a track.
    // Finished files of the track are not touched.
    removePartials(cacheDir, info.videoId)
    throw err
  }

  // yt-dlp picked the extension itself — find the file it wrote (a
  // finished audio file only; the newest if an older one in another
  // container is still there).
  const written = findCachedFile(cacheDir, info.videoId)
  if (!written) throw new Error('yt-dlp returned but no file was written')
  const ext = written.slice(info.videoId.length + 1)
  const fullPath = join(cacheDir, written)
  const sizeBytes = Math.max(0, sizeOf(fullPath))

  // Pull the cover down to disk too so playback (and the playlist UI for
  // already-downloaded tracks) is independent of Google CDN throttling.
  let hasThumb = false
  // Only https covers: the URL comes from the renderer, and main must not
  // be talked into fetching file:// or local-network addresses.
  if (isHttpsUrl(info.thumbnail)) {
    try {
      const res = await fetch(info.thumbnail)
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer())
        writeFileSync(join(getThumbsDir(), `${info.videoId}.jpg`), buf)
        hasThumb = true
      }
    } catch (err) {
      console.warn(`[downloads] failed to fetch thumbnail for ${info.videoId}:`, err)
    }
  }

  const entry: DownloadedTrack = {
    videoId: info.videoId,
    title: info.title,
    artist: info.artist,
    thumbnail: info.thumbnail,
    ext,
    sizeBytes,
    downloadedAt: Date.now(),
    hasThumb
  }

  const m = loadManifest()
  m.tracks[info.videoId] = entry
  saveManifest(m)
  return entry
}

// Best-effort one-line summary of why yt-dlp rejected. The Node `execFile`
// rejection bundles stdout/stderr into the error, so we pull the last
// non-empty stderr line — that's almost always the actual yt-dlp diagnostic
// (e.g. "ERROR: [youtube] xxx: Video unavailable" / "Sign in to confirm...").
function summarizeDownloadError(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  // execFile errors carry .stderr / .stdout
  const e = err as Error & { stderr?: string; stdout?: string }
  const lines: string[] = []
  if (typeof e.stderr === 'string') lines.push(...e.stderr.split(/\r?\n/))
  if (typeof e.stdout === 'string') lines.push(...e.stdout.split(/\r?\n/))
  const last = lines
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.length > 0 && !l.startsWith('[debug]') && !l.startsWith('[download]'))
  if (last) return scrubHome(last, homedir()).slice(0, 240)
  return e.message
}

// Sequentially downloads a list of tracks. Calls onProgress after each
// completion (success or failure) so the renderer can update a "12 / 95"
// counter. Skips tracks that are already cached.
export interface DownloadManySummary {
  ok: number
  failed: Array<{ videoId: string; title: string; reason: string }>
}

export async function downloadMany(
  tracks: TrackInfo[],
  browser: string,
  onProgress: (
    done: number,
    total: number,
    current: TrackInfo,
    errored: boolean,
    errorReason?: string
  ) => void,
  onTrackPercent?: (videoId: string, percent: number) => void
): Promise<DownloadManySummary> {
  // This batch's own cancel flag: a batch started right after a cancel
  // can't revive the cancelled one, and the cancelled one can't stop it.
  const batch = batches.start()
  try {
    return await runBatch(batch, tracks, browser, onProgress, onTrackPercent)
  } finally {
    batches.finish(batch)
  }
}

async function runBatch(
  batch: DownloadBatch,
  tracks: TrackInfo[],
  browser: string,
  onProgress: (
    done: number,
    total: number,
    current: TrackInfo,
    errored: boolean,
    errorReason?: string
  ) => void,
  onTrackPercent?: (videoId: string, percent: number) => void
): Promise<DownloadManySummary> {
  const total = tracks.length
  let done = 0
  let ok = 0
  const failed: DownloadManySummary['failed'] = []
  console.log(`[downloads] downloadMany: starting batch of ${total}`)
  for (const t of tracks) {
    // Honour a bulk-cancel between tracks. The yt-dlp this batch was
    // running was killed in cancelBulkDownloads; we just need to stop
    // dispatching new ones.
    if (batch.cancelled) {
      console.log(`[downloads] downloadMany: cancelled at ${done}/${total}`)
      break
    }
    let errored = false
    let reason: string | undefined
    try {
      // A cancel ends the wait at once, also on a download this batch
      // only joined (a row download of the same track keeps running), or
      // while the cover of a finished one is still being fetched.
      const outcome = await Promise.race([
        downloadOne(t, browser, (pct) => onTrackPercent?.(t.videoId, pct), batch).then(() => 'done' as const),
        batch.whenCancelled.then(() => 'cancelled' as const)
      ])
      if (outcome === 'cancelled') {
        console.log(`[downloads] downloadMany: cancelled at ${done}/${total}`)
        break
      }
      ok++
    } catch (err) {
      errored = true
      reason = summarizeDownloadError(err)
      if ((err as { cancelled?: boolean }).cancelled) reason = 'cancelled'
      failed.push({ videoId: t.videoId, title: t.title, reason })
      console.warn(`[downloads] failed for ${t.videoId} (${t.title}): ${reason}`)
    }
    done++
    try {
      onProgress(done, total, t, errored, reason)
    } catch {
      // ignore renderer-side errors
    }
  }
  console.log(`[downloads] downloadMany: done ok=${ok} failed=${failed.length} total=${total}`)
  return { ok, failed }
}

// The offline-cache folder, for Settings → "Open".
export function getOfflineDir(): string {
  return getCacheDir()
}
