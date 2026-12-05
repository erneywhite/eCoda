// Pure helpers for the offline cache (downloads.ts): file-name rules, the
// manifest parser and bulk-download batches. No imports, so Node can test
// them directly (scripts/test-download-logic.mjs).
//
// yt-dlp writes `<id>.<ext>.part` (and `.ytdl` state files, `.part-FragN`
// fragments, `.temp` / `.tmp` intermediates) while downloading and renames
// to `<id>.<ext>` only on success. A transfer cut short by the network or
// by quitting leaves the partial behind; taking it for a finished download
// served a truncated file and blocked re-downloading it.

// Containers yt-dlp writes for YouTube audio formats.
export const AUDIO_EXTS: ReadonlySet<string> = new Set(['webm', 'm4a', 'mp4', 'opus', 'ogg', 'mp3', 'aac', 'mka', 'weba'])

const ID_RE = /^[\w-]{11}$/

// A download in progress or left over from one: never a finished track.
export function isPartialName(name: string): boolean {
  const n = name.toLowerCase()
  return (
    n.endsWith('.part') ||
    n.endsWith('.ytdl') ||
    n.endsWith('.temp') ||
    n.endsWith('.tmp') ||
    n.includes('.part-frag')
  )
}

// `<id>.<ext>` with a known audio extension: the id and extension, or null.
export function parseAudioFileName(name: string): { id: string; ext: string } | null {
  if (isPartialName(name)) return null
  const dot = name.indexOf('.')
  if (dot !== 11) return null
  const id = name.slice(0, dot)
  const ext = name.slice(dot + 1)
  if (!ID_RE.test(id) || !AUDIO_EXTS.has(ext)) return null
  return { id, ext }
}

// The finished audio file of `id` among `names`. When several exist (a
// re-download in another container), the one `newer` ranks first wins.
export function finishedAudioFile(
  names: readonly string[],
  id: string,
  newer?: (a: string, b: string) => number
): string | null {
  const hits = names.filter((n) => parseAudioFileName(n)?.id === id)
  if (hits.length === 0) return null
  if (hits.length > 1 && newer) hits.sort(newer)
  return hits[0]
}

// Partial files that belong to `id`.
export function partialFilesFor(names: readonly string[], id: string): string[] {
  return names.filter((n) => n.startsWith(`${id}.`) && isPartialName(n))
}

// The id a partial file belongs to, or null.
export function partialFileId(name: string): string | null {
  if (!isPartialName(name)) return null
  const id = name.slice(0, 11)
  return name[11] === '.' && ID_RE.test(id) ? id : null
}

// verifyCache removes partial files older than this (and only when no
// download of that track is running).
export const STALE_PARTIAL_MS = 24 * 60 * 60 * 1000

// manifest.json contents, or null when the text is not a usable manifest
// (torn write, wrong shape).
export interface ManifestLike {
  version: 1
  tracks: Record<string, unknown>
}
export function parseManifest(text: string): ManifestLike | null {
  try {
    const m = JSON.parse(text) as { version?: unknown; tracks?: unknown }
    if (m && m.version === 1 && m.tracks && typeof m.tracks === 'object' && !Array.isArray(m.tracks)) {
      return m as ManifestLike
    }
  } catch {
    // fall through
  }
  return null
}

// Bulk downloads. Each downloadMany call is its own batch with its own
// cancel flag: a shared module flag was reset by the next batch, so a
// cancelled loop kept downloading next to the new one, and cancelling a
// batch killed single-track downloads started from a row as well.
export class DownloadBatch {
  cancelled = false
  // The track whose yt-dlp process this batch started and is waiting on
  // (the batch's to kill); null between tracks or while it waits on a
  // download someone else started.
  current: string | null = null
  private wake: () => void = () => {}
  // Resolves when the batch is cancelled.
  readonly whenCancelled: Promise<void> = new Promise<void>((resolve) => {
    this.wake = resolve
  })
  cancel(): void {
    if (this.cancelled) return
    this.cancelled = true
    this.wake()
  }
}

export class BatchRegistry {
  private readonly active = new Set<DownloadBatch>()
  start(): DownloadBatch {
    const b = new DownloadBatch()
    this.active.add(b)
    return b
  }
  finish(b: DownloadBatch): void {
    this.active.delete(b)
  }
  // Cancels every running batch; returns the track ids whose processes
  // those batches own (the caller kills them).
  cancelAll(): string[] {
    const ids: string[] = []
    for (const b of this.active) {
      b.cancel()
      if (b.current) ids.push(b.current)
    }
    return ids
  }
  get size(): number {
    return this.active.size
  }
}

// The rejection a cancelled download (or a cancelled request for one) ends
// with.
export function cancelledError(): Error {
  return Object.assign(new Error('cancelled'), { cancelled: true, stderr: '', stdout: '' })
}

// Single-track (row) requests by video id. A row request wraps the promise
// of the download it waits on, so the row's ✕ can end that request alone
// (it rejects with cancelledError) without touching a process a bulk batch
// or another request still needs. downloads.ts decides about the process.
export class RowRequests {
  private readonly byId = new Map<string, Set<() => void>>()

  // `onDone`: runs once, when the request settles or is cancelled.
  // `onCancel`: runs (before onDone) only when it is cancelled.
  attach<T>(id: string, p: Promise<T>, onDone?: () => void, onCancel?: () => void): Promise<T> {
    let set = this.byId.get(id)
    if (!set) {
      set = new Set()
      this.byId.set(id, set)
    }
    const own = set
    return new Promise<T>((resolve, reject) => {
      let done = false
      const finish = (): boolean => {
        if (done) return false
        done = true
        own.delete(cancel)
        if (own.size === 0 && this.byId.get(id) === own) this.byId.delete(id)
        return true
      }
      const cancel = (): void => {
        if (!finish()) return
        onCancel?.()
        onDone?.()
        reject(cancelledError())
      }
      own.add(cancel)
      p.then(
        (v) => {
          if (!finish()) return
          onDone?.()
          resolve(v)
        },
        (err: unknown) => {
          if (!finish()) return
          onDone?.()
          reject(err)
        }
      )
    })
  }

  // Cancels every row request for the id; returns how many there were.
  cancel(id: string): number {
    const set = this.byId.get(id)
    if (!set) return 0
    const all = [...set]
    for (const c of all) c()
    return all.length
  }

  count(id: string): number {
    return this.byId.get(id)?.size ?? 0
  }
}

// Whether a row ✕ may kill the track's yt-dlp process: not while a bulk
// batch that is still going owns it, nor while another row request still
// waits on it.
export function rowCancelKills(e: { ownerLive: boolean; rowWaiters: number }): boolean {
  return !e.ownerLive && e.rowWaiters <= 0
}
