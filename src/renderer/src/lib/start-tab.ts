// Start-tab setting: which view opens when the app starts.
// Pure helpers, no imports, so scripts/test-settings-ui.mjs can load them in Node.

export type StartTab = 'home' | 'library' | 'downloaded'

const START_TABS: readonly StartTab[] = ['home', 'library', 'downloaded']

// 'search' was a start tab before 1.8.0. It and anything unknown map to 'home'.
export function normalizeStartTab(raw: unknown): StartTab {
  return typeof raw === 'string' && (START_TABS as readonly string[]).includes(raw)
    ? (raw as StartTab)
    : 'home'
}

export type StartEntry = { kind: 'home' } | { kind: 'library' } | { kind: 'playlist'; id: string }

// The Downloaded tab is a playlist view; its id is passed in so this file
// does not depend on App constants.
export function startEntry(tab: StartTab, downloadedId: string): StartEntry {
  if (tab === 'downloaded') return { kind: 'playlist', id: downloadedId }
  if (tab === 'library') return { kind: 'library' }
  return { kind: 'home' }
}
