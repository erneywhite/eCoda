// Which empty screen an ordinary playlist with no tracks gets. No imports,
// erasable TS only, so scripts/test-renderer-lib.mjs loads it directly.
//
// 'editable' (the add hint and [Найти треки]) only for a playlist known to
// be the user's own. 'neutral' (no hint, no action) while that is unknown
// and for playlists of other users, so the screen never switches from
// "can't add" to "add here". When the editable list can't be had, the
// user's own playlists from the library (the source main filters for the
// editable list) still count.

export type EmptyPlaylistKind = 'album' | 'editable' | 'neutral'

export interface EmptyPlaylistInput {
  id: string | null
  isAlbum?: boolean
  // Raw ids (no VL prefix) of the editable playlists, null until known.
  editableIds: ReadonlySet<string> | null
  // The last ask for the editable list failed.
  editableFailed: boolean
  // The library's items, when loaded.
  library: readonly { id: string; type: string }[] | null
}

const rawId = (id: string): string => id.replace(/^VL/, '')

export function emptyPlaylistKind(inp: EmptyPlaylistInput): EmptyPlaylistKind {
  const { id } = inp
  if (!id) return 'neutral'
  const raw = rawId(id)
  if (inp.isAlbum || raw.startsWith('MPREb_') || raw.startsWith('OLAK5uy_')) return 'album'
  if (inp.editableIds !== null) return inp.editableIds.has(raw) ? 'editable' : 'neutral'
  if (inp.editableFailed && inp.library) {
    const own = inp.library.some((it) => it.type === 'playlist' && rawId(it.id) !== 'LM' && rawId(it.id) === raw)
    if (own) return 'editable'
  }
  return 'neutral'
}
