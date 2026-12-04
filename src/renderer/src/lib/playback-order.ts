// Pure playback-order rules: which row plays next or previous, what the
// "up next" list shows and what gets prefetched. Everything goes through
// a list cursor ({key, index}) so duplicate rows, removed rows and
// reordered lists keep a stable position. No imports, erasable TS only,
// so `node scripts/test-playback-order.mjs` can load this file directly.

export type RepeatMode = 'off' | 'all' | 'one'

export interface OrderRow {
  id: string
  setVideoId?: string
  unavailable?: boolean
}

// key = setVideoId || id; index = position in the list when the cursor
// was taken (a hint once the list changes).
export interface ListCursor {
  key: string
  index: number
}

export type Pick<T> =
  | { source: 'queue'; track: T }
  | { source: 'list'; track: T; cursor: ListCursor }

export function rowKeyOf(r: OrderRow): string {
  return r.setVideoId || r.id
}

function playable(r: OrderRow | undefined): boolean {
  return !!r && !r.unavailable
}

function skipped(r: OrderRow, skipKeys?: ReadonlySet<string>): boolean {
  return !!skipKeys && skipKeys.has(rowKeyOf(r))
}

// Index of the row matching `pred` closest to `hint` (ties go to the lower
// index), or -1.
function nearest<T>(list: readonly T[], hint: number, pred: (r: T) => boolean): number {
  let best = -1
  let bestDist = Infinity
  for (let i = 0; i < list.length; i++) {
    if (!pred(list[i])) continue
    const d = Math.abs(i - hint)
    if (d < bestDist) {
      best = i
      bestDist = d
    }
  }
  return best
}

export function cursorFor<T extends OrderRow>(
  list: readonly T[],
  track: T,
  hint?: number
): ListCursor | null {
  const same = list.indexOf(track)
  if (same >= 0) return { key: rowKeyOf(list[same]), index: same }
  const h = hint ?? 0
  const key = rowKeyOf(track)
  let i = nearest(list, h, (r) => rowKeyOf(r) === key)
  // Rows without a setVideoId (search, session snapshots) still match a
  // playlist row by plain video id.
  if (i < 0) i = nearest(list, h, (r) => r.id === track.id)
  if (i < 0) return null
  return { key: rowKeyOf(list[i]), index: i }
}

export function locateCursor<T extends OrderRow>(
  list: readonly T[],
  cursor: ListCursor | null,
  currentId?: string
): { index: number; exact: boolean } {
  if (!cursor) {
    if (currentId === undefined) return { index: -1, exact: false }
    const i = list.findIndex((r) => r.id === currentId)
    return i >= 0 ? { index: i, exact: true } : { index: -1, exact: false }
  }
  const at = list[cursor.index]
  if (at && rowKeyOf(at) === cursor.key) return { index: cursor.index, exact: true }
  const i = nearest(list, cursor.index, (r) => rowKeyOf(r) === cursor.key)
  if (i >= 0) return { index: i, exact: true }
  // The row is gone: the row that slid into its place comes next.
  return { index: Math.min(Math.max(cursor.index, 0), list.length), exact: false }
}

// `currentId` is the video id of the row the cursor points at. When the key
// is not in the list (a cursor restored from a session keeps a plain video
// id, the live rows carry setVideoIds), the cursor is re-keyed to the row
// with that id nearest the old index, as cursorFor does.
export function rebaseCursor<T extends OrderRow>(
  list: readonly T[],
  cursor: ListCursor | null,
  currentId?: string
): ListCursor | null {
  if (!cursor) return null
  const loc = locateCursor(list, cursor)
  if (loc.exact) return { key: cursor.key, index: loc.index }
  if (currentId !== undefined) {
    const i = nearest(list, cursor.index, (r) => r.id === currentId)
    if (i >= 0) return { key: rowKeyOf(list[i]), index: i }
  }
  return cursor
}

export function pickShuffleIndex<T extends OrderRow>(
  list: readonly T[],
  currentId: string,
  skipKeys: ReadonlySet<string> | undefined,
  random: () => number
): number {
  const candidates: number[] = []
  for (let i = 0; i < list.length; i++) {
    const r = list[i]
    if (!playable(r) || r.id === currentId || skipped(r, skipKeys)) continue
    candidates.push(i)
  }
  if (!candidates.length) return -1
  const k = Math.min(candidates.length - 1, Math.floor(random() * candidates.length))
  return candidates[k]
}

export interface PickInput<T extends OrderRow> {
  list: readonly T[]
  cursor: ListCursor | null
  currentId: string
  queue: readonly T[]
  shuffle: boolean
  repeat: RepeatMode
  skipKeys?: ReadonlySet<string>
  // Planned shuffle index, so peek/prefetch/advance agree on one choice.
  shuffleHint?: number
  random?: () => number
}

function listPick<T extends OrderRow>(list: readonly T[], i: number): Pick<T> {
  return { source: 'list', track: list[i], cursor: { key: rowKeyOf(list[i]), index: i } }
}

export function pickNext<T extends OrderRow>(inp: PickInput<T>): Pick<T> | null {
  const { list, cursor, currentId, queue, shuffle, repeat, skipKeys } = inp
  if (queue.length) return { source: 'queue', track: queue[0] }

  if (shuffle) {
    const h = inp.shuffleHint
    if (h !== undefined && h >= 0 && h < list.length) {
      const r = list[h]
      if (playable(r) && r.id !== currentId && !skipped(r, skipKeys)) return listPick(list, h)
    }
    const i = pickShuffleIndex(list, currentId, skipKeys, inp.random ?? Math.random)
    if (i >= 0) return listPick(list, i)
    if (repeat === 'all') {
      // Only the current track is left: replay it.
      const j = list.findIndex((r) => playable(r) && !skipped(r, skipKeys))
      if (j >= 0) return listPick(list, j)
    }
    return null
  }

  // Explicit Next ignores repeat-one; the ended handler replays instead.
  const loc = locateCursor(list, cursor, currentId)
  const start = loc.exact ? loc.index + 1 : Math.max(loc.index, 0)
  for (let i = start; i < list.length; i++) {
    if (playable(list[i]) && !skipped(list[i], skipKeys)) return listPick(list, i)
  }
  if (repeat === 'all') {
    for (let i = 0; i < Math.min(start, list.length); i++) {
      if (playable(list[i]) && !skipped(list[i], skipKeys)) return listPick(list, i)
    }
  }
  return null
}

export function pickPrevInList<T extends OrderRow>(
  list: readonly T[],
  cursor: ListCursor | null,
  currentId: string,
  skipKeys?: ReadonlySet<string>
): { track: T; cursor: ListCursor } | null {
  const loc = locateCursor(list, cursor, currentId)
  for (let i = Math.min(loc.index - 1, list.length - 1); i >= 0; i--) {
    const r = list[i]
    if (playable(r) && !skipped(r, skipKeys)) {
      return { track: r, cursor: { key: rowKeyOf(r), index: i } }
    }
  }
  return null
}

export function listUpcoming<T extends OrderRow>(
  list: readonly T[],
  cursor: ListCursor | null,
  currentId: string,
  repeat: RepeatMode,
  limit: number
): { track: T; index: number }[] {
  const out: { track: T; index: number }[] = []
  const n = list.length
  if (!n || limit <= 0) return out
  const loc = locateCursor(list, cursor, currentId)
  const start = loc.exact ? loc.index + 1 : Math.max(loc.index, 0)
  for (let step = 0; step < n && out.length < limit; step++) {
    const raw = start + step
    if (raw >= n && repeat !== 'all') break
    const i = raw % n
    const r = list[i]
    if (!playable(r) || r.id === currentId) continue
    out.push({ track: r, index: i })
  }
  return out
}
