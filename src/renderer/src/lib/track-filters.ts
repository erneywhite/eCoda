// Which rows of a track list can be downloaded and are still missing.

export interface TrackLike {
  id: string
  unavailable?: boolean
}

// Unavailable playlist rows carry synthetic `__unavail__…` ids.
export function isDownloadable(t: TrackLike): boolean {
  return !t.unavailable && !!t.id && !t.id.startsWith('__')
}

// Deduped by video id (first wins): one video can sit in a playlist twice
// under different setVideoIds and must be downloaded and counted once.
export function pendingDownloads<T extends TrackLike>(
  tracks: readonly T[],
  downloaded: { has(id: string): boolean }
): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const t of tracks) {
    if (!isDownloadable(t) || downloaded.has(t.id) || seen.has(t.id)) continue
    seen.add(t.id)
    out.push(t)
  }
  return out
}
