// Pure settings helpers. No imports, so Node can test them directly:
// node scripts/test-update-logic.mjs

export type DefaultTab = 'home' | 'library' | 'downloaded'

// The start view. 'search' (offered before 1.8.0) and anything unknown
// fall back to 'home'.
export function normalizeDefaultTab(raw: unknown): DefaultTab {
  return raw === 'library' || raw === 'downloaded' ? raw : 'home'
}

// «Продолжать похожими треками». On unless explicitly turned off, so a
// config written before 1.10 (no key) reads as on.
export function readAutoContinue(raw: unknown): boolean {
  return raw !== false
}

// Only a real `true` turns it on; anything else stored is off.
export function normalizeAutoContinue(raw: unknown): boolean {
  return raw === true
}

// «Записывать прослушивания в историю YouTube». On unless explicitly turned
// off, so a config written before 1.11 (no key) reads as on.
export function readReportHistory(raw: unknown): boolean {
  return raw !== false
}

// Only a real `true` turns it on; anything else stored is off.
export function normalizeReportHistory(raw: unknown): boolean {
  return raw === true
}
