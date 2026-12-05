// Pure rules for reloading an open playlist and retrying a radio.
// No imports, erasable TS only (loaded directly by
// `node scripts/test-playlist-reload.mjs`).

// A reload of the list on screen (partial-list Retry, the reload after an
// auth refresh) keeps the current rows, title and cover while it fetches,
// and keeps them if it fails. Only a view that actually shows this list's
// rows qualifies; an error screen or an empty view reloads the normal way.
export function canKeepView(
  wantKeep: boolean,
  openId: string | null,
  id: string,
  hasError: boolean,
  shownRows: number
): boolean {
  return wantKeep && openId === id && !hasError && shownRows > 0
}

// The last radio load per id: whether it was meant to start playback, and
// the user-play generation at that moment.
export interface RadioLoadRecord {
  id: string
  autoplay: boolean
  userPlayGen: number
}

// Retry on a failed or empty radio repeats what the failed load meant to
// do. A revisit (Back/Forward) loaded without autoplay, so its Retry only
// shows the list and never cuts off what is playing. A "Start radio" load
// keeps its autoplay, unless the user started another play since then.
export function radioRetryAutoplay(rec: RadioLoadRecord | null, id: string, userPlayGen: number): boolean {
  return !!rec && rec.id === id && rec.autoplay && rec.userPlayGen === userPlayGen
}
