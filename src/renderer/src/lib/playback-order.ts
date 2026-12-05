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
// was taken (a hint once the list changes). `tail` marks a cursor into the
// autoplay tail (similar tracks after the end of the list); its index is a
// position in the tail, and for the list it sits after the last row.
export interface ListCursor {
  key: string
  index: number
  tail?: boolean
}

export type Pick<T> =
  | { source: 'queue'; track: T }
  | { source: 'list'; track: T; cursor: ListCursor }
  | { source: 'tail'; track: T; cursor: ListCursor }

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
  // A tail cursor is past the end of the list.
  if (cursor?.tail) return { index: list.length, exact: false }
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

// Re-points a cursor at the same row of a changed list. When the key is
// gone, a cursor keyed by a plain video id (restored from a session, taken
// on a list without setVideoIds) is re-keyed to the row with that id
// nearest the old index, as cursorFor does. A cursor keyed by a setVideoId
// whose row was removed stays put, so the row that slid into its place
// comes next. The playing track's id is deliberately NOT used: while a
// queued track plays the cursor sits on an earlier list row, and keying it
// onto the queued track's own row would skip everything in between.
export function rebaseCursor<T extends OrderRow>(
  list: readonly T[],
  cursor: ListCursor | null
): ListCursor | null {
  if (!cursor) return null
  if (cursor.tail) return cursor
  const loc = locateCursor(list, cursor)
  if (loc.exact) return { key: cursor.key, index: loc.index }
  const i = nearest(list, cursor.index, (r) => r.id === cursor.key)
  if (i >= 0) return { key: rowKeyOf(list[i]), index: i }
  return cursor
}

export function pickShuffleIndex<T extends OrderRow>(
  list: readonly T[],
  currentId: string,
  skipKeys: ReadonlySet<string> | undefined,
  random: () => number,
  // Rows already played from this list: shuffle draws without repeats.
  played?: ReadonlySet<string>
): number {
  const candidates: number[] = []
  for (let i = 0; i < list.length; i++) {
    const r = list[i]
    if (!playable(r) || r.id === currentId || skipped(r, skipKeys)) continue
    if (played && played.has(rowKeyOf(r))) continue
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
  // Keys of list rows already played (shuffle only). Once every playable
  // row is in it, shuffle ends (repeat 'all' starts over instead).
  played?: ReadonlySet<string>
  // Autoplay tail: plays after the list ends, only with repeat 'off'.
  tail?: readonly T[]
  // Shuffle with repeat 'off' when no similar tracks can follow (offline,
  // setting off, the fetch failed or came back empty): once every row has
  // played, keep drawing random rows instead of stopping.
  endless?: boolean
}

function listPick<T extends OrderRow>(list: readonly T[], i: number): Pick<T> {
  return { source: 'list', track: list[i], cursor: { key: rowKeyOf(list[i]), index: i } }
}

function tailPick<T extends OrderRow>(tail: readonly T[], i: number): Pick<T> {
  return { source: 'tail', track: tail[i], cursor: { key: rowKeyOf(tail[i]), index: i, tail: true } }
}

// Position of a tail cursor in the tail: exact when its row is found.
// Tail rows are only ever appended, so a missing row means the tail was
// dropped and fetched anew under the cursor: the new batch starts at 0
// (its rows exclude what was already heard).
export function locateInTail<T extends OrderRow>(
  tail: readonly T[],
  cursor: ListCursor
): { index: number; exact: boolean } {
  const at = tail[cursor.index]
  if (at && rowKeyOf(at) === cursor.key) return { index: cursor.index, exact: true }
  const i = nearest(tail, cursor.index, (r) => rowKeyOf(r) === cursor.key)
  if (i >= 0) return { index: i, exact: true }
  return { index: 0, exact: false }
}

function firstInTail<T extends OrderRow>(
  tail: readonly T[],
  from: number,
  skipKeys?: ReadonlySet<string>
): Pick<T> | null {
  for (let i = Math.max(from, 0); i < tail.length; i++) {
    if (playable(tail[i]) && !skipped(tail[i], skipKeys)) return tailPick(tail, i)
  }
  return null
}

function firstInList<T extends OrderRow>(
  list: readonly T[],
  skipKeys?: ReadonlySet<string>
): Pick<T> | null {
  for (let i = 0; i < list.length; i++) {
    if (playable(list[i]) && !skipped(list[i], skipKeys)) return listPick(list, i)
  }
  return null
}

export function pickNext<T extends OrderRow>(inp: PickInput<T>): Pick<T> | null {
  const { list, cursor, currentId, queue, shuffle, repeat, skipKeys } = inp
  if (queue.length) return { source: 'queue', track: queue[0] }
  const tail = inp.tail ?? []

  // Already in the tail: walk it on. Repeat 'all' goes back to the list
  // start; an explicit Next under repeat 'one' keeps walking the tail.
  if (cursor?.tail) {
    if (repeat === 'all') return firstInList(list, skipKeys)
    const loc = locateInTail(tail, cursor)
    return firstInTail(tail, loc.exact ? loc.index + 1 : loc.index, skipKeys)
  }
  const intoTail = (): Pick<T> | null => (repeat === 'off' ? firstInTail(tail, 0, skipKeys) : null)

  if (shuffle) {
    const played = inp.played
    const h = inp.shuffleHint
    if (h !== undefined && h >= 0 && h < list.length) {
      const r = list[h]
      if (
        playable(r) &&
        r.id !== currentId &&
        !skipped(r, skipKeys) &&
        !(played && played.has(rowKeyOf(r)))
      ) {
        return listPick(list, h)
      }
    }
    const random = inp.random ?? Math.random
    const i = pickShuffleIndex(list, currentId, skipKeys, random, played)
    if (i >= 0) return listPick(list, i)
    if (repeat === 'all') {
      // Every row has played: a new round over the whole list.
      const k = played ? pickShuffleIndex(list, currentId, skipKeys, random) : -1
      if (k >= 0) return listPick(list, k)
      // Only the current track is left: replay it.
      return firstInList(list, skipKeys)
    }
    const t = intoTail()
    if (t || !inp.endless || !played) return t
    const k = pickShuffleIndex(list, currentId, skipKeys, random)
    return k >= 0 ? listPick(list, k) : null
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
  return intoTail()
}

export function pickPrevInList<T extends OrderRow>(
  list: readonly T[],
  cursor: ListCursor | null,
  currentId: string,
  skipKeys?: ReadonlySet<string>,
  tail: readonly T[] = []
): { track: T; cursor: ListCursor } | null {
  // From the tail: the previous tail row, then back into the list.
  if (cursor?.tail) {
    const t = locateInTail(tail, cursor)
    for (let i = Math.min(t.index - 1, tail.length - 1); i >= 0; i--) {
      const r = tail[i]
      if (playable(r) && !skipped(r, skipKeys)) {
        return { track: r, cursor: { key: rowKeyOf(r), index: i, tail: true } }
      }
    }
  }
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
  limit: number,
  // Rows that failed: they will not play, so they are not listed.
  skipKeys?: ReadonlySet<string>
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
    if (!playable(r) || r.id === currentId || skipped(r, skipKeys)) continue
    out.push({ track: r, index: i })
  }
  return out
}

// Tail rows still to come: after the tail cursor, or the whole tail while
// the list is playing. Rows in `skipKeys` (failed) are left out: they will
// not play, so they neither count as upcoming nor get listed.
export function tailUpcoming<T extends OrderRow>(
  tail: readonly T[],
  cursor: ListCursor | null,
  currentId: string,
  limit: number,
  skipKeys?: ReadonlySet<string>
): { track: T; index: number }[] {
  const out: { track: T; index: number }[] = []
  let start = 0
  if (cursor?.tail) {
    const loc = locateInTail(tail, cursor)
    start = loc.exact ? loc.index + 1 : loc.index
  }
  for (let i = start; i < tail.length && out.length < limit; i++) {
    const r = tail[i]
    if (!playable(r) || r.id === currentId || skipped(r, skipKeys)) continue
    out.push({ track: r, index: i })
  }
  return out
}

// Cursor for a track picked outside the order (shuffle Prev history):
// its list row, else its tail row, else null.
export function cursorForAny<T extends OrderRow>(
  list: readonly T[],
  tail: readonly T[],
  track: T,
  hint?: number
): ListCursor | null {
  const c = cursorFor(list, track, hint)
  if (c) return c
  const t = cursorFor(tail, track)
  return t ? { ...t, tail: true } : null
}

// New tail rows from a fetched mix: playable, valid, not excluded (already
// played, in the list or in the tail) and not repeated within the batch.
export function filterTailRows<T extends OrderRow>(
  rows: readonly T[],
  exclude: ReadonlySet<string>,
  isValidId: (id: string) => boolean = () => true
): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const r of rows) {
    if (!r || r.unavailable || !isValidId(r.id)) continue
    if (exclude.has(r.id) || seen.has(r.id)) continue
    seen.add(r.id)
    out.push(r)
  }
  return out
}

export interface TailSeedInput<T extends OrderRow> {
  list: readonly T[]
  cursor: ListCursor | null
  currentId: string
  shuffle: boolean
  repeat: RepeatMode
  tail: readonly T[]
  skipKeys?: ReadonlySet<string>
  played?: ReadonlySet<string>
}

// Video id to seed the next batch of similar tracks from, or null while
// none is needed yet. A batch is wanted once the list is down to its last
// one or two tracks (seeded by the list's last track), and again when the
// tail has two or fewer tracks left (seeded by its last track).
export function tailSeed<T extends OrderRow>(inp: TailSeedInput<T>): string | null {
  const { list, cursor, currentId, tail, skipKeys } = inp
  if (inp.repeat !== 'off') return null
  const ok = (r: T | undefined): r is T => !!r && playable(r) && !skipped(r, skipKeys)
  if (cursor?.tail) {
    if (tailUpcoming(tail, cursor, currentId, 3, skipKeys).length > 2) return null
    for (let i = tail.length - 1; i >= 0; i--) if (ok(tail[i])) return tail[i].id
    return currentId || null
  }
  // The list has not ended and its batch is already there.
  if (tail.length > 0) return null
  if (inp.shuffle) {
    const left: T[] = []
    for (const r of list) {
      if (!ok(r) || r.id === currentId) continue
      if (inp.played && inp.played.has(rowKeyOf(r))) continue
      left.push(r)
      if (left.length > 1) return null
    }
    if (left.length === 0) return currentId || null
    return left[0].id
  }
  const loc = locateCursor(list, cursor, currentId)
  const start = loc.exact ? loc.index + 1 : Math.max(loc.index, 0)
  let last: T | null = null
  let count = 0
  for (let i = start; i < list.length; i++) {
    if (!ok(list[i])) continue
    last = list[i]
    if (++count > 1) return null
  }
  return last ? last.id : currentId || null
}

export interface TailComingInput<T extends OrderRow> extends TailSeedInput<T> {
  // The «continue with similar tracks» setting.
  enabled: boolean
  online: boolean
  // The last fetch for this list failed or brought nothing new.
  exhausted: boolean
  // A fetch is running right now.
  fetching: boolean
  // Seeds already asked for this list.
  tried: ReadonlySet<string>
  isValidId?: (id: string) => boolean
}

// Whether similar tracks will still arrive for the current list (a fetch
// is running, due now, or due once the list gets to its last rows). Up next
// only promises them when this holds; the caller asks it when no tail rows
// are left to show.
export function tailComing<T extends OrderRow>(inp: TailComingInput<T>): boolean {
  if (!inp.enabled || inp.repeat !== 'off' || inp.exhausted) return false
  if (inp.fetching) return true
  if (!inp.online) return false
  const seed = tailSeed(inp)
  if (seed) return !inp.tried.has(seed) && (inp.isValidId ? inp.isValidId(seed) : true)
  // Nothing due yet. Inside the tail that means more rows are still ahead;
  // in the list a batch comes near its end, unless one is already there.
  if (inp.cursor?.tail) return false
  return inp.tail.length === 0
}

// Shuffle rounds with repeat 'all': true once every playable row that is
// not skipped (failed) has played, so the caller starts a new round.
export function shuffleRoundDone<T extends OrderRow>(
  list: readonly T[],
  played: ReadonlySet<string>,
  skipKeys?: ReadonlySet<string>
): boolean {
  for (const r of list) {
    if (!playable(r) || skipped(r, skipKeys)) continue
    if (!played.has(rowKeyOf(r))) return false
  }
  return true
}
