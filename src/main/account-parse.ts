// Parsers and decisions for the YouTube account picker.
//
// A browser can be signed in to several Google accounts. YouTube picks one by
// index (X-Goog-AuthUser / ?authuser=N); the order changes when the user
// signs in or out in the browser, so eCoda keys the choice by channel id and
// re-resolves the index on every reconnect.
//
// Pure module: no Electron or relative imports, so Node can load it directly
// in tests (scripts/test-account-parse.mjs). accounts.ts does the fetching.

import { createHash } from 'node:crypto'

export interface ParsedAccount {
  index: number
  // UC… channel id; '' when the menu is signed in but shows no channel.
  channelId: string
  name: string
  handle: string | null
  photo: string | null
  premium: boolean | null
}

export interface AccountInfo extends ParsedAccount {
  email: string | null
  // false: signed in, but neither a channel id nor an email to key the
  // choice by. Listed so the user sees it, never selectable.
  selectable?: boolean
}

export type AccountStatus =
  | 'loading'
  | 'ok'
  | 'needs-choice'
  | 'missing'
  | 'empty'
  | 'error'
  | 'not-connected'

const CHANNEL_ID_RE = /^UC[\w-]{20,30}$/
const EMAIL_KEY_RE = /^em:[0-9a-f]{16}$/

export function isChannelId(v: unknown): v is string {
  return typeof v === 'string' && CHANNEL_ID_RE.test(v)
}

// Key of an account: its channel id, or for a Google account without a
// YouTube channel a hash of its email (emailKey). The contract keeps the
// field name `channelId` for both.
export function isAccountKey(v: unknown): v is string {
  return typeof v === 'string' && (CHANNEL_ID_RE.test(v) || EMAIL_KEY_RE.test(v))
}

// Stable key for an account without a channel: 'em:' + the first 16 hex
// chars of sha256(lowercased email). The email itself is never stored.
export function emailKey(email: string): string {
  const hex = createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex')
  return `em:${hex.slice(0, 16)}`
}

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

// Follows a path of keys / array indices; undefined on any miss.
function dig(v: unknown, ...path: (string | number)[]): unknown {
  let cur: unknown = v
  for (const k of path) {
    if (typeof k === 'number') {
      if (!Array.isArray(cur)) return undefined
      cur = cur[k]
    } else {
      const r = rec(cur)
      if (!r) return undefined
      cur = r[k]
    }
  }
  return cur
}

// Text of a { runs: [{ text }] } or { simpleText } node; '' when absent.
export function runsText(v: unknown): string {
  const r = rec(v)
  if (!r) return ''
  if (typeof r.simpleText === 'string') return r.simpleText
  return arr(r.runs)
    .map((x) => {
      const t = rec(x)?.text
      return typeof t === 'string' ? t : ''
    })
    .join('')
}

// Avatar URLs come with a size suffix (`=s108-c-k-…`). Ask for 176 px so the
// settings card stays sharp on HiDPI. Non-https / unparsable → null.
export function upsizePhoto(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null
  let u = url.startsWith('//') ? `https:${url}` : url
  try {
    if (new URL(u).protocol !== 'https:') return null
  } catch {
    return null
  }
  u = u.replace(/=s\d+(?=-|$)/, '=s176')
  return u
}

export interface MenuItem {
  title: string
  // The item's navigation endpoint, serialised, for keyword matching.
  endpoint: string
  iconType: string | null
  browseId: string | null
  pageType: string | null
}

// compactLinkRenderer items of every multiPageMenuSectionRenderer section.
export function menuItems(popupRenderer: unknown): MenuItem[] {
  const out: MenuItem[] = []
  for (const s of arr(dig(popupRenderer, 'sections'))) {
    for (const it of arr(dig(s, 'multiPageMenuSectionRenderer', 'items'))) {
      const c = rec(dig(it, 'compactLinkRenderer'))
      if (!c) continue
      const nav = c.navigationEndpoint
      let endpoint = ''
      try {
        endpoint = JSON.stringify(nav ?? null)
      } catch {
        endpoint = ''
      }
      const browseId = dig(nav, 'browseEndpoint', 'browseId')
      const pageType = dig(
        nav,
        'browseEndpoint',
        'browseEndpointContextSupportedConfigs',
        'browseEndpointContextMusicConfig',
        'pageType'
      )
      const iconType = dig(c, 'icon', 'iconType')
      out.push({
        title: runsText(c.title),
        endpoint,
        iconType: typeof iconType === 'string' ? iconType : null,
        browseId: typeof browseId === 'string' ? browseId : null,
        pageType: typeof pageType === 'string' ? pageType : null
      })
    }
  }
  return out
}

// A non-Premium account's menu carries an upsell item ("Get Music Premium",
// localised, browseId SPunlimited). A Premium account (payer or family
// member) instead has "Paid memberships" (FEmemberships_and_purchases,
// MONETIZATION_ON). In regions where Premium isn't sold (Russia, found
// 2026-12-08) a non-Premium menu has NEITHER item, so the mere absence of
// the upsell must not count as Premium.
// shortcut: menu heuristic; a non-Premium account with other paid
// memberships in a no-Premium region would read as Premium. Revisit if YT
// renames these items or a reliable Premium flag turns up.
export function isPremiumFromMenu(items: MenuItem[]): boolean | null {
  if (items.length === 0) return null
  const upsell = items.some(
    (i) => i.title.toLowerCase().includes('premium') || /SPunlimited|premium/i.test(i.endpoint)
  )
  if (upsell) return false
  return items.some(
    (i) => i.browseId === 'FEmemberships_and_purchases' || i.iconType === 'MONETIZATION_ON'
  )
}

function channelIdFromItems(items: MenuItem[]): string {
  for (const i of items) {
    if (
      (i.iconType === 'ACCOUNT_BOX' || i.pageType === 'MUSIC_PAGE_TYPE_USER_CHANNEL') &&
      isChannelId(i.browseId)
    ) {
      return i.browseId
    }
  }
  return ''
}

// account/account_menu response for one X-Goog-AuthUser index. Returns null
// when that index is not signed in (the menu has no active-account header).
export function parseAccountMenu(json: unknown, index: number): ParsedAccount | null {
  const popup = dig(json, 'actions', 0, 'openPopupAction', 'popup', 'multiPageMenuRenderer')
  const header = rec(dig(popup, 'header', 'activeAccountHeaderRenderer'))
  if (!header) return null
  const items = menuItems(popup)
  const handle = runsText(header.channelHandle).trim()
  return {
    index,
    channelId: channelIdFromItems(items),
    name: runsText(header.accountName).trim(),
    handle: handle.startsWith('@') ? handle : null,
    photo: upsizePhoto(dig(header, 'accountPhoto', 'thumbnails', 0, 'url')),
    // Only reached for a signed-in menu, so `true` is never claimed for a
    // signed-out page that simply lacks the upsell.
    premium: isPremiumFromMenu(items)
  }
}

// account/accounts_list: the Google account's email from the section header.
export function parseAccountsListEmail(json: unknown): string | null {
  const header = dig(
    json,
    'actions',
    0,
    'getMultiPageMenuAction',
    'menu',
    'multiPageMenuRenderer',
    'sections',
    0,
    'accountSectionListRenderer',
    'header',
    'googleAccountHeaderRenderer'
  )
  const email = runsText(dig(header, 'email')).trim()
  return email.includes('@') ? email : null
}

// Index of the selected account among the discovered ones, or null.
// Entries that cannot be selected never match.
export function pickIndex(
  accounts: readonly { index: number; channelId: string; selectable?: boolean }[],
  selectedChannelId: string | null
): number | null {
  if (!selectedChannelId) return null
  const hit = accounts.find((a) => a.selectable !== false && a.channelId === selectedChannelId)
  return hit ? hit.index : null
}

export interface StatusDecision {
  status: AccountStatus
  // Index to use for all requests; null = keep the current one.
  activeIndex: number | null
  // Account to store as the selection (single account, nothing chosen yet).
  autoSelect: AccountInfo | null
  // 'error' because the walk stopped early on a rejected index and the
  // selected account was not among the indices before it.
  incomplete?: boolean
}

// What the discovery result means for the app. `accounts` holds every
// signed-in index (selectable or not). `complete` is true when the walk
// ended on a signed-out index (or the cap); false when YouTube rejected a
// later index, so accounts past it are unknown.
export function decideStatus(o: {
  connected: boolean
  accounts: readonly AccountInfo[]
  selectedChannelId: string | null
  failed: boolean
  complete: boolean
}): StatusDecision {
  if (!o.connected) return { status: 'not-connected', activeIndex: 0, autoSelect: null }
  if (o.failed) return { status: 'error', activeIndex: null, autoSelect: null }
  if (o.accounts.length === 0) {
    // The walk ended on index 0 itself: the browser has no signed-in
    // account. Not an error: the user has to sign in there.
    if (o.complete) return { status: 'empty', activeIndex: 0, autoSelect: null }
    return { status: 'error', activeIndex: null, autoSelect: null, incomplete: true }
  }
  if (o.selectedChannelId) {
    const idx = pickIndex(o.accounts, o.selectedChannelId)
    if (idx !== null) return { status: 'ok', activeIndex: idx, autoSelect: null }
    // The selected account may sit past the rejected index: only a complete
    // walk can say it is gone. Until then keep the current index.
    if (!o.complete) return { status: 'error', activeIndex: null, autoSelect: null, incomplete: true }
    // Never silent: keep working on the browser's default account and let
    // the renderer warn and offer the chooser.
    return { status: 'missing', activeIndex: 0, autoSelect: null }
  }
  const selectable = o.accounts.filter((a) => a.selectable !== false)
  // Auto-select only when the browser has exactly one signed-in account at
  // all: a second one without a channel still means a choice to make.
  if (o.complete && o.accounts.length === 1) {
    const only = o.accounts[0]
    return {
      status: 'ok',
      activeIndex: only.index,
      autoSelect: only.selectable !== false ? only : null
    }
  }
  // Nothing could be chosen anyway: stay on the browser's default account.
  if (selectable.length === 0) return { status: 'ok', activeIndex: 0, autoSelect: null }
  return { status: 'needs-choice', activeIndex: 0, autoSelect: null }
}

// Last 4 characters of a channel id, for logs. Email keys are hashes of an
// email and never go to the log.
export function idTail(channelId: string): string {
  if (!channelId) return '(none)'
  if (channelId.startsWith('em:')) return '(email key)'
  return `…${channelId.slice(-4)}`
}

// Discovery failed while requests point at a non-default index (`errCode` is
// the ECODA_ERR code of the failure, null when uncoded): worth one more try
// from index 0, because the proxy page loaded for a vanished account may
// carry no usable ytcfg. Only auth-shaped failures qualify; a network outage
// would fail on index 0 just the same.
export function shouldRetryOnDefaultIndex(errCode: string | null, activeIndex: number): boolean {
  return activeIndex > 0 && errCode === 'auth'
}
