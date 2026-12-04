// Pure settings helpers. No imports, so Node can test them directly:
// node scripts/test-update-logic.mjs

export type DefaultTab = 'home' | 'library' | 'downloaded'

// The start view. 'search' (offered before 1.8.0) and anything unknown
// fall back to 'home'.
export function normalizeDefaultTab(raw: unknown): DefaultTab {
  return raw === 'library' || raw === 'downloaded' ? raw : 'home'
}
