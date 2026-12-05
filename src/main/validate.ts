// Checks for values that come from the renderer over IPC. Main-process
// functions that build file paths, spawn yt-dlp or fetch URLs call these
// at their entry, so a compromised or buggy renderer can't steer them.

const VIDEO_ID_RE = /^[\w-]{11}$/

export function isVideoId(value: unknown): value is string {
  return typeof value === 'string' && VIDEO_ID_RE.test(value)
}

export function assertVideoId(value: unknown): string {
  if (!isVideoId(value)) throw new Error('Invalid video id')
  return value
}

export function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

// Unavailable playlist rows (deleted / blocked tracks) carry this synthetic
// id followed by their setVideoId (metadata.ts parseTrackRowsInto).
export const UNAVAILABLE_ROW_PREFIX = '__unavail__'

const SET_VIDEO_ID_RE = /^[\w-]{1,128}$/

// The edit_playlist action that removes one playlist row, or null when the
// ids don't describe a row. YouTube keys the row by setVideoId; the video
// id goes along as removedVideoId when the row has a real one.
export function removeActionFor(
  videoId: unknown,
  setVideoId: unknown
): { action: 'ACTION_REMOVE_VIDEO'; setVideoId: string; removedVideoId?: string } | null {
  if (typeof setVideoId !== 'string' || !SET_VIDEO_ID_RE.test(setVideoId)) return null
  if (videoId === `${UNAVAILABLE_ROW_PREFIX}${setVideoId}`) return { action: 'ACTION_REMOVE_VIDEO', setVideoId }
  if (!isVideoId(videoId)) return null
  return { action: 'ACTION_REMOVE_VIDEO', setVideoId, removedVideoId: videoId }
}
