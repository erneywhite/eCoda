// "Latest request wins" guard for async loaders. Each load takes a ticket;
// after every await the loader checks the ticket is still current before
// writing state, so a slow response for an older request is dropped.

export interface Ticket {
  readonly id: number
  isCurrent(): boolean
}

export interface Latest {
  begin(): Ticket
  invalidate(): void
  readonly current: number
}

export function createLatest(): Latest {
  let gen = 0
  return {
    begin() {
      const id = ++gen
      return { id, isCurrent: () => id === gen }
    },
    invalidate() {
      gen++
    },
    get current() {
      return gen
    }
  }
}
