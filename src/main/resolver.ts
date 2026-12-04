import { resolveAudio, type ResolvedAudio } from './ytdlp'
import { getCachedFilePath } from './downloads'
import { StreamUrlCache, parseExpireMs } from './resolver-cache'

// Resolves audio stream URLs:
//   1. Offline file from the download cache (media://), unless skipped.
//   2. Per-track cache of resolved URLs, valid while the URL's own
//      `expire=` leaves enough margin (see resolver-cache.ts), so a
//      prefetched URL still plays when its track starts much later.
//   3. yt-dlp (daemon pool, per-call spawn as a fallback).
//
// The renderer asks for `fresh` after a stream error: the cached URL is
// dropped and never handed back, so a dead URL can't loop.

export interface ResolveOptions {
  fresh?: boolean
  skipOffline?: boolean
}

export type ResolvedAudioIpc = ResolvedAudio & {
  source: 'offline' | 'cache' | 'network'
  // ms epoch from googlevideo's expire=, null for media:// or unknown.
  expiresAt: number | null
}

interface Inflight {
  promise: Promise<ResolvedAudioIpc>
  fresh: boolean
}

const cache = new StreamUrlCache<ResolvedAudio>()
const inflight = new Map<string, Inflight>()
// Bumped on disconnect. A resolve that started under the old session must
// not repopulate the cache with that account's URL when it lands later.
let generation = 0
// Bumped on sleep/resume. A resolve that was in flight across the sleep may
// return a URL bound to the old IP: it goes back to its caller, not the cache.
let cacheEpoch = 0

let prefetchQueue: { videoId: string; browser: string }[] = []
let prefetchWorking = false

// Resolves a track, hitting the cache when valid and deduplicating
// concurrent calls for the same id so a double-click doesn't fork yt-dlp.
export async function resolveCached(
  videoId: string,
  browser: string,
  opts: ResolveOptions = {}
): Promise<ResolvedAudioIpc> {
  // Highest priority: a file on disk from the user's offline-download
  // cache. Served via our media:// privileged scheme — bare file:// URLs
  // would get blocked by the renderer's webSecurity for cross-origin
  // loads. Instant playback, works offline, no expiry. Skipped when the
  // renderer reports the file itself failed to play.
  if (!opts.skipOffline) {
    const cachedPath = getCachedFilePath(videoId)
    if (cachedPath) {
      console.log(`[resolver] OFFLINE ${videoId}`)
      return {
        title: '',
        format: cachedPath.split('.').pop() ?? 'audio',
        // media://audio/<id> — id is in the path so case is preserved
        // (URL parsers lowercase the host).
        streamUrl: `media://audio/${videoId}`,
        source: 'offline',
        expiresAt: null
      }
    }
  }

  if (opts.fresh) {
    cache.invalidate(videoId)
  } else {
    const hit = cache.get(videoId)
    if (hit) {
      console.log(`[resolver] cache hit ${videoId}`)
      return { ...hit.result, source: 'cache', expiresAt: hit.expiresAt }
    }
  }

  // A fresh request may only join a resolve that was itself fresh: an older
  // non-fresh one could be about to hand back the very URL that just failed.
  const running = inflight.get(videoId)
  if (running && (!opts.fresh || running.fresh)) {
    console.log(`[resolver] join inflight ${videoId}`)
    return running.promise
  }

  const t0 = Date.now()
  const gen = generation
  const epoch = cacheEpoch
  const promise: Promise<ResolvedAudioIpc> = (async (): Promise<ResolvedAudioIpc> => {
    const result = await resolveAudio(videoId, browser)
    if (gen === generation && epoch === cacheEpoch) {
      cache.set(videoId, result)
    } else {
      console.log(`[resolver] session or network changed during resolve of ${videoId}, not caching`)
    }
    console.log(
      `[resolver] yt-dlp ${videoId} in ${Date.now() - t0}ms${opts.fresh ? ' (fresh)' : ''}`
    )
    return { ...result, source: 'network', expiresAt: parseExpireMs(result.streamUrl) }
  })().finally(() => {
    // Only drop our own entry: a later fresh resolve may have replaced it.
    if (inflight.get(videoId)?.promise === promise) inflight.delete(videoId)
  })
  inflight.set(videoId, { promise, fresh: !!opts.fresh })
  return promise
}

// Schedules background resolution of upcoming tracks. Idempotent: ids
// already cached, already in flight, or already queued are skipped.
export function queuePrefetch(videoIds: string[], browser: string): void {
  for (const id of videoIds) {
    if (!id || !/^[\w-]{11}$/.test(id)) continue
    if (cache.get(id)) continue
    if (inflight.has(id)) continue
    if (prefetchQueue.some((q) => q.videoId === id)) continue
    prefetchQueue.push({ videoId: id, browser })
  }
  void drainPrefetch()
}

// Serialised background worker — one yt-dlp child at a time so prefetch
// can't pile CPU/network pressure on the foreground click.
async function drainPrefetch(): Promise<void> {
  if (prefetchWorking) return
  prefetchWorking = true
  try {
    while (prefetchQueue.length > 0) {
      const next = prefetchQueue.shift()!
      if (cache.get(next.videoId) || inflight.has(next.videoId)) continue
      try {
        console.log(`[resolver] prefetching ${next.videoId}`)
        await resolveCached(next.videoId, next.browser)
      } catch (err) {
        console.warn(`[resolver] prefetch ${next.videoId} failed:`, err)
      }
    }
  } finally {
    prefetchWorking = false
  }
}

// Drops the cache (used when the user disconnects so a different account
// can't accidentally play back a previous account's resolved URLs).
export function clearResolverCache(): void {
  generation++
  cache.clear()
  inflight.clear()
  prefetchQueue = []
}

// Drops cached URLs after sleep/resume: the IP has likely changed and
// googlevideo URLs are bound to it via ip=. Resolves still in flight return
// to their callers but are not cached, and later callers start a new resolve
// instead of joining one from before the sleep.
export function dropResolverEntries(): void {
  const n = cache.size
  cacheEpoch++
  cache.clear()
  inflight.clear()
  prefetchQueue = []
  console.log(`[resolver] dropped ${n} cached stream URL(s)`)
}
