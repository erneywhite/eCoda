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
