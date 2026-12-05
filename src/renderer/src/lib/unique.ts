// De-duplication of lists that come from YouTube. Nothing guarantees that a
// shelf lists an item once, that a search returns a video once or that two
// shelves have different titles, while a keyed {#each} in Svelte 5 throws on
// a duplicate key (in production too). Erasable TS only, no imports: loaded
// directly by `node scripts/test-renderer-lib.mjs`.

// First occurrence wins; order is kept. Items without a key are kept.
export function uniqueBy<T>(items: readonly T[], key: (item: T) => string | undefined | null): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const it of items) {
    const k = key(it)
    if (k) {
      if (seen.has(k)) continue
      seen.add(k)
    }
    out.push(it)
  }
  return out
}

// Sections (home shelves, artist shelves) with duplicate items dropped
// inside each one. Section titles may still repeat (two untitled shelves):
// the markup keys sections by index.
export function uniqueSectionItems<S extends { items: readonly { id: string }[] }>(sections: readonly S[]): S[] {
  return sections.map((s) => {
    const items = uniqueBy(s.items, (i) => i.id)
    return items.length === s.items.length ? s : { ...s, items }
  })
}
