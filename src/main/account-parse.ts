// Parsers and decisions for the YouTube account picker.
//
// A browser can be signed in to several Google accounts. YouTube picks one by
// index (X-Goog-AuthUser / ?authuser=N); the order changes when the user
// signs in or out in the browser, so eCoda keys the choice by channel id and
// re-resolves the index on every reconnect.
//
// Each Google account may own brand channels. They share the Google
// account's index and are reached by acting on behalf of their pageId
// (context.user.onBehalfOfUser + X-Goog-PageId). Discovery lists them right
// after their Google account; the selection key is the brand's own channel
// id, so a pick survives reordering just the same.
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
  // The Google account's email (brand channels carry their parent's).
  email: string | null
  // false: signed in, but neither a channel id nor an email to key the
  // choice by. Listed so the user sees it, never selectable.
  selectable?: boolean
  // Brand channel: its pageId (digits). The Google account itself: null.
  pageId: string | null
  // Brand channel: the key (channelId) of its Google account, null when
  // that account has no key. The Google account itself: null.
  parentKey: string | null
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
// Brand channel whose channel id could not be derived: keyed by its pageId.
const PAGE_KEY_RE = /^pg:\d{1,30}$/
const PAGE_ID_RE = /^\d{1,30}$/

export function isChannelId(v: unknown): v is string {
  return typeof v === 'string' && CHANNEL_ID_RE.test(v)
}

// Key of an account: its channel id, or for a Google account without a
// YouTube channel a hash of its email (emailKey), or for a brand channel
// without a usable channel id 'pg:' + its pageId (pageKey). The contract
// keeps the field name `channelId` for all of them.
export function isAccountKey(v: unknown): v is string {
  return typeof v === 'string' && (CHANNEL_ID_RE.test(v) || EMAIL_KEY_RE.test(v) || PAGE_KEY_RE.test(v))
}

export function pageKey(pageId: string): string {
  return `pg:${pageId}`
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

// account/account_menu for an index that IS signed in (responseContext
// logged_in=1) but whose menu has no active-account header. Seen live on a
// Mac Firefox (2026-12-08) for a Google account at index 2; the same index
// answered with a header a few minutes later. Name, handle and photo come
// from accounts_list (see discover in accounts.ts); premium and, when the
// menu links one, the channel come from the menu items.
export function parseHeaderlessMenu(json: unknown, index: number): ParsedAccount {
  const popup = dig(json, 'actions', 0, 'openPopupAction', 'popup', 'multiPageMenuRenderer')
  const items = menuItems(popup)
  return {
    index,
    channelId: channelIdFromItems(items),
    name: '',
    handle: null,
    photo: null,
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

export interface AccountsListIdentity {
  // UC… channel id ('' when none could be derived), or for a brand the
  // selection key: UC… when derivable, else 'pg:<pageId>'.
  channelId: string
  name: string
  handle: string | null
  photo: string | null
}

export interface AccountsListIdentities {
  email: string | null
  // The Google account's own identity (the item without a pageId).
  own: AccountsListIdentity | null
  // Its brand channels, in YouTube's order.
  brands: (AccountsListIdentity & { pageId: string })[]
}

// account/accounts_list for one index: the Google account's email and every
// identity of that Google account. Its items come one per identity: the
// account's own channel first (no pageIdToken), then each brand channel
// (pageIdToken.pageId). The channel id is 'UC' + offlineCacheKeyToken
// .clientCacheKey (verified live on both kinds). Disabled items are
// skipped, and so is a brand item without a valid pageId: it could not be
// acted for.
export function parseAccountsListIdentities(json: unknown): AccountsListIdentities {
  const section = rec(
    dig(
      json,
      'actions',
      0,
      'getMultiPageMenuAction',
      'menu',
      'multiPageMenuRenderer',
      'sections',
      0,
      'accountSectionListRenderer'
    )
  )
  const email = runsText(dig(section, 'header', 'googleAccountHeaderRenderer', 'email')).trim()
  const out: AccountsListIdentities = { email: email.includes('@') ? email : null, own: null, brands: [] }
  const seen = new Set<string>()
  for (const c of arr(section?.contents)) {
    for (const entry of arr(dig(c, 'accountItemSectionRenderer', 'contents'))) {
      const item = rec(dig(entry, 'accountItem'))
      if (!item || item.isDisabled === true) continue
      const tokens = arr(dig(item, 'serviceEndpoint', 'selectActiveIdentityEndpoint', 'supportedTokens'))
      let hasPageToken = false
      let pageId: string | null = null
      let cacheKey: string | null = null
      for (const t of tokens) {
        const pt = rec(dig(t, 'pageIdToken'))
        if (pt) {
          hasPageToken = true
          if (typeof pt.pageId === 'string' && PAGE_ID_RE.test(pt.pageId)) pageId = pt.pageId
        }
        const ck = dig(t, 'offlineCacheKeyToken', 'clientCacheKey')
        if (typeof ck === 'string') cacheKey = ck
      }
      const uc = cacheKey !== null && isChannelId(`UC${cacheKey}`) ? `UC${cacheKey}` : ''
      const handle = runsText(item.channelHandle).trim()
      const base = {
        name: runsText(item.accountName).trim(),
        handle: handle.startsWith('@') ? handle : null,
        photo: upsizePhoto(dig(item, 'accountPhoto', 'thumbnails', 0, 'url'))
      }
      if (!hasPageToken) {
        // A Google account without a YouTube channel still carries a cache key;
        // it is not a channel id, so the account stays keyed by its email.
        if (!out.own) out.own = { channelId: item.hasChannel === false ? '' : uc, ...base }
        continue
      }
      if (!pageId) continue
      const key = uc || pageKey(pageId)
      if (seen.has(key)) continue
      seen.add(key)
      out.brands.push({ channelId: key, pageId, ...base })
    }
  }
  return out
}

export interface PickedIdentity {
  index: number
  pageId: string | null
}

// Identity (index + brand pageId) of the selected account among the
// discovered ones, or null. Entries that cannot be selected never match.
export function pickIndex(
  accounts: readonly { index: number; channelId: string; selectable?: boolean; pageId?: string | null }[],
  selectedChannelId: string | null
): PickedIdentity | null {
  if (!selectedChannelId) return null
  const hit = accounts.find((a) => a.selectable !== false && a.channelId === selectedChannelId)
  return hit ? { index: hit.index, pageId: hit.pageId ?? null } : null
}

export interface StatusDecision {
  status: AccountStatus
  // Index to use for all requests; null = keep the current identity.
  activeIndex: number | null
  // Brand pageId to act for along with activeIndex (null = the Google
  // account itself). Meaningless when activeIndex is null.
  activePageId: string | null
  // Account to store as the selection (single account, nothing chosen yet).
  autoSelect: AccountInfo | null
  // 'error' because the walk stopped early on a rejected index and the
  // selected account was not among the indices before it.
  incomplete?: boolean
}

// What the discovery result means for the app. `accounts` holds every
// signed-in index (selectable or not). `complete` is true when the walk
// ended on a signed-out index (or the cap); false when YouTube rejected a
// later index, so accounts past it are unknown. `brandsComplete` (default
// true) is false when some index's brand channels could not be read
// (accounts_list failed): a selected brand not found is then not 'missing'.
// `selectedIsBrand`: the saved selection is a brand channel (it carries a
// pageId or a 'pg:' key). Only then do missing brand lists matter, and only
// a brand entry (with a pageId) can stand for it: a Google-account entry
// carrying the same channel id (account_menu showed the active brand while
// accounts_list failed) is not the brand.
export function decideStatus(o: {
  connected: boolean
  accounts: readonly AccountInfo[]
  selectedChannelId: string | null
  failed: boolean
  complete: boolean
  brandsComplete?: boolean
  selectedIsBrand?: boolean
}): StatusDecision {
  const keep = (status: AccountStatus, incomplete?: boolean): StatusDecision =>
    incomplete
      ? { status, activeIndex: null, activePageId: null, autoSelect: null, incomplete: true }
      : { status, activeIndex: null, activePageId: null, autoSelect: null }
  const at = (status: AccountStatus, index: number, pageId: string | null = null): StatusDecision => ({
    status,
    activeIndex: index,
    activePageId: pageId,
    autoSelect: null
  })
  if (!o.connected) return at('not-connected', 0)
  if (o.failed) return keep('error')
  if (o.accounts.length === 0) {
    // The walk ended on index 0 itself: the browser has no signed-in
    // account. Not an error: the user has to sign in there.
    if (o.complete) return at('empty', 0)
    return keep('error', true)
  }
  if (o.selectedChannelId) {
    const hit = pickIndex(o.accounts, o.selectedChannelId)
    if (hit !== null) {
      if (o.selectedIsBrand && hit.pageId === null) return keep('error', true)
      return at('ok', hit.index, hit.pageId)
    }
    // The selected account may sit past the rejected index (or be a brand
    // of an index whose list failed): only a complete walk can say it is
    // gone. Until then keep the current identity.
    // With brand lists missing, a Google-account entry may also carry the
    // active brand's channel id (account_menu showed the brand), so even a
    // Google-account selection can't be declared gone.
    if (!o.complete || o.brandsComplete === false) return keep('error', true)
    // Never silent: keep working on the browser's default account and let
    // the renderer warn and offer the chooser.
    return at('missing', 0)
  }
  // Brand channels are not separate sign-ins: count the Google accounts.
  const google = o.accounts.filter((a) => !a.pageId)
  // Auto-select only when the browser has exactly one signed-in Google
  // account at all: a second one without a channel still means a choice to
  // make. Its own identity is picked; a brand can be chosen in Settings.
  if (o.complete && google.length === 1) {
    const only = google[0]
    // Without the brand lists the entry's key may be the active brand's
    // channel id: use the index now, save the choice on a later full walk.
    const sure = o.brandsComplete !== false && only.selectable !== false
    return { ...at('ok', only.index), autoSelect: sure ? only : null }
  }
  // Nothing could be chosen anyway: stay on the browser's default account.
  if (!o.accounts.some((a) => a.selectable !== false)) return at('ok', 0)
  return at('needs-choice', 0)
}

// Last 4 characters of a channel id, for logs. Email keys are hashes of an
// email and never go to the log.
export function idTail(channelId: string): string {
  if (!channelId) return '(none)'
  if (channelId.startsWith('em:')) return '(email key)'
  if (channelId.startsWith('pg:')) return '(page key)'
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
