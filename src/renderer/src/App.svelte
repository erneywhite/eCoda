<script lang="ts">
  import { onMount, tick, untrack, type Snippet } from 'svelte'
  // Animation primitives. `flip` smooths track-list reorders (drag +
  // reshuffle + reset all trigger a SubArray swap that flip animates
  // from old → new positions). `fade` + `scale` polish view changes
  // and the context-menu pop. quintOut is the easing used by YT and
  // most modern UIs — fast tail, settles softly without overshoot.
  import { flip } from 'svelte/animate'
  import { fade, scale } from 'svelte/transition'
  import { prefersReducedMotion } from 'svelte/motion'
  import { SvelteSet } from 'svelte/reactivity'
  import { BRAND_PALETTE, analyzeCover, type CoverPalette } from './cover-palette'
  import { quintOut } from 'svelte/easing'
  import wordmark from './assets/wordmark.png'
  import { translate, translateCount, pluralRu, LANG_LABELS, type Lang } from './i18n'
  import {
    dialogFocus,
    menuNavIndex,
    rememberFocus,
    toastDuration,
    topDialog,
    type FocusReturn
  } from './lib/dialog-focus'
  import { emptyPlaylistKind, type EmptyPlaylistKind } from './lib/empty-playlist'
  import {
    cursorFor,
    cursorForAny,
    filterTailRows,
    listUpcoming,
    locateCursor,
    pickNext,
    pickPrevInList,
    pickShuffleIndex,
    rebaseCursor,
    rowKeyOf,
    shuffleRoundDone,
    tailComing,
    tailSeed,
    tailUpcoming,
    type ListCursor,
    type Pick as OrderPick
  } from './lib/playback-order'
  import {
    CONFIRM_PLAY_SECONDS,
    EXPIRY_MARGIN_MS,
    STALL_TIMEOUT_MS,
    autoSkipDecision,
    classifyMediaError,
    decideRecovery,
    recoveryOnExplicitPlay,
    type RecoveryState
  } from './lib/playback-recovery'
  import { createLatest } from './lib/latest'
  import { canKeepView, radioRetryAutoplay, type RadioLoadRecord } from './lib/playlist-reload'
  import { errorKeys, humanizeError, type ErrorContext, type HumanError } from './lib/human-error'
  import {
    activatesSpan,
    modHotkeysAllowed,
    plainArrowsSeek,
    spaceTogglesPlay,
    targetKind,
    type KeyTargetInfo
  } from './lib/hotkeys'
  import { isDownloadable, pendingDownloads } from './lib/track-filters'
  import { uniqueBy, uniqueSectionItems } from './lib/unique'
  import { normalizeStartTab, startEntry, type StartTab } from './lib/start-tab'
  import { updateDot, updateView, type UpdateAction } from './lib/update-view'
  import {
    ANALYSER_MAX_DB,
    ANALYSER_MIN_DB,
    analyserRange,
    applyAnalyserRange,
    spectrumSilent,
    toBands,
    zeroBands
  } from './lib/spectrum'
  import {
    SPECTRUM_INTERVAL_MS,
    WIDGET_HEARTBEAT_MS,
    WIDGET_PRESET_CAP,
    WIDGET_PRESET_NAME_MAX,
    WIDGET_SLIDER_THROTTLE_MS,
    WIDGET_VIEWS,
    cleanPresetName,
    createThrottle,
    defaultPresetName,
    hiResCover,
    lookEquals,
    needsFullResend,
    nowPlayingKey,
    obsSize,
    normalizeColorInput,
    presetSwatch,
    previewFit,
    spectrumWanted,
    swatchCss,
    widgetBase,
    widgetColorRows,
    widgetStatusLine,
    withPosition,
    type Throttle,
    type WidgetNowPlayingBase
  } from './lib/widget-view'
  import {
    beginPlay,
    createPlayCount,
    notePlayProgress,
    settleOutgoing,
    type CountedPlay
  } from './lib/play-count'
  import {
    accountKey,
    accountView,
    chooserTrigger,
    initialOf,
    isBrand,
    isSelectable,
    premiumChipKey,
    settledStatus,
    type AccountGroup,
    type AccountInfo,
    type AccountState,
    type AccountStatus
  } from './lib/account-view'
  import {
    lastUsedNote,
    profileChoiceSettled,
    profileChooserTrigger,
    profileView,
    settledProfileStatus,
    type BrowserProfile,
    type ProfileState,
    type ProfileStatus
  } from './lib/profile-view'
  import type {
    ArtistView,
    CacheVerifyResult,
    DownloadProgress,
    HomeItem,
    HomeSection,
    LastSession,
    PinnedPlaylist,
    PlaylistOverride,
    PlaylistView,
    RecentPlaylist,
    RepeatMode,
    ResolvedAudio,
    SearchResult,
    SessionTrack,
    UpdateState,
    WidgetPreset,
    WidgetSettings,
    WidgetStatus,
    WidgetView,
    YtdlpCheckResult,
    YtdlpVersionInfo
  } from '../../preload/index.d'

  type View = 'home' | 'search' | 'playlist' | 'library' | 'settings' | 'artist'
  type PlayStatus = 'idle' | 'resolving' | 'playing' | 'error'

  // ---- auth state -----------------------------------------------------------
  let connectedBrowser = $state<string | null>(null)
  // True on macOS — the renderer hides its right-side custom window
  // controls there (the OS traffic lights cover min/max/close) and
  // pads the header left so the wordmark doesn't sit under them.
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform)
  // True when the OS-level window is maximized — drives the custom
  // titlebar's restore/maximize icon swap. Seeded on mount + kept in
  // sync via window:maximize-changed pushes from main.
  let windowMaximized = $state(false)
  // Mini-player mode. When active, the main layout (header + sidebar
  // + content + full player bar) is replaced by a compact draggable
  // always-on-top widget. Two layouts: 'compact' (horizontal pill) +
  // 'square' (cover-focused vertical card). Toggle button swaps
  // between them; restore button exits back to full mode. State is
  // mirrored from main via window:mini-changed pushes so the OS-side
  // resize and the renderer-side layout swap stay in sync.
  let miniMode = $state(false)
  let miniLayout = $state<'compact' | 'square'>('compact')
  let browsers = $state<{ id: string; name: string }[]>([])
  let connecting = $state<string | null>(null)
  // macOS Full Disk Access prompt — set when the browser's data dir can't be
  // read (connect returned 'needs-access', or the startup reconnect flagged
  // it). Holds the browser's display name for the message.
  let accessDialog = $state<{ browser: string } | null>(null)

  async function openAccessSettings(): Promise<void> {
    await window.api.auth.openAccessSettings()
  }

  async function relaunchApp(): Promise<void> {
    await window.api.auth.relaunch()
  }
  let connectError = $state('')

  // ---- navigation -----------------------------------------------------------
  // Browser-style back/forward over a history stack of HistoryEntry. The
  // `view` variable is derived from the current entry but we keep it as
  // a $state for the existing template to read.
  type HistoryEntry =
    | { kind: 'home' }
    | { kind: 'search' }
    | { kind: 'library' }
    | { kind: 'playlist'; id: string }
    | { kind: 'artist'; id: string }
    | { kind: 'settings' }

  let view = $state<View>('home')
  let historyStack = $state<HistoryEntry[]>([{ kind: 'home' }])
  let historyIndex = $state(0)

  const canBack = $derived(historyIndex > 0)
  const canForward = $derived(historyIndex < historyStack.length - 1)

  // Push a new entry. Discards any forward history (matching browser
  // semantics — once you navigate from a back-stack point, the forward
  // trail is gone). No-op if the entry is identical to the current one
  // so re-clicking the active sidebar tab doesn't pile up dupes.
  function navigate(entry: HistoryEntry): void {
    const current = historyStack[historyIndex]
    // No-op when re-clicking the active tab/playlist/artist — re-pushing
    // the same id would pile up dupes in the back-stack. The id check
    // covers both playlist and artist (both carry one).
    if (current && current.kind === entry.kind) {
      const sameTarget =
        (entry.kind !== 'playlist' && entry.kind !== 'artist') ||
        ((current.kind === 'playlist' || current.kind === 'artist') &&
          current.id === (entry as { id: string }).id)
      if (sameTarget) {
        applyEntry(entry)
        return
      }
    }
    historyStack = [...historyStack.slice(0, historyIndex + 1), entry]
    historyIndex = historyStack.length - 1
    applyEntry(entry)
  }

  // A dialog, the add-to-playlist modal or the context menu is open:
  // history navigation would change the view (and openPlaylistId) under
  // it, so a confirm would act on another playlist than the one it asked
  // about.
  function modalOpen(): boolean {
    return !!(confirmDialog || addModal || accessDialog || accountChooser || profileChooser || ctxMenu)
  }

  function goBack(): void {
    if (!canBack || modalOpen()) return
    historyIndex--
    applyEntry(historyStack[historyIndex])
  }

  function goForward(): void {
    if (!canForward || modalOpen()) return
    historyIndex++
    applyEntry(historyStack[historyIndex])
  }

  function applyEntry(entry: HistoryEntry): void {
    view = entry.kind
    if (entry.kind === 'home') {
      if (!homeSections && !homeLoading) void loadHome()
    } else if (entry.kind === 'library') {
      if (!libraryPlaylists && !libraryLoading) void loadLibraryData()
    } else if (entry.kind === 'playlist') {
      // If we're returning to a playlist we already loaded, the existing
      // playlistView is what we want. Only re-fetch when navigating to a
      // different id. Downloaded is the exception — it's a synthetic
      // virtual playlist whose contents may have changed between visits
      // (user downloaded/deleted tracks elsewhere), so always refresh.
      // Radio is a per-click ephemeral list — only refresh when the seed
      // (or the id) changed.
      if (entry.id === DOWNLOADED_ID || openPlaylistId !== entry.id) {
        void loadPlaylistData(entry.id)
      }
    } else if (entry.kind === 'artist') {
      // Refresh only when the channelId actually changed — the artist
      // view's state (header + sections) is heavy enough that we don't
      // want to rebuild it just to return after a back/forward hop.
      if (openArtistId !== entry.id) {
        void loadArtistData(entry.id)
      }
    } else if (entry.kind === 'settings') {
      void loadSettings()
    }
  }

  // ---- home view ------------------------------------------------------------
  let homeSections = $state<HomeSection[] | null>(null)
  let homeLoading = $state(false)
  let homeError = $state<HumanError | null>(null)

  // ---- empty states -----------------------------------------------------------
  // One pattern for every "nothing here" view (the emptyState snippet): an
  // icon in a circle, a heading, one line of text and up to two buttons.
  interface EmptyAction {
    label: string
    onClick: () => void
    primary?: boolean
  }
  // Stroke icons, 24x24 viewBox, one path each.
  const EMPTY_ICONS = {
    heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
    download: 'M12 4v11m0 0-4-4m4 4 4-4M5 20h14',
    offline: 'M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0M3 3l18 18',
    search: 'M4 11a7 7 0 1 0 14 0a7 7 0 1 0-14 0M20 20l-4-4',
    playlist: 'M4 6h10M4 11h10M4 16h6M17 17.5V5l4-1M17 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
    radio:
      'M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
    library: 'M5 4v16M10 4v16M15 4l5 16',
    home: 'M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z',
    artist: 'M8 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0M4 21a8 8 0 0 1 16 0'
  }

  function focusSearch(): void {
    topSearchEl?.focus()
    topSearchEl?.select()
  }

  function clearSearch(): void {
    query = ''
    searchedQuery = ''
    searchResults = []
    searched = false
    searchError = null
    focusSearch()
  }

  function openDownloaded(): void {
    navigate({ kind: 'playlist', id: DOWNLOADED_ID })
  }

  // Home failed because the network was down: load it again as soon as the
  // connection comes back, if Home is what's on screen.
  onMount(() => {
    const onOnline = (): void => {
      online = true
      if (view === 'home' && homeError?.kind === 'offline') void loadHome({ force: true })
      // Ask for the editable list again (the empty-playlist screen).
      if (editableFailed && editablePlaylistIds === null) editableFailed = false
    }
    const onOffline = (): void => {
      online = false
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  })

  // ---- search view ----------------------------------------------------------
  let query = $state('')
  // The query the current results belong to (the field may have been
  // edited since) — shown in the results heading.
  let searchedQuery = $state('')
  let searching = $state(false)
  let searchError = $state<HumanError | null>(null)
  let searchResults = $state<SearchResult[]>([])
  let searched = $state(false)

  // ---- playlist view --------------------------------------------------------
  // Special id for the synthetic "Downloaded" virtual playlist. Anything
  // that compares against this constant is doing the right thing — the
  // value just needs to be unique vs every InnerTube playlist id.
  const DOWNLOADED_ID = 'DOWNLOADED'
  function isDownloadedId(id: string | null): boolean {
    return id === DOWNLOADED_ID
  }

  let openPlaylistId = $state<string | null>(null)
  let playlistView = $state<PlaylistView | null>(null)
  let playlistLoading = $state(false)
  let playlistError = $state<HumanError | null>(null)
  // A continuation page failed: the open list is incomplete. The header
  // shows a notice with Retry, and nothing is saved from such a list.
  let playlistPartial = $state(false)

  // ---- artist view ----------------------------------------------------------
  // Lives alongside playlist state so the renderer can show either
  // independently. Cleared on auth disconnect alongside the other
  // view caches.
  let openArtistId = $state<string | null>(null)
  let artistView = $state<ArtistView | null>(null)
  let artistLoading = $state(false)
  let artistError = $state<HumanError | null>(null)

  // ---- stale-response guards ----------------------------------------------
  // One ticket source per view loader: a response that lands after a newer
  // load started (or after resetLoaders) is dropped instead of overwriting
  // what the user is looking at now. Plain values, not reactive.
  const homeLoad = createLatest()
  const libraryLoad = createLatest()
  const searchLoad = createLatest()
  const playlistLoad = createLatest()
  const artistLoad = createLatest()
  function resetLoaders(): void {
    homeLoad.invalidate()
    libraryLoad.invalidate()
    searchLoad.invalidate()
    playlistLoad.invalidate()
    artistLoad.invalidate()
    homeLoading = false
    libraryLoading = false
    searching = false
    playlistLoading = false
    artistLoading = false
  }

  // ---- per-playlist override state (reshuffle / pin / drag) --------------
  // Set of pinned row-ids in the currently-open playlist. Rows live in
  // this set by their unique key (setVideoId, falling back to videoId
  // for surfaces without setVideoId — e.g. the Downloaded virtual list).
  // Reshuffle leaves pinned rows where they are and reflows the rest.
  // Re-loaded from config on every playlist open.
  let playlistPinned = $state<Set<string>>(new Set())
  // True when the open playlist has a saved override (the user has
  // reshuffled / dragged / pinned at some point). Drives the visibility
  // of the "Reset to default order" button — no point showing it when
  // YT's natural order is already what's on screen.
  let hasPlaylistOverride = $state(false)
  // Drag state for the playlist track list. dragIndex = the index of
  // the row being dragged; dragOverIndex = the row currently under the
  // cursor (used to render a visual drop indicator).
  let dragIndex = $state<number | null>(null)
  let dragOverIndex = $state<number | null>(null)

  // The key used to identify a row in pin / order persistence. For YT
  // playlists this is the row-id YT itself uses; for the Downloaded
  // virtual playlist where setVideoId isn't available, fall back to
  // videoId — duplicates in Downloaded would have collapsed already
  // during the manifest's videoId-keyed dedup, so this is safe.
  function rowKey(t: SearchResult): string {
    return rowKeyOf(t)
  }

  // Playlists that show newest-first by nature — when YT adds a row,
  // it should land at the TOP of our stored order, not the bottom.
  // Library card "Liked Music" sorts newest like first; our Downloaded
  // virtual playlist sorts newest download first.
  function isPrependPlaylist(id: string | null): boolean {
    return id != null && (isLikedMusicId(id) || isDownloadedId(id))
  }

  // Applies a stored override to YT's natural track list. Drops rows
  // YT no longer returns (track was removed from the playlist) and
  // injects rows YT returns but the override hasn't seen yet (track
  // was added). New rows go to the top for prepend-lists, to the
  // bottom otherwise.
  function applyOverride(
    ytTracks: SearchResult[],
    override: PlaylistOverride | null,
    playlistId: string | null
  ): SearchResult[] {
    if (!override) return ytTracks
    const ytByKey = new Map<string, SearchResult>()
    for (const t of ytTracks) ytByKey.set(rowKey(t), t)

    // Walk override.order, dropping entries no longer in YT.
    const ordered: SearchResult[] = []
    const orderedKeys = new Set<string>()
    for (const k of override.order) {
      const t = ytByKey.get(k)
      if (t) {
        ordered.push(t)
        orderedKeys.add(k)
      }
    }
    // New rows YT returned that the override doesn't have yet.
    const added: SearchResult[] = []
    for (const t of ytTracks) {
      if (!orderedKeys.has(rowKey(t))) added.push(t)
    }
    return isPrependPlaylist(playlistId) ? [...added, ...ordered] : [...ordered, ...added]
  }

  // Builds a PlaylistOverride from the current display order + pinned set.
  // Stored on every action that changes the order (reshuffle / pin /
  // drag) so the next playlist open reproduces what the user saw.
  async function savePlaylistOverride(): Promise<void> {
    if (!openPlaylistId || !playlistView) return
    // Radio is ephemeral — no point persisting an override against a
    // RADIO_<id> key the next session won't re-derive the same way.
    if (isRadioId(openPlaylistId)) return
    const id = openPlaylistId
    let order = playlistView.tracks.map(rowKey)
    let pinned = order.filter((k) => playlistPinned.has(k))
    const prependOnAdd = isPrependPlaylist(id)
    try {
      // An incomplete list (a continuation page failed) must not rewrite
      // the saved order: the rows that didn't load keep their saved place
      // after the visible ones, and their pins stay.
      if (playlistPartial) {
        const prev = await window.api.settings.getPlaylistOverride(id)
        if (!prev) {
          // No saved order to fall back on: an order built from the loaded
          // rows alone would make every unloaded row look "new" on the next
          // full load (and jump to the top of prepend lists). The change
          // stays for this view only.
          showToast(t('playlist.partialNotSaved'))
          return
        }
        const shown = new Set(order)
        order = [...order, ...prev.order.filter((k) => !shown.has(k))]
        pinned = [...pinned, ...prev.pinned.filter((k) => !shown.has(k))]
      }
      await window.api.settings.setPlaylistOverride(id, {
        order,
        pinned,
        prependOnAdd
      })
      if (openPlaylistId === id) hasPlaylistOverride = true
    } catch (err) {
      console.warn('savePlaylistOverride failed', err)
    }
  }

  // Drop the override entirely for the currently-open playlist. Next
  // load (which we trigger here) shows YT's natural order, fresh. The
  // confirm dialog guards against accidentally throwing away pins +
  // reshuffles that took the streamer hours to set up.
  async function resetPlaylistOrder(): Promise<void> {
    // Captured before the confirm: the reset applies to the playlist the
    // user was asked about, never to one opened meanwhile.
    const id = openPlaylistId
    if (!id || !hasPlaylistOverride) return
    const ok = await askConfirm(t('playlist.resetConfirm'), { danger: true })
    if (!ok || openPlaylistId !== id) return
    try {
      await window.api.settings.setPlaylistOverride(id, null)
    } catch (err) {
      console.warn('resetPlaylistOrder failed', err)
      return
    }
    // Saved; the view only follows if it still shows that playlist.
    if (openPlaylistId !== id) return
    hasPlaylistOverride = false
    playlistPinned = new Set()
    // Snapshot the currently-visible cover + title into playlistFallback
    // before the re-fetch. Otherwise Liked Music — whose /browse header
    // sometimes doesn't carry a thumbnail — would render with a blank
    // cover for the second between reset and the next user navigation.
    if (playlistView) {
      playlistFallback = {
        title: playlistView.title,
        thumbnail: playlistView.thumbnail
      }
    }
    // Force loadPlaylistData to re-fetch (it short-circuits when
    // openPlaylistId matches the id arg, but the Downloaded virtual
    // playlist always re-fetches anyway and YT playlists are cheap
    // enough on the page-proxy).
    openPlaylistId = null
    await loadPlaylistData(id)
    syncPlayingSourceList()
  }

  // Fisher-Yates over the non-pinned subset, then reassemble with
  // pinned rows back at their original indices. The streamer's intro
  // stays at position 0 across reshuffles as long as it's pinned.
  function reshuffleTracks(tracks: SearchResult[], pinned: Set<string>): SearchResult[] {
    const pinnedByIndex = new Map<number, SearchResult>()
    const unpinned: SearchResult[] = []
    tracks.forEach((t, i) => {
      if (pinned.has(rowKey(t))) pinnedByIndex.set(i, t)
      else unpinned.push(t)
    })
    // Fisher-Yates on the unpinned slice.
    for (let i = unpinned.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[unpinned[i], unpinned[j]] = [unpinned[j], unpinned[i]]
    }
    const result: SearchResult[] = new Array(tracks.length)
    let cursor = 0
    for (let i = 0; i < tracks.length; i++) {
      if (pinnedByIndex.has(i)) result[i] = pinnedByIndex.get(i)!
      else result[i] = unpinned[cursor++]
    }
    return result
  }

  // ---- cover colour (1.6.0) -------------------------------------------------
  // The accent follows the playing track's cover (cover-palette.ts) and the
  // window background is that cover, heavily blurred (.cover-backdrop in the
  // markup). Brand violet whenever nothing is loaded or the cover is
  // greyscale / unreachable. Replaces the old 8-palette theme picker.
  // The current accent as '#rrggbb', for the OBS widget (the CSS custom
  // property is the source of truth for the UI itself).
  let accentHex = $state(BRAND_PALETTE.accent)
  function applyPalette(p: CoverPalette): void {
    accentHex = p.accent
    const r = document.documentElement.style
    r.setProperty('--accent', p.accent)
    r.setProperty('--accent-2', p.accent2)
    r.setProperty('--accent-rgb', p.accentRgb)
  }

  // ---- i18n (UI language) --------------------------------------------------
  // The translate helper is parameterised by `lang`; calling t() inside
  // the template re-evaluates whenever lang changes, so flipping the
  // switcher updates every visible string instantly.
  let lang = $state<Lang>('ru')
  function t(key: string, vars?: Record<string, string | number>): string {
    return translate(lang, key, vars)
  }
  // Counted phrase with the right plural form: tc('count.tracks', 21).
  function tc(base: string, n: number, vars?: Record<string, string | number>): string {
    return translateCount(lang, base, n, vars)
  }
  async function changeLang(next: Lang): Promise<void> {
    lang = next
    await window.api.settings.setLang(next)
    // Drop the locale-bound caches so the next visit to Home / Library /
    // a playlist re-fetches with the new hl/gl. Pinned snapshots stay
    // because they were saved by the user explicitly and might be in
    // either language.
    homeSections = null
    libraryPlaylists = null
    playlistView = null
    openPlaylistId = null
    // If the user is currently looking at any of those views, reload now.
    if (view === 'home') void loadHome()
    else if (view === 'library') void loadLibraryData()
  }

  // ---- app updates ---------------------------------------------------------
  // Main owns the update state machine and pushes full snapshots; the
  // renderer only renders them (About block, sidebar + tab dot).
  let updateState = $state<UpdateState | null>(null)
  const updUi = $derived(updateView(updateState))
  const updDot = $derived(updateDot(updateState))
  // Humanized once per snapshot (presentError logs), not on every render.
  const updErrorText = $derived(
    updUi.tone === 'error' && updateState?.error
      ? errText(presentError(updateState.error, 'updater'))
      : null
  )

  async function runUpdateAction(a: UpdateAction): Promise<void> {
    if (a === 'check') {
      updateState = await window.api.updater.check()
    } else if (a === 'install') {
      // The app disappears for up to a minute while the installer runs; say
      // so first, or it looks like it just closed.
      const ok = await askConfirm(t('update.installConfirm'), {
        confirmLabel: t('update.installConfirmOk')
      })
      if (!ok) return
      await window.api.updater.install()
    }
  }

  async function toggleAutoUpdate(): Promise<void> {
    if (!updateState) return
    const next = !updateState.autoUpdate
    updateState = { ...updateState, autoUpdate: next }
    updateState = await window.api.updater.setAutoUpdate(next)
  }

  // Hint text for the update block. checkedAt carries raw ms in vars.at.
  function updHintText(h: { key: string; vars?: Record<string, string | number> }): string {
    if (h.key === 'settings.update.checkedAt' && typeof h.vars?.at === 'number') {
      return t(h.key, { when: formatCheckedAt(h.vars.at) })
    }
    return t(h.key, h.vars)
  }

  // ---- settings sections ----------------------------------------------------
  // The open section lives in component memory only: it survives leaving
  // Settings and coming back, and is not part of the history stack.
  type SettingsSection = 'general' | 'sound' | 'downloads' | 'keys' | 'stream' | 'account' | 'about'
  const SETTINGS_SECTIONS: SettingsSection[] = [
    'general',
    'sound',
    'downloads',
    'keys',
    'stream',
    'account',
    'about'
  ]
  let settingsSection = $state<SettingsSection>('general')

  function openSettings(section?: SettingsSection): void {
    if (section) settingsSection = section
    navigate({ kind: 'settings' })
  }

  // yt-dlp keeps itself fresh in the background (main/ytdlp-updater.ts);
  // the Updates card shows the running version and offers a manual check.
  let ytdlpInfo = $state<YtdlpVersionInfo | null>(null)
  let ytdlpChecking = $state(false)
  let ytdlpResult = $state<YtdlpCheckResult | null>(null)
  let ytdlpError = $state<HumanError | null>(null)

  async function checkYtdlpNow(): Promise<void> {
    ytdlpChecking = true
    ytdlpResult = null
    ytdlpError = null
    try {
      const { result, info } = await window.api.ytdlp.check()
      ytdlpResult = result
      ytdlpInfo = info
      if (result.kind === 'error') ytdlpError = presentError(result.message, 'ytdlp')
    } catch (err) {
      ytdlpError = presentError(err, 'ytdlp')
      ytdlpResult = { kind: 'error', message: ytdlpError.raw }
    } finally {
      ytdlpChecking = false
    }
  }

  function formatCheckedAt(ts: number): string {
    return new Date(ts).toLocaleString(lang === 'ru' ? 'ru-RU' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short'
    })
  }

  // ---- pinned playlists (sidebar shortcuts under Library) ------------------
  let pinnedPlaylists = $state<PinnedPlaylist[]>([])

  async function loadPinned(): Promise<void> {
    pinnedPlaylists = await window.api.settings.getPinned()
  }

  function isPinned(id: string | null): boolean {
    if (!id) return false
    return pinnedPlaylists.some((p) => p.id === id)
  }
  function isLikedMusicId(id: string | null): boolean {
    return id === 'LM' || id === 'VLLM'
  }

  // Pin or unpin the currently-open playlist. Liked Music is special — it's
  // always pinned, so the button hides on that view.
  async function togglePinCurrent(): Promise<void> {
    if (!playlistView || !openPlaylistId) return
    if (isLikedMusicId(openPlaylistId)) return
    await window.api.settings.togglePin({
      id: openPlaylistId,
      title: playlistView.title || t('playlist.untitled'),
      thumbnail: playlistView.thumbnail || ''
    })
    await loadPinned()
  }

  // Toggle a playlist's pin straight from a Library card-tile, without
  // opening the playlist. Liked Music is no-op (always pinned).
  async function togglePinFromItem(item: HomeItem): Promise<void> {
    if (item.type !== 'playlist' && item.type !== 'album') return
    if (isLikedMusicId(item.id)) return
    await window.api.settings.togglePin({
      id: item.id,
      title: item.title,
      thumbnail: item.thumbnail
    })
    await loadPinned()
  }

  // ---- settings -----------------------------------------------------------
  let appInfo = $state<{
    name: string
    version: string
    userData: string
    logPath: string
    offlineDir: string
    repoUrl: string
  } | null>(null)
  let cacheStats = $state<{ tracks: number; bytes: number } | null>(null)
  let clearingCache = $state(false)
  let defaultTab = $state<StartTab>('home')
  // What the window's X button does — 'tray' hides to the system tray
  // (default; keeps playback running), 'quit' actually exits the app.
  let closeAction = $state<'tray' | 'quit'>('tray')
  // Diagnostics card state — Verify cache button + last result.
  let verifying = $state(false)
  let verifyResult = $state<CacheVerifyResult | null>(null)
  // Audio quality preset for new downloads. Defaults to 'best' on a
  // fresh install (handled by the IPC default).
  let audioQuality = $state<'best' | 'medium' | 'low'>('best')

  // How hardware media keys reach the app — 'system' (Chromium → SMTC/Now
  // Playing, OS arbitration) or 'global' (eCoda registers the keys OS-wide;
  // deterministic but exclusive). Boot-time flag in main → needs a restart.
  let mediaKeyMode = $state<'system' | 'global'>('system')

  async function loadSettings(): Promise<void> {
    appInfo = await window.api.app.info()
    ytdlpInfo = await window.api.ytdlp.info()
    cacheStats = await window.api.downloads.stats()
    defaultTab = normalizeStartTab(await window.api.settings.getDefaultTab())
    audioQuality = await window.api.settings.getAudioQuality()
    closeAction = await window.api.settings.getCloseAction()
    mediaKeyMode = await window.api.settings.getMediaKeyMode()
    crossfadeDuration = await window.api.settings.getCrossfadeDuration()
    // Output-device picker: refresh the live device list and point the
    // select at the saved choice ('' = system default).
    savedOutputDevice = await window.api.settings.getAudioOutputDevice()
    selectedOutputId = savedOutputDevice?.id ?? ''
    await refreshOutputDevices()
  }

  async function changeCloseAction(action: 'tray' | 'quit'): Promise<void> {
    closeAction = action
    await window.api.settings.setCloseAction(action)
  }

  async function changeMediaKeyMode(mode: 'system' | 'global'): Promise<void> {
    if (mediaKeyMode === mode) return
    mediaKeyMode = mode
    await window.api.settings.setMediaKeyMode(mode)
    // The Chromium feature flag is applied at boot — remind that a restart
    // is needed before the new mode actually takes effect.
    showToast(t('settings.mediaKeys.restartHint'))
  }

  async function changeCrossfadeDuration(seconds: number): Promise<void> {
    const clamped = Math.max(0, Math.min(12, Math.round(seconds)))
    crossfadeDuration = clamped
    await window.api.settings.setCrossfadeDuration(clamped)
  }

  async function changeAudioQuality(q: 'best' | 'medium' | 'low'): Promise<void> {
    audioQuality = q
    await window.api.settings.setAudioQuality(q)
  }

  async function verifyCacheAction(): Promise<void> {
    if (verifying) return
    verifying = true
    try {
      verifyResult = await window.api.downloads.verify()
      cacheStats = await window.api.downloads.stats()
    } finally {
      verifying = false
    }
  }

  function openInExplorer(which: 'userData' | 'offline' | 'log'): void {
    void window.api.app.openLocation(which)
  }

  async function changeDefaultTab(tab: StartTab): Promise<void> {
    defaultTab = tab
    await window.api.settings.setDefaultTab(tab)
  }

  function fmtBytes(n: number): string {
    const num = (v: number, digits: number): string =>
      v.toLocaleString(lang === 'ru' ? 'ru-RU' : 'en-US', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits
      })
    if (n < 1024) return `${n} ${t('unit.b')}`
    if (n < 1024 * 1024) return `${num(n / 1024, 1)} ${t('unit.kb')}`
    if (n < 1024 * 1024 * 1024) return `${num(n / (1024 * 1024), 1)} ${t('unit.mb')}`
    return `${num(n / (1024 * 1024 * 1024), 2)} ${t('unit.gb')}`
  }

  async function clearCache(): Promise<void> {
    if (clearingCache) return
    const ok = await askConfirm(t('settings.cache.clearConfirm'), { danger: true })
    if (!ok) return
    clearingCache = true
    try {
      await window.api.downloads.clearAll()
      downloadedIds = new Set()
      cacheStats = await window.api.downloads.stats()
    } finally {
      clearingCache = false
    }
  }

  // ---- downloads (Phase 2: offline cache) ----------------------------------
  // We use SvelteSet via $state<Set<...>> so the UI reacts when items move
  // in and out of these sets.
  let downloadedIds = $state<Set<string>>(new Set())
  let downloadingIds = $state<Set<string>>(new Set())
  // The running bulk download and the playlist it was started for. One
  // batch at a time: other playlists show their Download button disabled.
  let bulkProgress = $state<{ playlistId: string; done: number; total: number; currentTitle: string } | null>(null)
  // Cancel pressed: the batch's IPC promise is still pending (main kills
  // yt-dlp and winds the loop down). No new batch starts until it settles.
  let bulkCancelling = $state(false)
  // After a bulk download wraps up: how many succeeded, the list of tracks
  // that didn't, and an inline "Retry failed" affordance. Banner sits below
  // the bulk progress strip in the header of the playlist it belongs to.
  let bulkResult = $state<{
    playlistId: string
    ok: number
    total: number
    failed: Array<{ videoId: string; title: string; reason: string }>
    // The failed rows themselves, so Retry doesn't depend on the open view.
    retry: SearchResult[]
  } | null>(null)
  const bulkBusy = $derived(bulkProgress != null || bulkCancelling)
  // Bumped by disconnect: a batch that ends afterwards writes no banner.
  let bulkGen = 0
  // Per-track error reasons captured during a bulk run so the playlist
  // rows can show a tooltip like "Sign in to confirm" next to the ✗ chip.
  let failedReasons = $state<Map<string, string>>(new Map())
  // Live download percentage (0–100) keyed by videoId. Populated from the
  // downloads:track-progress IPC stream; cleared once the track flips to
  // downloaded or fails. Drives the ring on each download chip.
  let downloadPercent = $state<Map<string, number>>(new Map())

  function handleTrackProgress(p: { videoId: string; percent: number }): void {
    const next = new Map(downloadPercent)
    next.set(p.videoId, p.percent)
    downloadPercent = next
  }

  function addDownloaded(id: string): void {
    const s = new Set(downloadedIds)
    s.add(id)
    downloadedIds = s
  }
  function removeDownloaded(id: string): void {
    const s = new Set(downloadedIds)
    s.delete(id)
    downloadedIds = s
  }
  function setDownloading(id: string, value: boolean): void {
    const s = new Set(downloadingIds)
    if (value) s.add(id)
    else s.delete(id)
    downloadingIds = s
  }

  async function refreshDownloadStatus(tracks: SearchResult[]): Promise<void> {
    if (tracks.length === 0) return
    const ids = tracks.map((t) => t.id)
    const got = await window.api.downloads.status(ids)
    const s = new Set(downloadedIds)
    for (const id of got) s.add(id)
    downloadedIds = s
  }

  // For a downloaded track we prefer the locally cached thumbnail so the UI
  // stops looking patchy when Google's CDN throttles us. For not-yet-
  // downloaded tracks we fall back to the original URL from InnerTube.
  function thumbnailFor(id: string, fallback: string): string {
    return downloadedIds.has(id) ? `media://thumb/${id}` : fallback
  }

  async function toggleTrackDownload(track: SearchResult): Promise<void> {
    // Clicking ↓ while it's already downloading = cancel. Clear the
    // busy + percent state IMMEDIATELY so the chip flips back to the
    // idle ↓ without waiting for yt-dlp's kill→close round-trip (which
    // takes 100-300ms and was making the cancel feel laggy). The IPC
    // call kills the process; the eventual reject lands in the catch
    // below and is harmless because finally is a no-op on already-clear
    // state.
    if (downloadingIds.has(track.id)) {
      setDownloading(track.id, false)
      if (downloadPercent.has(track.id)) {
        const next = new Map(downloadPercent)
        next.delete(track.id)
        downloadPercent = next
      }
      void window.api.downloads.cancel(track.id)
      return
    }
    if (downloadedIds.has(track.id)) {
      // already downloaded → delete
      const ok = await window.api.downloads.delete(track.id)
      if (ok) {
        removeDownloaded(track.id)
        // When the user is looking AT the Downloaded virtual playlist
        // and removes a track from it, refresh the list so the row
        // disappears (and the count + size in the subtitle update).
        if (isDownloadedId(openPlaylistId)) {
          void loadPlaylistData(DOWNLOADED_ID)
        }
      }
      return
    }
    setDownloading(track.id, true)
    try {
      await window.api.downloads.track({
        videoId: track.id,
        title: track.title,
        artist: track.artist,
        thumbnail: track.thumbnail
      })
      addDownloaded(track.id)
    } catch (err) {
      console.warn('download failed', err)
    } finally {
      setDownloading(track.id, false)
    }
  }

  // Cancel the in-flight bulk download (playlist Download N). Tells main
  // to kill the running yt-dlp + stop dispatching more tracks. Already-
  // downloaded ones stay; the progress chip's "cancel" tooltip explains.
  // Clears bulkProgress + the per-track percent stream IMMEDIATELY for
  // instant UI feedback — the bulk IPC promise still completes in the
  // background (after the kill takes effect) and writes bulkResult with
  // whatever partial count it got, but the user doesn't have to wait
  // 100-300ms staring at a spinner they're trying to dismiss.
  function cancelBulkDownload(): void {
    if (!bulkProgress) return
    void window.api.downloads.cancelAll()
    bulkProgress = null
    bulkCancelling = true
    downloadPercent = new Map()
  }

  async function downloadCurrentPlaylist(): Promise<void> {
    if (!playlistView || !openPlaylistId || bulkBusy) return
    const pending = pendingDownloads(playlistView.tracks, downloadedIds)
    if (pending.length === 0) return
    await runBulkDownload(openPlaylistId, pending)
  }

  async function runBulkDownload(playlistId: string, tracks: SearchResult[]): Promise<void> {
    bulkProgress = { playlistId, done: 0, total: tracks.length, currentTitle: '' }
    bulkResult = null
    // Reset per-track error map for fresh failures only — old ones from
    // other batches still appear on their original rows.
    const reasons = new Map(failedReasons)
    for (const t of tracks) reasons.delete(t.id)
    failedReasons = reasons
    const result = (failed: Array<{ videoId: string; title: string; reason: string }>, ok: number) => {
      const ids = new Set(failed.map((f) => f.videoId))
      return { playlistId, ok, total: tracks.length, failed, retry: tracks.filter((t) => ids.has(t.id)) }
    }
    const gen = bulkGen
    try {
      const summary = await window.api.downloads.playlist(
        tracks.map((t) => ({
          videoId: t.id,
          title: t.title,
          artist: t.artist,
          thumbnail: t.thumbnail
        }))
      )
      // A disconnect meanwhile dropped the banner; don't bring it back.
      if (gen === bulkGen) bulkResult = result(summary.failed, summary.ok)
    } catch (err) {
      console.warn('bulk download failed', err)
      if (gen === bulkGen) {
        bulkResult = result(
          tracks.map((t) => ({
            videoId: t.id,
            title: t.title,
            reason: err instanceof Error ? err.message : String(err)
          })),
          0
        )
      }
    } finally {
      bulkProgress = null
      bulkCancelling = false
    }
  }

  async function retryFailedDownloads(): Promise<void> {
    if (!bulkResult || bulkBusy) return
    const tracks = bulkResult.retry.filter(isDownloadable).filter((t) => !downloadedIds.has(t.id))
    if (tracks.length === 0) {
      bulkResult = null
      return
    }
    await runBulkDownload(bulkResult.playlistId, tracks)
  }

  function handleDownloadProgress(p: DownloadProgress): void {
    if (!p.errored) {
      addDownloaded(p.videoId)
      if (failedReasons.has(p.videoId)) {
        const next = new Map(failedReasons)
        next.delete(p.videoId)
        failedReasons = next
      }
    } else if (p.errorReason) {
      const next = new Map(failedReasons)
      next.set(p.videoId, p.errorReason)
      failedReasons = next
    }
    // Whichever way it ended, this track is no longer in flight — drop
    // its live-percent entry so the ring goes away.
    if (downloadPercent.has(p.videoId)) {
      const next = new Map(downloadPercent)
      next.delete(p.videoId)
      downloadPercent = next
    }
    if (bulkProgress) bulkProgress = { ...bulkProgress, done: p.done, total: p.total, currentTitle: p.title }
  }

  // ---- library view (Phase B: native via page-proxy) -----------------------
  // Single section "Мои плейлисты" for now. Tracks/Albums/Artists tabs go
  // here later. The page-proxy under the hood signs every InnerTube call
  // with SAPISIDHASH so the response is authenticated.
  let libraryPlaylists = $state<HomeSection | null>(null)
  let libraryLoading = $state(false)
  let libraryError = $state<HumanError | null>(null)

  // ---- player ---------------------------------------------------------------
  let playing = $state<{
    id: string
    title: string
    artist: string
    format: string
    streamUrl: string
    thumbnail: string
    sourceList: SearchResult[]
    // Optional context — playlist id + title the track was launched from,
    // so the resume banner on next launch can render "from My Playlist".
    sourceListId?: string
    sourceListTitle?: string
    // Position in sourceList of the row this track was played from. Queued
    // tracks keep the cursor of the list row before them, so the list
    // resumes from there afterwards.
    cursor: ListCursor | null
    // When the stream URL expires (ms epoch), null for local files/unknown.
    expiresAt: number | null
  } | null>(null)
  let playStatus = $state<PlayStatus>('idle')
  // «Записывать прослушивания в историю YouTube» (Settings → General).
  // Main checks it as well; here it only saves IPC calls when off.
  let reportHistory = $state(true)
  // Play counting for YouTube Music history (lib/play-count). Plain object,
  // not reactive: it changes on every timeupdate and nothing renders it.
  const playCount = createPlayCount()
  // «Продолжать похожими треками» (Settings → General) and the similar
  // tracks fetched for the current list (see "autoplay tail" below).
  let autoContinue = $state(true)
  let autoTail = $state<SearchResult[]>([])
  // The last fetch for this list failed or brought nothing new.
  let tailExhausted = $state(false)
  // A similar-tracks fetch is running (mirrors tailFetch for the UI).
  let tailFetching = $state(false)
  // Seeds already asked for the current tail (no repeat fetch per seed).
  // Replaced, never mutated, so Up next re-derives when it changes.
  let tailSeedsTried = $state<ReadonlySet<string>>(new Set())
  // navigator.onLine as state, for Up next's «similar tracks next» line.
  let online = $state(typeof navigator === 'undefined' ? true : navigator.onLine)

  // ---- shell: "Now playing" column ----------------------------------------
  // Right-hand column with the loaded track (cover, title, artist, like,
  // radio). Only while something is loaded and the window is wide enough
  // for three columns; below that the bottom player alone carries it.
  const NP_COLUMN_MIN_WIDTH = 1180
  let winWidth = $state(typeof window === 'undefined' ? 1200 : window.innerWidth)
  const npVisible = $derived(
    !!playing && winWidth >= NP_COLUMN_MIN_WIDTH && view !== 'settings'
  )
  // The playing row as it appears in its source list — carries artistId
  // (for the artist link) and is the seed for "track radio".
  const playingRow = $derived(
    playing
      ? (playing.sourceList?.find((r) => r.id === playing!.id) ??
          autoTail.find((r) => r.id === playing!.id) ??
          null)
      : null
  )
  function startRadioFromPlaying(): void {
    if (!playing) return
    void startRadioFromTrack(
      playingRow ?? {
        id: playing.id,
        title: playing.title,
        artist: playing.artist,
        duration: '',
        thumbnail: playing.thumbnail
      }
    )
  }

  // Thumbnails YT hands us for song rows are usually 120px; the Now-playing
  // column shows ~300px. googleusercontent / ggpht URLs carry the size in a
  // `=w120-h120…` suffix that can simply be asked for bigger. Anything else
  // (i.ytimg.com, media://) is used as is; a failed hi-res load falls back
  // to the normal cover.
  function hiResThumb(url: string): string {
    return hiResCover(url)
  }
  let npCoverHiFailedUrl = $state('')
  const npCoverSrc = $derived.by(() => {
    if (!playing) return ''
    const hi = hiResThumb(playing.thumbnail)
    return hi && hi !== npCoverHiFailedUrl ? hi : coverUrl
  })

  // ---- home shelves --------------------------------------------------------
  // A shelf is one horizontally scrolling row; the column count follows the
  // shelf width (container queries in CSS). This action marks the section
  // when its row overflows, which is what shows the ‹ › buttons. One
  // ResizeObserver per shelf node — the node lives as long as its section.
  function shelfOverflow(row: HTMLElement): { destroy: () => void } {
    const section = row.closest('.shelf') as HTMLElement | null
    const update = (): void => {
      if (!section) return
      const over = row.scrollWidth > row.clientWidth + 2
      section.dataset.overflow = over ? '1' : ''
      section.dataset.atStart = row.scrollLeft <= 2 ? '1' : ''
      section.dataset.atEnd = row.scrollLeft + row.clientWidth >= row.scrollWidth - 2 ? '1' : ''
    }
    const ro = new ResizeObserver(update)
    ro.observe(row)
    row.addEventListener('scroll', update, { passive: true })
    update()
    return {
      destroy: () => {
        ro.disconnect()
        row.removeEventListener('scroll', update)
      }
    }
  }
  function scrollShelf(e: MouseEvent, dir: 1 | -1): void {
    const row = (e.currentTarget as HTMLElement)
      .closest('.shelf')
      ?.querySelector('.shelf-row') as HTMLElement | null
    if (!row) return
    row.scrollBy({
      left: dir * row.clientWidth,
      behavior: prefersReducedMotion.current ? 'auto' : 'smooth'
    })
  }

  // Svelte transitions run through the Web Animations API, which the CSS
  // prefers-reduced-motion rule in app.css can't reach — route their
  // durations through this instead.
  function motion(ms: number): number {
    return prefersReducedMotion.current ? 0 : ms
  }

  // Top-bar search field (the Search view no longer has its own input).
  let topSearchEl = $state<HTMLInputElement | null>(null)

  // ---- up next (Now-playing column + queue popover) ------------------------
  // What plays after the current track, by the same rules playNext uses:
  // the user's queue first, then the source list. Shuffle picks at random
  // at the moment of the switch, so its "next" can't be listed honestly —
  // the UI says so instead of inventing an order.
  // The autoplay tail ("similar") is its own group after the list; it only
  // plays with repeat off.
  const UP_NEXT_LIMIT = 20
  type UpNextRow = { track: SearchResult; index: number }
  type UpNext = {
    queued: SearchResult[]
    next: UpNextRow[]
    similar: UpNextRow[]
    mode: 'list' | 'shuffle' | 'repeatOne'
    // The list has ended and the tail is playing.
    inTail: boolean
    // Similar tracks are coming but not fetched yet.
    similarSoon: boolean
  }
  const upNext = $derived.by((): UpNext => {
    const p = playing
    const none: UpNextRow[] = []
    if (!p) {
      return { queued: [], next: none, similar: none, mode: 'list', inTail: false, similarSoon: false }
    }
    const queued = userQueue
    const inTail = !!p.cursor?.tail
    const similar =
      repeatMode === 'off' ? tailUpcoming(autoTail, p.cursor, p.id, UP_NEXT_LIMIT, failedKeys) : none
    // Promised only when a fetch can still happen: not offline, not with
    // the setting off, not when the seed was already asked.
    const similarSoon =
      similar.length === 0 &&
      tailComing({
        list: p.sourceList,
        cursor: p.cursor,
        currentId: p.id,
        shuffle: shuffleMode,
        repeat: repeatMode,
        tail: autoTail,
        skipKeys: failedKeys,
        played: listPlayed,
        enabled: autoContinue,
        online,
        exhausted: tailExhausted,
        fetching: tailFetching,
        tried: tailSeedsTried,
        isValidId: (id) => VIDEO_ID_RE.test(id)
      })
    const base = { queued, similar, inTail, similarSoon }
    if (repeatMode === 'one') return { ...base, next: none, similar: none, mode: 'repeatOne' }
    // Shuffle with every row already played and similar tracks to follow:
    // no random pick is left, so the list part shows as ended. Without
    // similar tracks to follow, shuffle goes on endlessly instead.
    const shuffleDone =
      shuffleMode &&
      autoContinue &&
      repeatMode === 'off' &&
      (similar.length > 0 || similarSoon) &&
      pickShuffleIndex(p.sourceList, p.id, failedKeys, () => 0, listPlayed) < 0
    if (shuffleMode && !inTail && !shuffleDone) return { ...base, next: none, mode: 'shuffle' }
    if (shuffleDone && !inTail) return { ...base, next: none, mode: 'list' }
    const next = listUpcoming(p.sourceList, p.cursor, p.id, repeatMode, UP_NEXT_LIMIT, failedKeys)
    return { ...base, next, mode: 'list' }
  })
  function playQueuedAt(i: number): void {
    if (!playing) return
    const track = userQueue[i]
    if (!track) return
    userQueue = userQueue.filter((_, k) => k !== i)
    void playTrack(track, playing.sourceList, playingContext(), { origin: 'queue' })
  }
  function playFromUpNext(track: SearchResult, index: number, tail = false): void {
    if (!playing) return
    void playTrack(track, playing.sourceList, playingContext(), {
      origin: 'user',
      cursor: tail ? { key: rowKeyOf(track), index, tail: true } : { key: rowKeyOf(track), index }
    })
  }
  // Queue popover over the player — for when the window is too narrow for
  // the Now-playing column (which shows the same list).
  let queueOpen = $state(false)
  // Hidden (column open / mini mode / nothing loaded) = closed: otherwise it
  // would pop back by itself after a resize, and Escape would be swallowed
  // by an invisible popover.
  $effect(() => {
    if (npVisible || miniMode || !playing) queueOpen = false
  })

  // Cover of whatever is loaded (playing or paused) — drives the accent and
  // the blurred window background. Resolved ONCE per track: downloadedIds is
  // read untracked, so a track finishing its download mid-song doesn't swap
  // https:// → media:// and restart the crossfade / re-derive the colour.
  const coverUrl = $derived.by(() => {
    const p = playing
    if (!p) return ''
    const id = p.id
    const thumb = p.thumbnail
    return untrack(() => thumbnailFor(id, thumb))
  })
  // downloadedIds is filled from whatever lists were opened this session, so
  // a track started from the restored session (or the queue) could show the
  // player's download chip as "not downloaded". Ask about the loaded track
  // itself whenever it changes.
  $effect(() => {
    const id = playing?.id
    if (!id) return
    untrack(() => {
      if (!downloadedIds.has(id)) void refreshDownloadStatus([{ id } as SearchResult])
    })
  })
  // Backdrop brightness: 0.5 for ordinary covers, lower for bright ones so
  // text keeps its contrast over a near-white cover.
  let coverDim = $state(0.5)
  $effect(() => {
    const url = coverUrl
    let stale = false
    if (!url) {
      applyPalette(BRAND_PALETTE)
    } else {
      void analyzeCover(url).then((a) => {
        if (stale) return
        applyPalette(a?.palette ?? BRAND_PALETTE)
        const lum = a?.luminance ?? 0
        coverDim = lum <= 0.2 ? 0.5 : Math.max(0.24, 0.5 - (lum - 0.2) * 0.5)
      })
    }
    return () => {
      stale = true
    }
  })
  // ---- playback requests + failure policy --------------------------------
  // Every play request (row click, Next/Prev, auto-advance, crossfade,
  // recovery) takes a generation number; each step after an await checks it
  // is still the latest one, so a slow resolve can never overwrite a newer
  // choice. Plain values: nothing renders from them directly.
  type RequestKind = 'user' | 'auto' | 'crossfade' | 'recover'
  type PlayOrigin = 'user' | 'queue' | 'next' | 'prev' | 'auto' | 'crossfade'
  let playGen = 0
  // Bumped only by user requests (and disconnect): autoplay after a list
  // load yields to the user's own clicks, not to auto-advance, crossfade
  // or recovery requests.
  let userPlayGen = 0
  let pending: { gen: number; kind: RequestKind; trackId: string } | null = null
  // Generation of the track now in `playing`, and the one whose playback
  // was confirmed (CONFIRM_PLAY_SECONDS of real progress).
  let committedGen = 0
  let confirmedForGen = 0
  // Position the confirmation is measured from (a resumed track starts
  // mid-way).
  let confirmStartPos = 0
  // Rows that failed to resolve or play. The picker steps over them until
  // some track actually plays; failStreak caps auto-skips in a row.
  // Reactive so Up next drops a row the moment it fails.
  const failedKeys = new SvelteSet<string>()
  let failStreak = 0
  let recovery: RecoveryState | null = null
  // committedGen of the last track given up on. The error event and the
  // play() rejection report the same failure; only the first one counts.
  let gaveUpForGen = 0
  // The user wants sound: set by every play call, cleared by a user pause.
  // Errors and stalls don't clear it, so recovery knows whether to resume.
  let playIntent = false
  // Bumped on every src assignment per element; a canplay listener only acts
  // when the src it was registered for is still there.
  let loadToken = { a: 0, b: 0 }
  // The shuffle pick for the track now playing, shared by crossfade,
  // prefetch, the ended path and the Next button so they agree.
  let shufflePlan: { forGen: number; index: number } | null = null
  let stallTimer: ReturnType<typeof setTimeout> | null = null
  let recoverWhenOnline = false
  let lastProgressTime = -1

  type PlayFailure = {
    kind: 'resolve' | 'media' | 'skipLimit'
    error: HumanError
    track: SearchResult
    sourceList: SearchResult[]
    source?: { id?: string; title?: string }
    // Where the failed track sits (list row or autoplay tail), so Retry
    // keeps the position instead of starting over from the list.
    cursor: ListCursor | null
  }
  let playFailure = $state<PlayFailure | null>(null)

  // The videoId a user-started request is resolving (the ~0.5-4s gap
  // between click and the audio element getting a stream URL). The list
  // shows a small ring on that row's thumbnail. Mirrors `pending` for user
  // requests only; `playing.id` still points at the previous track.
  let resolvingId = $state<string | null>(null)

  function beginRequest(kind: RequestKind, trackId: string): number {
    const gen = ++playGen
    if (kind === 'user') userPlayGen++
    pending = { gen, kind, trackId }
    resolvingId = kind === 'user' ? trackId : null
    return gen
  }
  function isCurrent(gen: number): boolean {
    return gen === playGen
  }
  function endRequest(gen: number): void {
    if (pending?.gen === gen) {
      pending = null
      resolvingId = null
      // The network came back while this request ran: the recovery that
      // was waiting for it runs now (next task, so a commit that already
      // replaced the track can clear the flag first).
      if (recoverWhenOnline) setTimeout(recoverAfterOnline, 0)
    }
  }
  // Resumes the active track after the network returned, once no request
  // is in flight. Called by the window 'online' event and when a request
  // that blocked it ends ('online' fires only once).
  function recoverAfterOnline(): void {
    if (!recoverWhenOnline || pending || navigator.onLine === false) return
    recoverWhenOnline = false
    const el = audioEl
    if (!playing?.streamUrl || !el) return
    // An element in an error state keeps its readyState: it still needs
    // a fresh URL.
    if (el.readyState >= 3 && !el.error) return
    void recoverActive('online')
  }
  // Two audio elements so we can crossfade between tracks. Their
  // "role" (active vs inactive) flips on each crossfade; `audioEl`
  // below is a derived alias for the currently-active one so the
  // rest of the playback machinery (togglePlay / seek / volume /
  // onCanPlay listener) doesn't need to know which one is which.
  let audioElA = $state<HTMLAudioElement>()
  let audioElB = $state<HTMLAudioElement>()
  let audioASrc = $state('')
  let audioBSrc = $state('')
  let activeAudioKey = $state<'a' | 'b'>('a')
  // Per-audio gain multiplier (0..1). The $effect at the bottom of
  // this block applies `volume * gain*` to the audio element so the
  // user-controlled master volume + the per-audio fade level
  // combine into the actual element.volume.
  let gainA = $state(1)
  let gainB = $state(0)
  const audioEl = $derived(activeAudioKey === 'a' ? audioElA : audioElB)
  // Mirror these from the <audio> element so the custom UI can render
  // controls. Bound via on:play/pause/timeupdate/etc.
  let isPlaying = $state(false)
  let currentTime = $state(0)
  let duration = $state(0)
  let volume = $state(1)
  let muted = $state(false)
  // While the user is dragging the seek bar we don't want the audio's
  // timeupdate to fight the slider position — pause the binding.
  let seeking = $state(false)
  // When a saved session is restored on launch, the player bar shows up
  // immediately with the right track + paused at the saved position —
  // no banner, no extra click. `playing.streamUrl` stays empty until the
  // user actually hits Play (which kicks off resolve + seek + start). The
  // saved position lives in pendingResumeTime; canplay reads it and seeks.
  let pendingResumeTime = $state<number | null>(null)
  // The track id the pending resume position belongs to. The resume seek is
  // applied ONLY when the next resolved track matches this id — otherwise a
  // fresh play of a DIFFERENT track as the first action after launch would
  // inherit the saved position and start mid-track (the "plays from the
  // middle" bug). One-shot: cleared the moment any track is played.
  let pendingResumeId = $state<string | null>(null)

  // ---- crossfade ---------------------------------------------------------
  // User-configurable in Settings → "Crossfade duration". 0 = disabled
  // (next track starts the instant the previous ends). When > 0, the
  // last `crossfadeDuration` seconds of one track overlap with the
  // start of the next via gain ramps on both audio elements.
  let crossfadeDuration = $state(0)
  // True while a fade is actively ramping gains. Set on fade start,
  // cleared on fade end OR if the fade is cancelled (manual prev/next).
  let crossfadeActive = $state(false)
  // Latches at fade-start to prevent timeupdate from re-triggering the
  // same fade on every tick. Resets on natural-end-of-fade + on every
  // manual track switch (so the NEXT track's end can fade as well).
  let crossfadeTriggered = $state(false)
  // The latch above was set because no next track existed yet.
  let crossfadeNoPick = false
  let crossfadeRaf: number | null = null

  // Sync element volume with master + per-audio gain. Runs whenever
  // volume, muted, or either gain changes — the simplest way to keep
  // crossfade ramps audible without manually poking each audio.
  $effect(() => {
    const master = sliderToGain(volume)
    if (audioElA) {
      audioElA.volume = Math.max(0, Math.min(1, master * gainA))
      audioElA.muted = muted
    }
    if (audioElB) {
      audioElB.volume = Math.max(0, Math.min(1, master * gainB))
      audioElB.muted = muted
    }
  })

  // The slider position is NOT the gain. element.volume is linear
  // amplitude, but loudness is heard logarithmically: with a straight 1:1
  // map the first notch (1%) is still -40 dB — clearly audible — and the
  // next step down is silence, while the top half of the slider barely
  // changes anything. A square curve spreads it out the way the ear hears
  // it: 50% ≈ -12 dB, 33% ≈ -19 dB, 20% ≈ -28 dB, 10% ≈ -40 dB, 1% is
  // inaudible (-80 dB). A cubic curve (1.6.2) was too steep: the whole
  // lower third sounded like silence.
  function sliderToGain(v: number): number {
    return v <= 0 ? 0 : Math.min(1, v * v)
  }

  // Last clearly audible level the slider SETTLED on: unmuting at 0 brings
  // it back instead of "unmuting" into silence. Taken when a change settles
  // (the save debounce), not on every step — on the way down to 0 the
  // wheel/slider passes 15%, 10%, 5%, and restoring one of those (barely
  // audible on the volume curve) felt broken. Levels below
  // MIN_RESTORE_VOLUME never count.
  const MIN_RESTORE_VOLUME = 0.15
  let lastAudibleVolume = 0.5
  let volumeSaveTimer: ReturnType<typeof setTimeout> | null = null

  // Every volume change goes through here: slider, hotkeys, unmute.
  // Saved with a short debounce so a drag writes the config once.
  function setVolumeLevel(v: number): void {
    const next = Math.min(1, Math.max(0, Math.round(v * 100) / 100))
    volume = next
    if (next > 0 && muted) muted = false
    if (volumeSaveTimer) clearTimeout(volumeSaveTimer)
    volumeSaveTimer = setTimeout(() => {
      volumeSaveTimer = null
      if (next >= MIN_RESTORE_VOLUME) lastAudibleVolume = next
      void window.api.settings.setVolume(next).catch((err) => console.warn('volume save failed', err))
    }, 400)
  }

  // ---- equalizer (Web Audio) ---------------------------------------------
  // 10-band graphic EQ. The band centre frequencies are the ISO octave
  // set every player uses (foobar/AIMP/etc), so presets feel familiar.
  const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
  const EQ_BAND_LABELS = ['32', '64', '125', '250', '500', '1K', '2K', '4K', '8K', '16K']
  // Preset → per-band dB gains. 'custom' isn't here — it's the implicit
  // label after a manual slider tweak. Values hand-tuned to taste.
  const EQ_PRESETS: Record<string, number[]> = {
    flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    bass: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
    treble: [0, 0, 0, 0, 0, 0, 2, 4, 5, 6],
    vocal: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
    rock: [4, 3, 1, -1, -1, 1, 2, 3, 4, 4],
    pop: [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
    electronic: [5, 4, 1, 0, -2, 1, 0, 1, 4, 5],
    jazz: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3],
    classical: [4, 3, 2, 0, -1, -1, 0, 2, 3, 4],
    hiphop: [6, 5, 3, 1, -1, 0, 1, 2, 3, 3]
  }
  // Preset label list for the UI, in display order.
  const EQ_PRESET_ORDER = [
    'flat',
    'bass',
    'treble',
    'vocal',
    'rock',
    'pop',
    'electronic',
    'jazz',
    'classical',
    'hiphop'
  ]

  // OBS widget settings + server status (Settings → Для стрима). Loaded on
  // launch: the now-playing push and the visualizer feed run outside the
  // Settings view too. null until loaded (or when main has no widget API).
  let widgetSettings = $state<WidgetSettings | null>(null)
  let widgetStatus = $state<WidgetStatus | null>(null)
  const widgetRunning = $derived(!!widgetStatus?.running)
  const widgetViz = $derived(!!widgetSettings?.enabled && !!widgetSettings.visualizer)

  let eqEnabled = $state(false)
  let eqPreset = $state('flat')
  let eqGains = $state<number[]>(EQ_PRESETS.flat.slice())

  // Web Audio graph — built lazily the first time the EQ is switched on
  // (or on launch if it was left on). We deliberately DON'T build it for
  // users who never touch the EQ: createMediaElementSource is a one-way
  // door (the element's audio routes through Web Audio forever after),
  // so a user who never wants the EQ keeps the plain element→speakers
  // path and zero risk of a Web Audio quirk silencing playback.
  let audioCtx: AudioContext | null = null
  let eqFilters: BiquadFilterNode[] = []
  // $state: the crossorigin attribute and the visualizer feed follow it.
  let audioGraphReady = $state(false)
  // Branch off the EQ tail for the OBS widget visualizer (not connected to
  // the destination). Created together with the graph.
  let analyser: AnalyserNode | null = null
  // The graph is needed by the EQ and by the widget visualizer. Once built
  // it stays (createMediaElementSource is one-way).
  const needGraph = $derived(eqEnabled || widgetViz)
  // CORS stays on while the graph exists, whatever turned it on: a track
  // fetched without CORS into an existing graph would play silent (this also
  // covers EQ switched off after it was on).
  const audioCors = $derived(needGraph || audioGraphReady ? 'anonymous' : undefined)
  // Source node per <audio> element routed through the graph. The elements
  // live inside {#if playing}: disconnect() unmounts them and the next play
  // mounts NEW ones, which must be routed too. An element can be passed to
  // createMediaElementSource only once, hence the map.
  const eqSources = new Map<HTMLAudioElement, MediaElementAudioSourceNode>()

  function ensureAudioGraph(): void {
    if (!audioElA || !audioElB) return
    try {
      if (!audioCtx) {
        const Ctx =
          window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
        const ctx = new Ctx()
        const filters = EQ_FREQS.map((freq, i) => {
          const f = ctx.createBiquadFilter()
          f.type = i === 0 ? 'lowshelf' : i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking'
          f.frequency.value = freq
          if (f.type === 'peaking') f.Q.value = 1.41
          f.gain.value = 0
          return f
        })
        // Chain the filters in series, the sources feed the head, the
        // tail goes to the speakers.
        for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1])
        filters[filters.length - 1].connect(ctx.destination)
        // Spectrum tap for the OBS widget: post-EQ, both crossfade elements.
        const an = ctx.createAnalyser()
        an.fftSize = 2048
        an.smoothingTimeConstant = 0.6
        an.minDecibels = ANALYSER_MIN_DB
        an.maxDecibels = ANALYSER_MAX_DB
        filters[filters.length - 1].connect(an)
        analyser = an
        audioCtx = ctx
        eqFilters = filters
        audioGraphReady = true
        applyEqGains()
        // Route the brand-new context to the user-picked output device. Once
        // audio flows through this graph the elements' sinkIds are bypassed —
        // without this the output-device setting would silently die the
        // moment the EQ comes on.
        if (savedOutputDevice) void applyAudioSink(savedOutputDevice.id)
      }
      // Unmounted elements leave the graph; mounted ones join it once.
      for (const [el, node] of eqSources) {
        if (el === audioElA || el === audioElB) continue
        node.disconnect()
        eqSources.delete(el)
      }
      for (const el of [audioElA, audioElB]) {
        if (eqSources.has(el)) continue
        const node = audioCtx.createMediaElementSource(el)
        node.connect(eqFilters[0])
        eqSources.set(el, node)
      }
    } catch (err) {
      console.warn('[eq] audio graph setup failed:', err)
    }
  }

  // Fresh elements (first play, after a disconnect) are routed through the
  // EQ as soon as they mount, before their first src loads.
  $effect(() => {
    const a = audioElA
    const b = audioElB
    if (!a || !b || !untrack(() => needGraph)) return
    untrack(() => {
      ensureAudioGraph()
      resumeAudioCtxIfNeeded()
    })
  })

  // The widget visualizer switched on (or loaded on): build the graph if it
  // does not exist and route the mounted elements into it. ensureAudioGraph
  // is idempotent, and it is called even when the graph exists: elements
  // mounted while nothing needed the graph (EQ turned off earlier, then a
  // disconnect and a new play) are not in it yet, and the analyser would
  // get no input. Only a freshly built graph needs the reload: without a
  // graph the crossorigin attribute was off, so a loaded track came without
  // CORS; with a graph it was already on.
  $effect(() => {
    if (!widgetViz) return
    untrack(() => {
      const hadGraph = audioGraphReady
      void (async () => {
        await tick()
        if (!widgetViz) return
        ensureAudioGraph()
        if (!audioGraphReady) return
        resumeAudioCtxIfNeeded()
        if (!hadGraph) reloadActiveForEq()
      })()
    })
  })

  // Push the current gains (or flat-0 when disabled) onto the filters.
  // setTargetAtTime ramps smoothly so slider drags don't click.
  function applyEqGains(): void {
    if (!audioGraphReady || !audioCtx) return
    const now = audioCtx.currentTime
    for (let i = 0; i < eqFilters.length; i++) {
      const target = eqEnabled ? eqGains[i] ?? 0 : 0
      eqFilters[i].gain.setTargetAtTime(target, now, 0.02)
    }
  }

  // Resume the context if the autoplay policy parked it suspended —
  // called from playTrack (a user gesture).
  function resumeAudioCtxIfNeeded(): void {
    if (audioCtx && audioCtx.state === 'suspended') void audioCtx.resume()
  }

  // ---- audio output device --------------------------------------------------
  // Routes playback to a user-picked output device (Settings → "Устройство
  // вывода"). The streamer use case: send music to a separate virtual device
  // (VB-Cable / voicemeeter bus) so it stays out of the Twitch VOD while the
  // rest of the desktop audio is captured normally.
  //
  // Persisted as {id, label} in config (label = human-readable snapshot for
  // the "device missing" warning). Empty id / null = system default.
  let savedOutputDevice = $state<{ id: string; label: string } | null>(null)
  let outputDevices = $state<Array<{ id: string; label: string }>>([])
  // Bound to the Settings <select>; '' = system default.
  let selectedOutputId = $state('')

  async function refreshOutputDevices(): Promise<void> {
    try {
      const all = await navigator.mediaDevices.enumerateDevices()
      outputDevices = all
        // Drop the 'default'/'communications' pseudo-devices — our own
        // "Системное по умолчанию" option (id '') covers the default, and
        // duplicating the same physical device under three ids only
        // confuses the picker.
        .filter(
          (d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications'
        )
        .map((d) => ({ id: d.deviceId, label: d.label || d.deviceId }))
    } catch (err) {
      console.warn('[audio-out] enumerateDevices failed:', err)
      outputDevices = []
    }
  }

  // Applies a sink to EVERYTHING that produces sound: both crossfade audio
  // elements AND the EQ AudioContext. The ctx part is load-bearing: once the
  // EQ graph exists, audio flows element → MediaElementSource → filters →
  // ctx.destination, and the ELEMENT's sinkId is bypassed — without
  // AudioContext.setSinkId the picker would silently stop working the moment
  // the user enables the equalizer. '' = system default for both APIs.
  //
  // Returns 'applied' (≥1 sink actually set), 'failed' (some sink rejected —
  // device gone mid-flight etc.), or 'noop' — there was NOTHING to apply to.
  // 'noop' is a real state, not an error: the audio elements live inside
  // {#if playing} and don't exist until something plays (and audioCtx only
  // exists with EQ on). Callers must NOT treat 'noop' as proof the id works.
  async function applyAudioSink(id: string): Promise<'applied' | 'noop' | 'failed'> {
    let touched = 0
    let failed = 0
    for (const el of [audioElA, audioElB]) {
      if (!el) continue
      try {
        await el.setSinkId(id)
        touched++
      } catch (err) {
        console.warn('[audio-out] element setSinkId failed:', err)
        failed++
      }
    }
    if (audioCtx) {
      // AudioContext.setSinkId is Chromium 110+; not yet in the TS dom lib.
      const ctx = audioCtx as unknown as { setSinkId?: (id: string) => Promise<void> }
      if (typeof ctx.setSinkId === 'function') {
        try {
          await ctx.setSinkId(id)
          touched++
        } catch (err) {
          console.warn('[audio-out] AudioContext setSinkId failed:', err)
          failed++
        }
      }
    }
    if (failed > 0) return 'failed'
    return touched > 0 ? 'applied' : 'noop'
  }

  // Re-apply the saved sink whenever an audio element (RE)MOUNTS. This is
  // the load-bearing piece (review finding): the elements live inside
  // {#if playing} — they don't exist at startup, and disconnect() unmounts +
  // later recreates them — so any one-shot apply routes nothing and fresh
  // elements come up on the system default sink, silently leaking audio to
  // the wrong device (the exact thing the streamer use case must prevent).
  // Same project lesson as the ctx-menu clamp: "do X every time this
  // state-driven element appears" belongs in a $effect keyed on the state.
  $effect(() => {
    const a = audioElA
    const b = audioElB
    const dev = savedOutputDevice
    if (!dev || (!a && !b)) return
    void applyAudioSink(dev.id)
  })

  // Settings "Сохранить": validate + apply first, persist only when the id
  // is at least known-good — a broken device id must not get stranded in
  // the config with a success toast.
  async function saveOutputDevice(): Promise<void> {
    const id = selectedOutputId
    const label = id === '' ? '' : (outputDevices.find((d) => d.id === id)?.label ?? savedOutputDevice?.label ?? '')
    // With nothing playing there are no sinks to try (applyAudioSink would
    // return a vacuous 'noop'), so the enumeration check is the only
    // validation available — it rejects picking the "⚠ (не найдено)" option
    // of an absent device while idle.
    if (id !== '' && !outputDevices.some((d) => d.id === id)) {
      showToast(t('settings.output.applyFailed'))
      return
    }
    const res = await applyAudioSink(id)
    if (res === 'failed') {
      showToast(t('settings.output.applyFailed'))
      return
    }
    // 'applied' — routed live; 'noop' — nothing playing yet, the mount
    // $effect above routes the elements the moment they appear.
    if (id === '') {
      await window.api.settings.setAudioOutputDevice(null)
      savedOutputDevice = null
    } else {
      await window.api.settings.setAudioOutputDevice({ id, label })
      savedOutputDevice = { id, label }
    }
    showToast(t('settings.output.saved'))
  }

  async function persistEqualizer(): Promise<void> {
    try {
      await window.api.settings.setEqualizer({
        enabled: eqEnabled,
        preset: eqPreset,
        // eqGains is a Svelte $state array — a reactive Proxy. Electron
        // IPC serialises arguments with the structured-clone algorithm,
        // which throws on the proxy ("object could not be cloned"); the
        // rejection was swallowed by the catch below, so the EQ never
        // actually persisted. $state.snapshot yields a plain, clone-safe
        // copy. (This is why the EQ alone failed to save while every
        // other setting — all primitives — round-tripped fine.)
        gains: $state.snapshot(eqGains)
      })
    } catch (err) {
      console.warn('[eq] persist failed', err)
    }
  }

  function toggleEqualizer(on: boolean): void {
    eqEnabled = on
    void persistEqualizer()
    if (!on) {
      // Flatten the bands to 0 dB — transparent. We leave the graph
      // built (createMediaElementSource is one-way) but it passes audio
      // through unchanged.
      applyEqGains()
      return
    }
    // Turning ON. With no graph yet the crossorigin attribute just flipped
    // to 'anonymous' (reactive). If a track is already loaded it was fetched
    // WITHOUT the CORS request, so its MediaElementSource would be tainted →
    // silent. Wait a tick for the attribute to hit the DOM, reload the
    // active element so it re-fetches with CORS, then build the graph.
    // If the graph already exists (EQ was on earlier, or the widget
    // visualizer built it), CORS stayed on and the track is already
    // CORS-loaded: only the gains change, a reload would just cut the sound.
    const hadGraph = audioGraphReady
    void (async () => {
      await tick()
      ensureAudioGraph()
      resumeAudioCtxIfNeeded()
      if (!hadGraph) reloadActiveForEq()
      applyEqGains()
    })()
  }

  // Re-fetch the active audio element's current src (now that
  // crossorigin is set) without losing the play position. Only used
  // when the EQ is switched on mid-playback — a fresh track started
  // after EQ-on already loads with crossorigin and needs no reload.
  function reloadActiveForEq(): void {
    const el = audioEl
    if (!el || !el.src) return
    const pos = el.currentTime
    const wasPlaying = !el.paused
    const onReady = (): void => {
      el.removeEventListener('canplay', onReady)
      try {
        el.currentTime = pos
      } catch {
        // some streams reject seek before fully buffered — ignore
      }
      if (wasPlaying) safePlay(el)
    }
    el.addEventListener('canplay', onReady)
    el.load()
  }

  function applyEqPreset(name: string): void {
    const preset = EQ_PRESETS[name]
    if (!preset) return
    eqPreset = name
    eqGains = preset.slice()
    applyEqGains()
    void persistEqualizer()
  }

  function setEqBand(index: number, db: number): void {
    const next = eqGains.slice()
    next[index] = Math.max(-12, Math.min(12, db))
    eqGains = next
    // Any manual tweak drops the preset to "custom" unless the result
    // happens to still match the active preset exactly.
    eqPreset = EQ_PRESET_ORDER.find((p) => arraysEqual(EQ_PRESETS[p], next)) ?? 'custom'
    applyEqGains()
    void persistEqualizer()
  }

  function arraysEqual(a: number[], b: number[]): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i])
  }

  // ---- OBS widget (1.14.0) ---------------------------------------------------
  // Main runs a 127.0.0.1-only page for an OBS Browser source while the
  // widget is on. The renderer pushes the now-playing state and the audio
  // spectrum; main fans them out to the page over SSE.

  // Load settings + status on launch and follow status pushes. The widget
  // API may be missing (an older main during development): stay off.
  onMount(() => {
    let off: (() => void) | null = null
    try {
      off = window.api.widget.onStatus((s) => {
        applyWidgetStatus(s)
      })
      void (async () => {
        try {
          const [st, ss] = await Promise.all([window.api.widget.getSettings(), window.api.widget.getStatus()])
          widgetSettings = st
          applyWidgetStatus(ss)
          widgetPresets = await window.api.widget.getPresets()
        } catch (err) {
          console.warn('[widget] load failed', err)
        }
      })()
    } catch (err) {
      console.warn('[widget] api unavailable', err)
    }
    return () => {
      off?.()
    }
  })

  function applyWidgetStatus(s: WidgetStatus): void {
    const prev = untrack(() => widgetStatus)
    widgetStatus = s
    // The server (re)started or the first viewer connected: send everything
    // again (main keeps the latest state too, this covers a restart).
    if (needsFullResend(prev ? { running: prev.running, clients: prev.clients } : null, s)) {
      widgetSentKey = ''
      untrack(() => sendWidgetState(true))
    }
  }

  // ---- now-playing push ----
  // The track that plays next, for the widget's "Next:" line. Not a
  // $derived: computeNextPick() may start the similar-tracks fetch (state
  // writes), which a derived must not do. The effect tracks the inputs of
  // the pick explicitly and runs the pick itself untracked.
  let widgetNext = $state<{ title: string; artist: string } | null>(null)
  $effect(() => {
    if (!widgetRunning) return
    const p = playing
    void p?.cursor
    void userQueue.length
    void shuffleMode
    void repeatMode
    void autoTail.length
    void autoContinue
    void failedKeys.size
    untrack(() => {
      const nt = p && repeatMode !== 'one' ? (computeNextPick()?.track ?? null) : null
      const next = nt ? { title: nt.title ?? '', artist: nt.artist ?? '' } : null
      const cur = widgetNext
      if (cur?.title !== next?.title || cur?.artist !== next?.artist) widgetNext = next
    })
  })

  // Everything the widget shows except the position. Computed only while
  // the server runs, so users without the widget pay nothing for it.
  const widgetNowBase = $derived.by((): WidgetNowPlayingBase | null => {
    if (!widgetRunning) return null
    const p = playing
    if (!p) return null
    const nextTrack = widgetNext
    return widgetBase({
      id: p.id,
      title: p.title,
      artist: p.artist,
      // Downloaded covers on disk are 120 px; OBS shows up to 300 px, so prefer
      // the 544 px YouTube copy when the original URL allows it.
      cover: (p.thumbnail && hiResCover(p.thumbnail)) || coverUrl,
      duration,
      paused: !isPlaying,
      accent: accentHex,
      next: nextTrack ? { title: nextTrack.title, artist: nextTrack.artist } : null
    })
  })
  // Key of the last state sent; '' = nothing sent since the server started.
  let widgetSentKey = ''

  function widgetPosition(): number {
    const el = audioEl
    // A restored session has no stream yet: the element sits at 0 while the
    // saved position lives in currentTime.
    if (el && playing?.streamUrl && Number.isFinite(el.currentTime)) return el.currentTime
    return currentTime
  }

  // Sends the state when it differs from the last one sent, or always with
  // `force` (seek, heartbeat, resend). Plain objects only over IPC.
  function sendWidgetState(force = false): void {
    if (!widgetRunning) return
    const base = widgetNowBase
    const key = nowPlayingKey(base)
    if (key === widgetSentKey && (!force || !base)) return
    widgetSentKey = key
    try {
      window.api.widget.pushState(base ? withPosition(base, widgetPosition()) : null)
    } catch (err) {
      console.warn('[widget] push failed', err)
    }
  }

  // Any change of the shown fields (track, pause edge, duration known, next
  // track, accent) goes out at once.
  $effect(() => {
    const running = widgetRunning
    void widgetNowBase
    if (!running) {
      widgetSentKey = ''
      return
    }
    untrack(() => sendWidgetState())
  })

  // Heartbeat while playing: keeps the page's interpolated clock honest.
  $effect(() => {
    if (!widgetRunning || !isPlaying) return
    const id = setInterval(() => sendWidgetState(true), WIDGET_HEARTBEAT_MS)
    return () => clearInterval(id)
  })

  // ---- visualizer feed ----
  // setInterval, not rAF: the window may be occluded or minimised while the
  // stream runs. Runs only while somebody watches and music plays.
  const spectrumOn = $derived(
    spectrumWanted({
      running: widgetRunning,
      clients: widgetStatus?.clients ?? 0,
      visualizer: !!widgetSettings?.visualizer,
      playing: isPlaying,
      analyser: audioGraphReady
    })
  )
  $effect(() => {
    if (!spectrumOn) return
    const an = untrack(() => analyser)
    const ctx = untrack(() => audioCtx)
    if (!an || !ctx) return
    const buf = new Uint8Array(an.frequencyBinCount)
    const id = setInterval(() => {
      const gain = sliderToGain(volume)
      let bands: number[]
      if (spectrumSilent(gain, muted)) {
        bands = zeroBands()
      } else {
        // The analyser sits after element.volume: its dB window follows
        // the master gain (written only when it actually changes).
        try {
          applyAnalyserRange(an, analyserRange(gain))
        } catch {
          // a rejected range keeps the previous one; the next tick retries
        }
        an.getByteFrequencyData(buf)
        bands = toBands(buf, ctx.sampleRate)
      }
      try {
        window.api.widget.pushSpectrum(bands)
      } catch {
        // main gone mid-quit: nothing to do
      }
    }, SPECTRUM_INTERVAL_MS)
    return () => {
      clearInterval(id)
      try {
        window.api.widget.pushSpectrum(zeroBands())
      } catch {
        // ignore
      }
    }
  })

  // ---- settings (Settings → Для стрима) ----
  let widgetSaveToken = 0

  async function changeWidget(patch: Partial<WidgetSettings>): Promise<void> {
    const cur = widgetSettings
    if (!cur) return
    const token = ++widgetSaveToken
    widgetSettings = { ...cur, ...patch }
    try {
      const saved = await window.api.widget.setSettings({ ...patch })
      if (token === widgetSaveToken) widgetSettings = saved
      if ('enabled' in patch) applyWidgetStatus(await window.api.widget.getStatus())
    } catch (err) {
      console.warn('[widget] save failed', err)
      if (token !== widgetSaveToken) return
      showToast(t('settings.saveFailed'))
      try {
        widgetSettings = await window.api.widget.getSettings()
      } catch {
        widgetSettings = cur
      }
    }
  }

  type WidgetSliderField = 'holdSec' | 'scale' | 'plate' | 'plateAngle'
  type WidgetColorField = 'accentColor' | 'accentColor2' | 'plateColor' | 'plateColor2'
  type WidgetLiveField = WidgetSliderField | WidgetColorField
  // Sliders and colour pickers update the UI at once and send at most every
  // 120 ms while dragging; the value the user lets go at is always sent.
  function widgetLiveThrottle<T extends number | string>(field: WidgetLiveField): Throttle<T> {
    return createThrottle<T>((v) => {
      void sendWidgetSlider(field, v)
    }, WIDGET_SLIDER_THROTTLE_MS)
  }
  const widgetSliders: Record<WidgetSliderField, Throttle<number>> = {
    holdSec: widgetLiveThrottle<number>('holdSec'),
    scale: widgetLiveThrottle<number>('scale'),
    plate: widgetLiveThrottle<number>('plate'),
    plateAngle: widgetLiveThrottle<number>('plateAngle')
  }
  const widgetColors: Record<WidgetColorField, Throttle<string>> = {
    accentColor: widgetLiveThrottle<string>('accentColor'),
    accentColor2: widgetLiveThrottle<string>('accentColor2'),
    plateColor: widgetLiveThrottle<string>('plateColor'),
    plateColor2: widgetLiveThrottle<string>('plateColor2')
  }
  async function sendWidgetSlider(field: WidgetLiveField, v: number | string): Promise<void> {
    const token = ++widgetSaveToken
    try {
      const saved = await window.api.widget.setSettings({ [field]: v } as Partial<WidgetSettings>)
      if (token !== widgetSaveToken) return
      // A drag still in progress keeps its local value.
      const local = widgetSettings ? widgetSettings[field] : saved[field]
      widgetSettings = { ...saved, [field]: local === v ? saved[field] : local }
    } catch (err) {
      console.warn('[widget] save failed', err)
      if (token !== widgetSaveToken) return
      showToast(t('settings.saveFailed'))
      // Show what main really stored, not the optimistic value (the size
      // hint for the OBS source follows the scale).
      try {
        const stored = await window.api.widget.getSettings()
        if (token === widgetSaveToken) widgetSettings = stored
      } catch {
        // keep the current view; the next save or reload will correct it
      }
    }
  }
  function onWidgetSlider(field: WidgetSliderField, v: number, final: boolean): void {
    if (!widgetSettings || !Number.isFinite(v)) return
    widgetSettings = { ...widgetSettings, [field]: v }
    widgetSliders[field].push(v)
    if (final) widgetSliders[field].flush()
  }
  function onWidgetColor(field: WidgetColorField, raw: string, final: boolean): void {
    const v = normalizeColorInput(raw)
    if (!widgetSettings || !v) return
    widgetSettings = { ...widgetSettings, [field]: v }
    widgetColors[field].push(v)
    if (final) widgetColors[field].flush()
  }

  async function retryWidget(): Promise<void> {
    try {
      applyWidgetStatus(await window.api.widget.retry())
    } catch (err) {
      console.warn('[widget] retry failed', err)
    }
  }

  async function copyWidgetUrl(): Promise<void> {
    const url = widgetStatus?.url
    if (!url) return
    let ok = false
    try {
      ok = await window.api.app.copyText(url)
    } catch {
      ok = false
    }
    showToast(ok ? t('settings.widget.copied') : t('settings.widget.copyFailed'))
  }

  // ---- saved looks (Settings → Для стрима → Пресеты) ----
  let widgetPresets = $state<WidgetPreset[]>([])
  // The inline name field: a new preset ('new') or renaming one (its id).
  let presetEdit = $state<{ target: string; value: string } | null>(null)
  let presetBusy = $state(false)
  const PRESET_NEW = 'new'
  const activePresetId = $derived.by(() => {
    const ws = widgetSettings
    if (!ws) return null
    return widgetPresets.find((p) => lookEquals(ws, p.look))?.id ?? null
  })
  const presetsFull = $derived(widgetPresets.length >= WIDGET_PRESET_CAP)

  // Values still waiting in a slider / colour throttle go out now, so a
  // snapshot taken by main includes them.
  function flushWidgetLive(): void {
    for (const th of Object.values(widgetSliders)) th.flush()
    for (const th of Object.values(widgetColors)) th.flush()
  }
  function cancelWidgetLive(): void {
    for (const th of Object.values(widgetSliders)) th.cancel()
    for (const th of Object.values(widgetColors)) th.cancel()
  }

  // `lock` disables the preset buttons while the call runs. A rename
  // committed on blur doesn't lock: the blur fires on mousedown of the next
  // control, and disabling it then would swallow that click. Main
  // serializes preset writes, so nothing overlaps there.
  async function presetCall(call: () => Promise<WidgetPreset[]>, lock = true): Promise<boolean> {
    if (lock) presetBusy = true
    try {
      widgetPresets = await call()
      return true
    } catch (err) {
      console.warn('[widget] preset change failed', err)
      showToast(t('settings.saveFailed'))
      return false
    } finally {
      if (lock) presetBusy = false
    }
  }

  async function applyWidgetPreset(p: WidgetPreset): Promise<void> {
    const cur = widgetSettings
    if (!cur) return
    // A drag still waiting to be sent would overwrite the preset.
    cancelWidgetLive()
    const token = ++widgetSaveToken
    widgetSettings = { ...cur, ...p.look }
    try {
      const saved = await window.api.widget.applyPreset(p.id)
      if (token === widgetSaveToken) widgetSettings = saved
    } catch (err) {
      console.warn('[widget] applying preset failed', err)
      if (token !== widgetSaveToken) return
      showToast(t('settings.saveFailed'))
      try {
        widgetSettings = await window.api.widget.getSettings()
      } catch {
        widgetSettings = cur
      }
    }
  }

  // Focus goes back to a control of the presets group once the inline
  // field closes from the keyboard (it would drop to <body> otherwise).
  async function focusPresetControl(key: string): Promise<void> {
    await tick()
    document.querySelector<HTMLElement>(`[data-preset-focus="${key}"]`)?.focus({ preventScroll: true })
  }

  function startNewPreset(): void {
    if (presetsFull) return
    presetEdit = {
      target: PRESET_NEW,
      value: defaultPresetName(
        widgetPresets.map((p) => p.name),
        (n) => t('settings.widget.presets.defaultName', { n })
      )
    }
  }
  function startRenamePreset(p: WidgetPreset): void {
    presetEdit = { target: p.id, value: p.name }
  }
  function cancelPresetEdit(fromKeyboard: boolean): void {
    const e = presetEdit
    presetEdit = null
    if (e && fromKeyboard) void focusPresetControl(e.target === PRESET_NEW ? 'new' : `rename-${e.target}`)
  }
  async function commitPresetEdit(fromKeyboard: boolean): Promise<void> {
    const e = presetEdit
    if (!e) return
    const name = cleanPresetName(e.value)
    if (e.target === PRESET_NEW) {
      if (!name) return
      presetEdit = null
      flushWidgetLive()
      const ok = await presetCall(() => window.api.widget.savePreset(name))
      if (ok) showToast(t('settings.widget.presets.saved', { name }))
      if (fromKeyboard) void focusPresetControl('new')
      return
    }
    presetEdit = null
    const p = widgetPresets.find((x) => x.id === e.target)
    if (p && name && name !== p.name) await presetCall(() => window.api.widget.renamePreset(p.id, name), false)
    if (fromKeyboard) void focusPresetControl(`rename-${e.target}`)
  }
  // Cap the field at WIDGET_PRESET_NAME_MAX code points, as main does.
  // maxlength counts UTF-16 units and would cut emoji names in half.
  function clampPresetName(e: Event): void {
    const el = e.currentTarget as HTMLInputElement
    const chars = Array.from(el.value)
    if (chars.length <= WIDGET_PRESET_NAME_MAX) return
    el.value = chars.slice(0, WIDGET_PRESET_NAME_MAX).join('')
    if (presetEdit) presetEdit.value = el.value
  }
  function onPresetNameKey(e: KeyboardEvent): void {
    if (e.key === 'Enter') {
      e.preventDefault()
      void commitPresetEdit(true)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      cancelPresetEdit(true)
    }
  }
  async function updateWidgetPreset(p: WidgetPreset): Promise<void> {
    flushWidgetLive()
    // An empty name keeps the preset's own.
    const ok = await presetCall(() => window.api.widget.savePreset('', p.id))
    if (ok) showToast(t('settings.widget.presets.updated', { name: p.name }))
  }
  async function deleteWidgetPreset(p: WidgetPreset): Promise<void> {
    const ok = await askConfirm(t('settings.widget.presets.deleteConfirm', { name: p.name }), {
      confirmLabel: t('settings.widget.presets.delete'),
      danger: true
    })
    if (!ok) return
    await presetCall(() => window.api.widget.deletePreset(p.id))
  }
  // The inline name field takes focus with its text selected.
  function focusSelect(node: HTMLInputElement): void {
    node.focus({ preventScroll: true })
    node.select()
  }

  // Settings preview: the real widget page in an iframe at the OBS source
  // size, scaled down to the box. The src only changes with the URL, so
  // setting changes (sent over SSE by main) don't reload it. The box size
  // comes from CSS (480×260 in one column, wider/taller in the wide-view
  // right column); the fallbacks cover the first frame before measuring.
  const WIDGET_PREVIEW_MAX_W = 480
  const WIDGET_PREVIEW_H = 260
  let widgetPreviewW = $state(0)
  let widgetPreviewH = $state(0)
  const widgetPreviewUrl = $derived(
    widgetStatus?.running && widgetStatus.url ? widgetStatus.url + '?preview=1' : ''
  )
  const widgetFrame = $derived.by(() => {
    const ws = widgetSettings
    const base = ws && widgetStatus ? widgetStatus.baseSizes?.[ws.view] : undefined
    if (!ws || !base) return null
    const w = Math.round((base.w * ws.scale) / 100)
    const h = Math.round((base.h * ws.scale) / 100)
    const boxW = widgetPreviewW || WIDGET_PREVIEW_MAX_W
    const boxH = widgetPreviewH || WIDGET_PREVIEW_H
    return { w, h, k: previewFit(w, h, boxW, boxH) }
  })
  // One source size for every view and scale (main's WIDGET_CANVAS); the
  // widget sits in the chosen corner of it.
  const widgetObsSize = $derived(widgetStatus?.canvas ? obsSize(widgetStatus.canvas, 100) : null)
  const widgetLine = $derived(widgetStatusLine(widgetStatus))
  const WIDGET_ANCHORS: WidgetSettings['anchor'][] = [
    'top-left',
    'top',
    'top-right',
    'left',
    'center',
    'right',
    'bottom-left',
    'bottom',
    'bottom-right'
  ]
  const WIDGET_SHOW_MODES: WidgetSettings['showMode'][] = ['always', 'onChange']
  const WIDGET_ACCENTS: WidgetSettings['accent'][] = ['cover', 'brand', 'custom']
  const WIDGET_PLATE_MODES: WidgetSettings['plateMode'][] = ['cover', 'dark', 'light', 'custom']
  const widgetColorShown = $derived(widgetSettings ? widgetColorRows(widgetSettings) : null)
  const WIDGET_VIEW_LABELS: Record<WidgetView, string> = {
    card: 'settings.widget.view.card',
    strip: 'settings.widget.view.strip',
    cover: 'settings.widget.view.cover',
    text: 'settings.widget.view.text'
  }

  // Cheap buffering breadcrumb. The "lag" report wasn't reproducible,
  // so rather than chase a ghost we just leave a timestamped trace in
  // main.log (via the console mirror) if the audio element stalls or
  // has to wait for data — next time it happens there's evidence.
  function onAudioStall(key: 'a' | 'b', kind: 'stalled' | 'waiting'): void {
    if (key !== activeAudioKey) return
    console.warn(
      `[audio] ${kind} on ${key} at t=${currentTime.toFixed(1)}s` +
        ` (track=${playing?.id ?? '—'}, downloading=${downloadingIds.size})`
    )
    // 'stalled' fires while a buffer still exists: log only. 'waiting' means
    // playback stopped for lack of data; give it STALL_TIMEOUT_MS to recover
    // by itself before re-resolving.
    if (kind !== 'waiting') return
    const el = key === 'a' ? audioElA : audioElB
    if (!el || el.paused || !playIntent || seeking) return
    disarmStall()
    stallTimer = setTimeout(() => {
      stallTimer = null
      const cur = key === 'a' ? audioElA : audioElB
      if (key !== activeAudioKey || !cur || cur.paused || cur.readyState >= 3) return
      // Offline is handled inside: no attempt is spent.
      handleMediaFailure('stall')
    }, STALL_TIMEOUT_MS)
  }
  function disarmStall(): void {
    if (stallTimer) {
      clearTimeout(stallTimer)
      stallTimer = null
    }
  }

  // blob: URL of the current downloaded track's cover for MediaSession artwork.
  // Cached per track: the metadata effect below reruns on every playing
  // object change, and re-fetching would blank the OS cover each time.
  let mediaArtwork: { id: string; url: string } | null = null
  let mediaArtworkGen = 0
  function dropMediaArtwork(): void {
    if (mediaArtwork) URL.revokeObjectURL(mediaArtwork.url)
    mediaArtwork = null
  }

  // Keep navigator.mediaSession in sync with the current track + play
  // state. Chromium forwards this to OS-level media controls (Windows
  // SMTC / macOS Now Playing / Linux MPRIS), so the lockscreen widget
  // and dedicated keyboard media keys both "just work" without any
  // native modules. The action handlers themselves are wired once in
  // onMount; only the metadata + playbackState change per track.
  // Metadata only: no isPlaying read here, so play/pause doesn't rebuild it.
  $effect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    if (!playing) {
      navigator.mediaSession.metadata = null
      dropMediaArtwork()
      return
    }
    const meta = { title: playing.title, artist: playing.artist, album: playing.sourceListTitle ?? '' }
    const thumb = playing.thumbnail
    const art = (src: string): MediaImage[] => [
      { src, sizes: '256x256', type: 'image/jpeg' },
      { src, sizes: '512x512', type: 'image/jpeg' }
    ]
    if (thumb && thumb.startsWith('media:')) {
      // MediaImage only accepts http(s)/data/blob, so a downloaded track's
      // cached cover (media://thumb/…) goes to the OS as a blob: URL,
      // fetched once per track.
      const trackId = playing.id
      if (mediaArtwork?.id === trackId) {
        navigator.mediaSession.metadata = new MediaMetadata({ ...meta, artwork: art(mediaArtwork.url) })
        return
      }
      dropMediaArtwork()
      navigator.mediaSession.metadata = new MediaMetadata({ ...meta, artwork: [] })
      const gen = ++mediaArtworkGen
      void fetch(thumb)
        .then((r) => (r.ok ? r.blob() : null))
        .then((b) => {
          // A newer run (another track, or this one again) owns the artwork.
          if (!b || gen !== mediaArtworkGen || playing?.id !== trackId) return
          mediaArtwork = { id: trackId, url: URL.createObjectURL(b) }
          navigator.mediaSession.metadata = new MediaMetadata({
            title: playing.title,
            artist: playing.artist,
            album: playing.sourceListTitle ?? '',
            artwork: art(mediaArtwork.url)
          })
        })
        .catch(() => undefined)
    } else {
      // A remote YT thumbnail: Chromium fetches it and hands the bitmap to the OS.
      mediaArtworkGen++
      dropMediaArtwork()
      navigator.mediaSession.metadata = new MediaMetadata({ ...meta, artwork: thumb ? art(thumb) : [] })
    }
  })

  $effect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    navigator.mediaSession.playbackState = !playing ? 'none' : isPlaying ? 'playing' : 'paused'
  })

  // Push the current position/duration into the OS media session. A session
  // that reports a valid position state reads as "full-featured" to Windows
  // SMTC, which makes it more likely to stay the active session that hardware
  // media keys route to (the keys are flaky mainly when another running media
  // app — e.g. Spotify — grabbed the session, or Chromium let it go stale).
  // Called from the active audio element's timeupdate / loadedmetadata /
  // seeked. setPositionState throws on inconsistent values, hence the guard.
  function syncMediaPositionState(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    if (typeof navigator.mediaSession.setPositionState !== 'function') return
    try {
      if (playing && Number.isFinite(duration) && duration > 0) {
        navigator.mediaSession.setPositionState({
          duration,
          position: Math.max(0, Math.min(currentTime, duration)),
          playbackRate: 1
        })
      } else {
        navigator.mediaSession.setPositionState()
      }
    } catch {
      // inconsistent position/duration (e.g. mid-load) — ignore
    }
  }

  // ---- follow-scroll: keep the playing track visible -----------------------
  // When the open playlist IS the one playing, track changes scroll the
  // highlighted row into view. block:'nearest' = zero movement when the row
  // is already visible, minimal movement otherwise — so shuffle jumps don't
  // centre-snap the list around. Two guards keep it polite:
  //  - lastManualScrollAt: skip while the user drove the list in the last 5s
  //    (wheel listener in onMount) so we never fight their scrolling;
  //  - lastAutoScrollKey: `playing` is re-created by unrelated updates (like
  //    toggles, sourceList syncs), so we only act when the actual
  //    (track, playlist, view) combination changes — not on object churn.
  let lastManualScrollAt = 0
  let lastAutoScrollKey = ''

  // Row of the open playlist that is playing. In the list the player walks,
  // that is the cursor row (keyed by setVideoId || id), so a video listed
  // twice lights up once, at the copy that actually plays. A queued track
  // (the cursor stays on its list row), a tail track or a track from
  // another list falls back to the first row with the same video id.
  const playingRowIndex = $derived.by(() => {
    const p = playing
    const tracks = playlistView?.tracks
    if (!p || !tracks || tracks.length === 0) return -1
    if (openPlaylistId && openPlaylistId === p.sourceListId && p.cursor && !p.cursor.tail) {
      const loc = locateCursor(tracks, p.cursor)
      if (loc.exact && tracks[loc.index]?.id === p.id) return loc.index
    }
    return tracks.findIndex((r) => r.id === p.id)
  })

  $effect(() => {
    const id = playing?.id
    const srcId = playing?.sourceListId
    // Tracking playlistView/playlistLoading is load-bearing: on navigation
    // back into the playing playlist the rows render ASYNCHRONOUSLY — on the
    // first flush the list is empty (or, for Downloaded, still shows the
    // previous playlist). Without these deps the effect would fire once
    // against the stale/empty DOM and never retry.
    const rowCount = playlistView?.tracks.length ?? 0
    // Key on the playing row's identity, not its position: a drag, pin or
    // removal above it shifts the index but must not re-scroll the list.
    const playingRow = playingRowIndex >= 0 ? playlistView?.tracks[playingRowIndex] : undefined
    const rowId = playingRow ? rowKey(playingRow) : ''
    const key = `${id}|${rowId}|${openPlaylistId}|${view}`
    if (!id || miniMode || view !== 'playlist' || playlistLoading) return
    if (!openPlaylistId || openPlaylistId !== srcId) return
    if (rowCount === 0) return
    if (key === lastAutoScrollKey) return
    if (Date.now() - lastManualScrollAt < 5000) {
      // Consume the key WITHOUT scrolling — once the user stops scrolling we
      // shouldn't later yank the list for a track change they already saw.
      lastAutoScrollKey = key
      return
    }
    // Only one row carries .current (see playingRowIndex): with a video
    // listed twice the scroll follows the copy that is really playing.
    const row = document.querySelector('.track-list .track-row.current')
    // Row not rendered yet → do NOT consume the key; the playlistView /
    // playlistLoading deps re-fire this effect when the rows land.
    if (!row) return
    lastAutoScrollKey = key
    row.closest('.track-li')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  })

  // ---- shuffle / repeat / queue ------------------------------------------
  // Persisted in config so the streamer use case ("set my modes once, leave
  // them") survives restarts. Loaded from window.api.settings on mount.
  let shuffleMode = $state(false)
  let repeatMode = $state<RepeatMode>('off')
  // Explicit "play next / add to queue" list, EPHEMERAL — lives only in the
  // current session. When the current track ends we shift the head off
  // this queue before falling through to playNext on the sourceList. Same
  // queue is used regardless of where tracks were queued from (playlist,
  // search, downloaded). Reset on auth disconnect along with other player
  // state.
  let userQueue = $state<SearchResult[]>([])
  // Recent-played stack for shuffle prev — without it, shuffle-prev would
  // pick another random track which feels arbitrary. Capped at 50 to
  // avoid unbounded growth on long listening sessions.
  let playHistory = $state<SearchResult[]>([])

  // Throttle for "save session on timeupdate" — every 5 seconds while
  // playing is enough to recover within striking distance of where the
  // user actually left off. We piggy-back on the timeupdate handler so
  // we don't need a separate setInterval.
  let lastSessionSaveAt = 0
  const SESSION_SAVE_INTERVAL_MS = 5000

  // Builds a snapshot of the current player state and persists it. Called
  // only when the track or the list changes (commit, list sync, radio
  // re-point); the position alone goes through persistPosition, which main
  // keeps in memory and writes at most every few seconds.
  function persistSessionFull(timeOverride?: number): void {
    if (!playing) return
    const time = typeof timeOverride === 'number' ? timeOverride : currentTime
    // The playing object and SearchResult share enough shape that we can
    // narrow both into a SessionTrack with one helper. Plain objects only:
    // $state proxies can't cross IPC.
    const trackOf = (t: {
      id: string
      title: string
      artist: string
      thumbnail: string
      duration?: string
    }): SessionTrack => ({
      id: t.id,
      title: t.title,
      artist: t.artist ?? '',
      thumbnail: t.thumbnail ?? '',
      duration: t.duration
    })
    const payload: LastSession = {
      track: trackOf(playing),
      sourceList: (playing.sourceList ?? []).map(trackOf),
      sourceListId: playing.sourceListId,
      sourceListTitle: playing.sourceListTitle,
      currentTime: Number.isFinite(time) ? time : 0
    }
    const idx = playing.cursor?.index
    if (playing.cursor?.tail) payload.afterList = true
    else if (typeof idx === 'number' && idx >= 0) payload.cursorIndex = idx
    lastSessionSaveAt = Date.now()
    void window.api.session.set(payload).catch((err) => console.warn('session save failed', err))
  }

  // Position only. Skipped for a restored-but-never-played session (empty
  // streamUrl) so its saved position survives.
  function persistPosition(timeOverride?: number): void {
    if (!playing || !playing.streamUrl) return
    const time = typeof timeOverride === 'number' ? timeOverride : currentTime
    if (!Number.isFinite(time) || time < 0) return
    lastSessionSaveAt = Date.now()
    void window.api.session
      .setPosition(playing.id, time)
      .catch((err) => console.warn('session position save failed', err))
  }

  function maybePersistSessionOnTime(): void {
    if (!playing) return
    if (Date.now() - lastSessionSaveAt < SESSION_SAVE_INTERVAL_MS) return
    persistPosition()
  }

  // Hydrates `playing` from a saved LastSession WITHOUT resolving the
  // stream. The player bar appears with the right cover, title, artist
  // and seek-position; clicking Play triggers playTrack via togglePlay,
  // which resolves, seeks to pendingResumeTime, and starts audio.
  function hydrateDeferredSession(saved: LastSession): void {
    const list: SearchResult[] = (saved.sourceList ?? []).map((t) => ({
      id: t.id,
      title: t.title,
      artist: t.artist,
      duration: t.duration ?? '',
      thumbnail: t.thumbnail
    }))
    const trackAsResult: SearchResult = {
      id: saved.track.id,
      title: saved.track.title,
      artist: saved.track.artist,
      duration: saved.track.duration ?? '',
      thumbnail: saved.track.thumbnail
    }
    const sourceList = list.length > 0 ? list : [trackAsResult]
    // The saved index wins when it still points at this track (duplicate
    // rows); older configs without it fall back to the first match by id.
    // A track from the autoplay tail is not in the list: its cursor sits
    // after the list, so the next tracks are similar ones again.
    const ci = saved.cursorIndex
    const cursor: ListCursor | null =
      saved.afterList && !list.some((r) => r.id === saved.track.id)
        ? { key: saved.track.id, index: 0, tail: true }
        : typeof ci === 'number' && sourceList[ci]?.id === saved.track.id
          ? { key: rowKeyOf(sourceList[ci]), index: ci }
          : cursorFor(sourceList, trackAsResult)
    playing = {
      id: trackAsResult.id,
      title: trackAsResult.title,
      artist: trackAsResult.artist,
      format: '',
      // Empty streamUrl is the "deferred resume" marker — togglePlay sees
      // this and routes a Play click into playTrack rather than audioEl.
      streamUrl: '',
      thumbnail: trackAsResult.thumbnail,
      sourceList,
      sourceListId: saved.sourceListId,
      sourceListTitle: saved.sourceListTitle,
      cursor,
      expiresAt: null
    }
    pendingResumeTime = saved.currentTime > 1 ? saved.currentTime : null
    pendingResumeId = pendingResumeTime !== null ? saved.track.id : null
    // Seed the UI clock to the saved position so the seek bar already
    // shows the right spot before audio actually loads.
    currentTime = Number.isFinite(saved.currentTime) ? saved.currentTime : 0
    duration = 0
    isPlaying = false
    playStatus = 'idle'
  }

  function fmtTime(s: number): string {
    if (!Number.isFinite(s) || s < 0) return '0:00'
    const m = Math.floor(s / 60)
    const sec = Math.floor(s % 60)
    return `${m}:${sec.toString().padStart(2, '0')}`
  }

  // "5:30" → 330; "1:23:45" → 5025; bogus input → 0.
  function parseDuration(s: string): number {
    if (!s) return 0
    const parts = s.split(':').map((p) => Number(p))
    if (parts.some((n) => Number.isNaN(n))) return 0
    if (parts.length === 2) return parts[0] * 60 + parts[1]
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
    return 0
  }

  // Renders a total duration as "4 часа 26 минут" / "4 hours 26 minutes".
  // Below an hour we drop the "hours" segment entirely. Returns '' for 0
  // so the caller can hide the chip when the playlist has no durations
  // (e.g. the Downloaded virtual playlist, where the manifest doesn't
  // carry track durations).
  function formatTotalDuration(seconds: number, lng: Lang): string {
    if (seconds <= 0) return ''
    const totalMinutes = Math.max(1, Math.round(seconds / 60))
    const hours = Math.floor(totalMinutes / 60)
    const minutes = totalMinutes % 60
    if (lng === 'ru') {
      const hourWord = pluralRu(hours, ['час', 'часа', 'часов'])
      const minWord = pluralRu(minutes, ['минута', 'минуты', 'минут'])
      if (hours > 0 && minutes > 0) return `${hours} ${hourWord} ${minutes} ${minWord}`
      if (hours > 0) return `${hours} ${hourWord}`
      return `${minutes} ${minWord}`
    }
    const hourWord = hours === 1 ? 'hour' : 'hours'
    const minWord = minutes === 1 ? 'minute' : 'minutes'
    if (hours > 0 && minutes > 0) return `${hours} ${hourWord} ${minutes} ${minWord}`
    if (hours > 0) return `${hours} ${hourWord}`
    return `${minutes} ${minWord}`
  }

  // Artist subscriber line normaliser. YT returns one of two shapes:
  //   "1.2K subscribers" / "1.2 тыс. подписчиков"  — already complete
  //   "1.2K" / "138"                              — bare count, no unit
  // We tack on a localised "subscribers" suffix only when the second
  // case is detected (no letter past the count in our locale's set).
  function formatSubscriberLine(raw: string, lng: Lang): string {
    if (!raw) return ''
    const trimmed = raw.trim()
    // Already carries word characters past the count → assume complete.
    // Cyrillic "тыс." / "млн" + Latin "K"/"M" thousand-suffixes don't
    // count as the word — actual subscriber word is e.g. "subscribers"
    // / "подписчиков", which is always >3 letters. Detect that.
    const wordMatch = /[A-Za-zА-Яа-яЁё]{4,}/.exec(trimmed)
    if (wordMatch) return trimmed
    return `${trimmed} ${t('artist.subscribers')}`
  }

  // Play side of every play/pause control (button, Space, tray, SMTC,
  // playlist header).
  function resumePlayback(): void {
    if (!playing) return
    // Play while the ended track waits for its similar tracks: the user
    // wants this track again, the pending switch is dropped.
    cancelAdvanceWait()
    // Deferred-resume state: playing is hydrated but streamUrl is empty
    // (session restored on launch). Play kicks off the actual resolve +
    // seek + start via playTrack; canplay reads pendingResumeTime and lands
    // on the saved position.
    if (!playing.streamUrl) {
      if (pending?.kind === 'user' && pending.trackId === playing.id) return
      const row = currentRow()
      if (!row) return
      void playTrack(row, playing.sourceList, playingContext(), {
        origin: 'user',
        cursor: playing.cursor
      })
      return
    }
    const el = audioEl
    if (!el) return
    // The track was given up on while playing and the auto-skip to its
    // successor is already resolving: Play leaves it alone. Retrying here
    // would supersede the skip with another resolve of the failed track and
    // count the same failure twice toward the skip limit.
    if (gaveUpForGen === committedGen && pending?.kind === 'auto') return
    // Play on a track that ended restarts it from 0:00: a new play for
    // history. The position goes back to 0 before any branch, so the
    // expiry re-resolve below (which resumes at the current position)
    // replays from the start too instead of landing on the end again.
    if (el.ended) {
      beginPlay(playCount, playing.id)
      try {
        el.currentTime = 0
      } catch {
        // Not seekable yet: the play below starts from 0 anyway.
      }
      currentTime = 0
    }
    // An explicit Play may retry a track that was given up on while paused.
    // The recovery budget starts over (it refills only through playback,
    // so it would stay spent forever while nothing plays).
    const gaveUp = gaveUpForGen === committedGen
    // Same rule as onAudioElementError: an aborted fetch (code 1) is not a
    // failure and must not force a fresh re-resolve.
    const mediaError = !!el.error && classifyMediaError(el.error.code, srcOf(activeAudioKey)) === 'recover'
    recovery = recoveryOnExplicitPlay(recovery, gaveUp, mediaError)
    gaveUpForGen = 0
    if ((gaveUp || mediaError) && playFailure?.kind === 'media' && playFailure.track.id === playing.id) {
      playFailure = null
      playStatus = 'playing'
    }
    // An element holding a media error can't play its current URL: go
    // straight to a fresh re-resolve (handleMediaFailure also honours
    // offline and an in-flight user/recover request).
    if (mediaError) {
      playIntent = true
      handleMediaFailure('retry')
      return
    }
    // A URL about to expire (a long pause in the tray) is re-resolved up
    // front instead of waiting for a 403.
    if (playing.expiresAt && playing.expiresAt - Date.now() < EXPIRY_MARGIN_MS && !pending) {
      playIntent = true
      // Offline a re-resolve can't work: the buffered data plays, and a
      // failure of the old URL is deferred until the network returns.
      if (navigator.onLine === false) {
        recoverWhenOnline = true
        safePlay(el)
        return
      }
      void recoverActive('expired')
      return
    }
    if (el.paused) safePlay(el)
  }

  function pausePlayback(): void {
    // A fade in progress is completed first, so the paused element is the
    // incoming track and nothing keeps sounding underneath.
    if (crossfadeActive) finishCrossfade(activeAudioKey === 'a' ? 'b' : 'a', activeAudioKey)
    const el = audioEl
    if (el && !el.paused) el.pause()
    playIntent = false
    disarmStall()
    recoverWhenOnline = false
  }

  function togglePlay(): void {
    if (playing && !playing.streamUrl) {
      resumePlayback()
      return
    }
    if (!audioEl) return
    if (audioEl.paused) resumePlayback()
    else pausePlayback()
  }

  // Two-handler seek interaction: oninput updates state for visual
  // thumb tracking + flips `seeking` to mute timeupdate's fight-back;
  // onchange commits the final value from the DOM (authoritative) to
  // audio. Reading e.currentTarget.value rather than relying on the
  // bound `currentTime` sidesteps Svelte 5's undefined-ordering when
  // bind:value runs alongside our own handlers.
  function onSeekInput(e: Event): void {
    seeking = true
    currentTime = Number((e.currentTarget as HTMLInputElement).value)
  }
  function onSeekCommit(e: Event): void {
    const v = Number((e.currentTarget as HTMLInputElement).value)
    if (audioEl && Number.isFinite(v)) {
      // Back to the very start of a track that ended or already counted:
      // listening again is a new play for history. A seek back within a
      // play that hasn't counted yet keeps that play.
      if (v <= 1 && (audioEl.ended || playCount.counted)) beginPlay(playCount, playing?.id ?? null)
      audioEl.currentTime = v
      currentTime = v
    }
    seeking = false
  }
  // The drag ended without a `change` (press on the thumb without moving,
  // a right/middle click, a drag back to the start value, the input got
  // disabled mid-drag): `seeking` must not stay latched, or the position
  // freezes and crossfade / the stall watchdog stay off. Deferred one task
  // so a `change` from the same release commits its value first.
  function endSeek(): void {
    if (!seeking) return
    setTimeout(() => {
      if (!seeking) return
      seeking = false
      if (audioEl) currentTime = audioEl.currentTime
    }, 0)
  }
  function onVolumeInput(e: Event): void {
    // Dragging the slider up while muted unmutes — matches how every
    // other music player behaves (setVolumeLevel handles it). The $effect
    // higher up applies the new volume + mute state to both elements.
    setVolumeLevel(Number((e.target as HTMLInputElement).value))
  }
  function toggleMute(): void {
    // Slider dragged all the way down: "unmute" means bring the sound
    // back, not flip a flag over silence.
    if (volume === 0) {
      setVolumeLevel(lastAudibleVolume)
      muted = false
      return
    }
    muted = !muted
  }
  // Mouse wheel over the volume control: 5% per notch, like the hotkeys.
  // An action rather than `onwheel`: Svelte attaches wheel handlers as
  // passive, and we must preventDefault so the page doesn't scroll too.
  // The step is proportional to the scroll distance (one notch = 100px in
  // Chromium = 5%), capped at 5% per event: a touchpad fires dozens of
  // small events per swipe, and a flat 5% per event flung the slider to
  // the end. Sub-1% leftovers accumulate until they make a whole percent.
  //
  // macOS "natural scrolling" flips the sign of deltaY (content follows the
  // fingers), which made a swipe UP lower the volume on the Mac. When it's
  // on we flip it back, so the volume follows the physical gesture — swipe
  // up / wheel away = louder — same as on Windows. Read from main at mount
  // and again whenever the window regains focus (the user may have toggled
  // it in System Settings meanwhile).
  let volumeWheelAcc = 0
  let wheelInverted = false
  function refreshWheelInverted(): void {
    if (!isMac) return
    void window.api.app.naturalScroll().then((v) => (wheelInverted = v)).catch(() => {})
  }
  function volumeWheel(node: HTMLElement): { destroy: () => void } {
    const onWheel = (e: WheelEvent): void => {
      if (e.deltaY === 0) return
      e.preventDefault()
      const raw = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * 800 : e.deltaY
      const px = wheelInverted ? -raw : raw
      volumeWheelAcc += Math.max(-0.05, Math.min(0.05, (-px / 100) * 0.05))
      const step = Math.trunc(volumeWheelAcc * 100) / 100
      if (step === 0) return
      volumeWheelAcc -= step
      setVolumeLevel((muted ? 0 : volume) + step)
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return { destroy: () => node.removeEventListener('wheel', onWheel) }
  }

  // Mini-player volume popup visibility. Driven by EXPLICIT mouse/focus events
  // rather than CSS :hover — paid for in blood: the mini-shell is a
  // `-webkit-app-region: drag` surface, and Chromium suppresses CSS :hover
  // over a drag region, so the hover-reveal never fired in the real Electron
  // window (it "worked" only in a plain-browser test harness, which has no
  // drag region). no-drag elements still receive JS pointer events (that's why
  // the click-to-mute worked), so we wire onpointerenter/leave/focus directly.
  // A short close delay bridges the gap between the button and the popup so
  // moving the cursor across it doesn't snap the slider shut.
  let miniVolOpen = $state(false)
  let miniVolCloseTimer: ReturnType<typeof setTimeout> | null = null
  function openMiniVol(): void {
    if (miniVolCloseTimer) {
      clearTimeout(miniVolCloseTimer)
      miniVolCloseTimer = null
    }
    miniVolOpen = true
  }
  function closeMiniVolSoon(): void {
    if (miniVolCloseTimer) clearTimeout(miniVolCloseTimer)
    miniVolCloseTimer = setTimeout(() => {
      miniVolOpen = false
      miniVolCloseTimer = null
    }, 220)
  }

  async function toggleShuffle(): Promise<void> {
    shuffleMode = !shuffleMode
    shufflePlan = null
    // Shuffle switched on mid-list starts a fresh round over the whole
    // list, not just the rows not yet reached in order.
    if (shuffleMode) restartShuffleRound()
    maybeFetchTail()
    await window.api.settings.setShuffleMode(shuffleMode)
  }

  async function cycleRepeat(): Promise<void> {
    const was = repeatMode
    repeatMode = repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off'
    // Rows played while looping don't count as this round's.
    if (was === 'all') restartShuffleRound()
    shufflePlan = null
    maybeFetchTail()
    await window.api.settings.setRepeatMode(repeatMode)
  }

  // ---- queue actions ------------------------------------------------------
  // Tracks landed via these two go to the user's explicit queue, which
  // takes priority over sourceList traversal in playNext(). Both call
  // showToast so the user gets confirmation that the action landed.
  function queuePlayNext(track: SearchResult): void {
    if (track.unavailable) return
    userQueue = [track, ...userQueue]
    showToast(t('toast.playNextAdded', { title: track.title }))
  }

  function queueAppend(track: SearchResult): void {
    if (track.unavailable) return
    userQueue = [...userQueue, track]
    showToast(t('toast.queueAdded', { title: track.title }))
  }

  // ---- toast notifications -----------------------------------------------
  // Single live toast at a time; new toast replaces the old. Stays up for a
  // time that grows with the text (2.5-6 s, see toastDuration). Announced
  // through a live region that is always in the DOM.
  let toast = $state<{ msg: string; ts: number } | null>(null)
  let toastTimer: ReturnType<typeof setTimeout> | null = null
  // First run after an install went through: say which version is running now.
  let installedAnnounced = false
  function announceInstalled(s: UpdateState | null): void {
    if (installedAnnounced || !s?.justInstalled) return
    installedAnnounced = true
    showToast(t('update.installedToast', { version: s.justInstalled }))
  }

  function showToast(msg: string): void {
    toast = { msg, ts: Date.now() }
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => {
      toast = null
      toastTimer = null
    }, toastDuration(msg))
  }

  // ---- confirm dialog ----------------------------------------------------
  // Promise-based replacement for the browser's native confirm(). Native
  // confirm draws a Windows-themed prompt that breaks the app's glass /
  // aurora aesthetic; this one matches Settings cards.
  //
  // Usage:
  //   const ok = await askConfirm(t('playlist.resetConfirm'))
  //   if (!ok) return
  let confirmDialog = $state<{
    // Per question: a new question remounts the card, so focus starts on
    // Cancel again and the alertdialog is announced anew.
    id: number
    message: string
    confirmLabel: string
    cancelLabel: string
    danger: boolean
    resolve: (value: boolean) => void
  } | null>(null)

  let confirmSeq = 0
  function askConfirm(
    message: string,
    opts: { confirmLabel?: string; cancelLabel?: string; danger?: boolean } = {}
  ): Promise<boolean> {
    // A second question while one is open cancels the first, so its
    // caller doesn't wait forever.
    if (confirmDialog) confirmDialog.resolve(false)
    return new Promise<boolean>((resolve) => {
      confirmDialog = {
        id: ++confirmSeq,
        message,
        confirmLabel: opts.confirmLabel ?? t('confirm.ok'),
        cancelLabel: opts.cancelLabel ?? t('confirm.cancel'),
        danger: opts.danger ?? false,
        resolve
      }
    })
  }

  function closeConfirm(answer: boolean): void {
    const d = confirmDialog
    confirmDialog = null
    if (d) d.resolve(answer)
  }

  // ---- context menu ------------------------------------------------------
  // Floating right-click menu on track rows. Single shared state — at
  // most one menu open at a time. Closes on outside-click / ESC / item
  // pick. The menu's items are computed per-track (per call site) and
  // passed in via openCtxMenu so the same component handles playlist /
  // search / Downloaded / future surfaces.
  interface CtxMenuItem {
    label: string
    // SVG path string (24×24 viewBox, `fill="currentColor"`). Rendered
    // as a 16×16 icon at the left of the item. We pass the raw path
    // instead of an icon-name lookup so each surface that builds a
    // menu can use whatever shape it wants without a central registry.
    iconPath?: string
    danger?: boolean
    disabled?: boolean
    onSelect: () => void
  }
  interface CtxMenuState {
    x: number
    y: number
    items: CtxMenuItem[]
  }
  let ctxMenu = $state<CtxMenuState | null>(null)
  // Bound to the rendered menu node so the clamp effect can measure + position
  // it. Goes null when the menu closes (the {#if} removes the node).
  let ctxMenuEl = $state<HTMLElement | null>(null)
  // The row the menu was opened from: focus goes back there when the menu
  // closes from the keyboard or after picking an item.
  let ctxReturnFocus: FocusReturn | null = null
  // Arrow keys drive the menu: hover highlight is off until the pointer
  // moves again (see the .ctx-menu.kbd CSS).
  let ctxKbd = $state(false)

  // The menu was opened from the keyboard (ContextMenu key, Shift+F10).
  let ctxFromKeyboard = false

  // Focus on every open (node reuse included, same reason as the clamp
  // effect below). From the keyboard: the first enabled item, so Enter
  // works right away. From the mouse: the menu itself, so a stray Space or
  // Enter activates nothing; the arrow keys move into the items.
  $effect(() => {
    const menu = ctxMenu
    const node = ctxMenuEl
    if (!menu || !node) return
    const raf = requestAnimationFrame(() => {
      const first = ctxFromKeyboard ? node.querySelector<HTMLElement>('.ctx-item:not(:disabled)') : null
      ;(first ?? node).focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(raf)
  })

  function onCtxMenuKeyDown(e: KeyboardEvent): void {
    const node = ctxMenuEl
    if (!node) return
    if (e.key === 'Tab') {
      e.preventDefault()
      closeCtxMenu(true)
      return
    }
    // Space or Enter on the menu itself (opened by the mouse): nothing to
    // activate, and no playback hotkey either.
    if ((e.key === ' ' || e.key === 'Enter') && e.target === node) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    e.stopPropagation()
    ctxKbd = true
    const items = Array.from(node.querySelectorAll<HTMLButtonElement>('.ctx-item'))
    const current = items.findIndex((el) => el === document.activeElement)
    const next = menuNavIndex(
      current,
      items.map((el) => !el.disabled),
      e.key
    )
    if (next >= 0) items[next].focus()
  }

  // Keeps the context menu inside the window on EVERY open. The menu opens at
  // the raw click coords (ctxMenu.x/y via the style: directives), so a click
  // near the right/bottom edge would spill it — and clip its lower items —
  // off-screen. This effect re-runs whenever `ctxMenu` changes (each open is a
  // fresh object) or the node mounts: it measures the real rendered size
  // (offsetWidth/Height — layout dims, unaffected by the scale transition,
  // which is a CSS transform) and writes clamped left/top straight onto the
  // node, with an 8px margin.
  //
  // Why an $effect and NOT a `use:` action (paid for in blood): an action's
  // body only runs on element CREATION. On a second right-click WITHOUT closing
  // the menu, Svelte REUSES the same .ctx-menu node (only the style: coords
  // update), so the action never re-ran and the second menu spilled off-screen
  // even though the first was clamped. The effect tracks ctxMenu, so it fires
  // on every open including node reuse. The rAF retry covers a layout that
  // isn't final on the first tick.
  $effect(() => {
    const menu = ctxMenu
    const node = ctxMenuEl
    if (!menu || !node) return
    const place = (): void => {
      const margin = 8
      const x = Math.max(
        margin,
        Math.min(menu.x, window.innerWidth - node.offsetWidth - margin)
      )
      const y = Math.max(
        margin,
        Math.min(menu.y, window.innerHeight - node.offsetHeight - margin)
      )
      node.style.left = `${x}px`
      node.style.top = `${y}px`
    }
    place()
    const raf = requestAnimationFrame(place)
    return () => cancelAnimationFrame(raf)
  })

  // ---- add-to-playlist modal --------------------------------------------
  // Opened from the track context menu. Holds the track being added, the
  // user's editable playlists (lazy-loaded once, then cached), a "Recent"
  // subset shown first, a live search filter, and a show-all toggle so the
  // tile grid stays compact in a small window. `busyId` marks the tile
  // whose add is in flight (spinner + disabled); the modal closes on a
  // successful add, so there's no persistent "added" state to track.
  interface AddToPlaylistState {
    track: SearchResult
    playlists: HomeItem[]
    recent: RecentPlaylist[]
    loading: boolean
    query: string
    showAll: boolean
    busyId: string | null
  }
  let addModal = $state<AddToPlaylistState | null>(null)
  let addCardEl = $state<HTMLElement | null>(null)
  // The playlists arrive after the card opened (first open of a session):
  // while focus still sits on the card itself, move it to the search field
  // or the first tile once they are there.
  $effect(() => {
    const el = addCardEl
    if (!el || !addModal || addModal.loading) return
    const raf = requestAnimationFrame(() => {
      if (document.activeElement !== el) return
      el.querySelector<HTMLElement>('.add-search, .add-tile:not(:disabled)')?.focus()
    })
    return () => cancelAnimationFrame(raf)
  })
  // Editable-playlist cache so re-opening the modal is instant. Dropped on
  // auth refresh / disconnect alongside the other library caches.
  let addablePlaylistsCache: HomeItem[] | null = null
  // Ids (without the VL prefix) of the playlists the user can edit, once
  // known: the empty-playlist screen only suggests adding tracks to those.
  let editablePlaylistIds = $state<ReadonlySet<string> | null>(null)
  // The last ask for the editable list failed; asked again once the
  // connection comes back.
  let editableFailed = $state(false)
  function setAddablePlaylists(list: HomeItem[] | null): void {
    addablePlaylistsCache = list
    editablePlaylistIds = list ? new Set(list.map((p) => p.id.replace(/^VL/, ''))) : null
    editableFailed = false
  }
  let editableLoadStarted = false
  // Empty-screen variant for a playlist (see lib/empty-playlist.ts).
  function playlistEmptyKind(id: string | null, view: PlaylistView | null): EmptyPlaylistKind {
    return emptyPlaylistKind({
      id,
      isAlbum: view?.isAlbum,
      editableIds: editablePlaylistIds,
      editableFailed,
      library: libraryPlaylists?.items ?? null
    })
  }
  // An empty ordinary playlist on screen: learn whether it is editable.
  $effect(() => {
    const id = openPlaylistId
    if (view !== 'playlist' || !id || playlistLoading || playlistError) return
    if (!playlistView || playlistView.tracks.length > 0 || playlistView.isAlbum) return
    if (isDownloadedId(id) || isLikedMusicId(id) || isRadioId(id)) return
    if (editablePlaylistIds !== null || editableFailed) return
    untrack(ensureEditableIds)
  })
  // Learns the editable list for an empty playlist screen (once per account).
  function ensureEditableIds(): void {
    if (addablePlaylistsCache || editableLoadStarted) return
    editableLoadStarted = true
    const gen = accountGen
    window.api.playlist
      .addable()
      .then((list) => {
        if (gen === accountGen) setAddablePlaylists(list)
      })
      .catch((err) => {
        console.warn('[playlist] editable list failed:', err)
        if (gen === accountGen) editableFailed = true
      })
      .finally(() => {
        editableLoadStarted = false
      })
  }
  // How many tiles to show before the "Show all" toggle reveals the rest.
  const ADD_MODAL_COLLAPSED_COUNT = 6

  // Reusable Material-style icon path strings for context-menu items.
  // 24×24 viewBox, single-path. Mirror YT Music's vocabulary so users
  // get instant visual recognition.
  const CTX_ICONS = {
    // playlist_play — list of lines + right-pointing play arrow
    playNext: 'M3 10h11v2H3v-2zm0-4h11v2H3V6zm0 8h7v2H3v-2zm14-4v8l6-4-6-4z',
    // playlist_add — list of lines + plus
    addToQueue: 'M14 10H2v2h12v-2zm0-4H2v2h12V6zM2 14h8v2H2v-2zm19-3h-2V8h-2v3h-2v2h2v3h2v-3h2v-2z',
    // library_add / playlist-with-plus — list of lines + a boxed plus,
    // distinct from addToQueue so "add to queue" and "add to playlist"
    // don't read as the same action in the menu.
    addToPlaylist: 'M2 6v2h12V6H2zm0 4v2h9v-2H2zm0 4v2h9v-2H2zm14-2v3h-3v2h3v3h2v-3h3v-2h-3v-3h-2z',
    // push_pin — slanted thumbtack (pinned indicator)
    pin: 'M16 9V4l1-1V1H7v2l1 1v5l-2 2v2h5v7l1 1 1-1v-7h5v-2l-2-2z',
    // push_pin outline — same pin shape but outline-only
    unpin: 'M14 4v5l2 2v2h-5v7l-1 1-1-1v-7H4v-2l2-2V4H4V2h14v2h-2zm-2 0H8v5l-2 2h10l-2-2V4z',
    // favorite (filled heart) — like
    like: 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z',
    // favorite_border (outline heart) — unlike
    unlike: 'M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55l-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z',
    // radio — broadcast tower with dot
    radio: 'M3.24 6.15C2.51 6.43 2 7.17 2 8v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8c0-1.1-.9-2-2-2H8.3l8.26-3.34L15.88 1 3.24 6.15zM7 20c-1.66 0-3-1.34-3-3s1.34-3 3-3 3 1.34 3 3-1.34 3-3 3zm13-8h-2v-2h-2v2H4V8h16v4z',
    // delete (trash can) — remove from playlist
    removeFromPlaylist: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
    // link (chain) — copy YouTube link to the track
    copyLink: 'M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z'
  }

  // Copies a shareable YouTube link for the track to the clipboard. Uses the
  // music.youtube.com/watch?v=<id> form — same as YT Music's own Share — so
  // the link opens as a music track, not a plain video. Clipboard write goes
  // through main (Electron's clipboard module) so it's reliable regardless of
  // the renderer's secure-context status.
  async function copyTrackLink(track: SearchResult): Promise<void> {
    const url = `https://music.youtube.com/watch?v=${track.id}`
    const ok = await window.api.app.copyText(url)
    showToast(ok ? t('ctx.linkCopied') : t('ctx.linkCopyFailed'))
  }

  // Builds the context menu items for a track. sourceList lets actions
  // like "play next" find their position; sourceContext carries the
  // playlist id / title for the player bar's source-list tracking.
  function buildTrackMenu(
    track: SearchResult,
    sourceList: SearchResult[],
    sourceContext: { id?: string; title?: string }
  ): CtxMenuItem[] {
    const items: CtxMenuItem[] = []
    items.push({
      label: t('ctx.playNext'),
      iconPath: CTX_ICONS.playNext,
      onSelect: () => queuePlayNext(track),
      disabled: track.unavailable
    })
    items.push({
      label: t('ctx.addToQueue'),
      iconPath: CTX_ICONS.addToQueue,
      onSelect: () => queueAppend(track),
      disabled: track.unavailable
    })
    items.push({
      label: t('ctx.startRadio'),
      iconPath: CTX_ICONS.radio,
      onSelect: () => void startRadioFromTrack(track),
      disabled: track.unavailable
    })
    items.push({
      label: t('ctx.addToPlaylist'),
      iconPath: CTX_ICONS.addToPlaylist,
      onSelect: () => void openAddToPlaylist(track),
      disabled: track.unavailable
    })
    // Copy a shareable YouTube link. Gated to rows with a real videoId —
    // unavailable rows carry a synthetic "__unavail__…" id (no real video),
    // so there's nothing to link to.
    if (!track.unavailable && !track.id.startsWith('__')) {
      items.push({
        label: t('ctx.copyLink'),
        iconPath: CTX_ICONS.copyLink,
        onSelect: () => void copyTrackLink(track)
      })
    }
    // Pin / unpin only makes sense in a playlist view (search results
    // aren't a list with persistent order). Detect by: openPlaylistId
    // is set AND this menu was opened on a row from the playlist view.
    // Pin is also meaningless on the radio view — radio is ephemeral.
    const isPlaylistRow =
      openPlaylistId != null &&
      !isRadioId(openPlaylistId) &&
      playlistView != null &&
      sourceList === playlistView.tracks &&
      sourceContext.id === openPlaylistId
    if (isPlaylistRow) {
      const pinned = isTrackPinned(track)
      items.push({
        label: pinned ? t('ctx.unpinPosition') : t('ctx.pinPosition'),
        iconPath: pinned ? CTX_ICONS.unpin : CTX_ICONS.pin,
        onSelect: () => void togglePinTrack(track)
      })
    }
    // Remove from playlist — only on rows from a real, user-editable playlist:
    // NOT Liked Music (that's the heart's job), NOT the Downloaded virtual
    // list (local files, no server playlist), NOT radio. Needs the row's
    // setVideoId — edit_playlist identifies the row to drop by it.
    const isRemovableRow =
      isPlaylistRow &&
      !isLikedMusicId(openPlaylistId) &&
      openPlaylistId !== DOWNLOADED_ID &&
      !!track.setVideoId
    if (isRemovableRow) {
      items.push({
        label: t('ctx.removeFromPlaylist'),
        iconPath: CTX_ICONS.removeFromPlaylist,
        danger: true,
        onSelect: () => void removeTrackFromOpenPlaylist(track)
      })
    }
    return items
  }

  // ---- Like + Radio actions ---------------------------------------------

  // Liked state shared by every view. A row only carries `liked` when YT
  // sent it (playlists, Liked Music); Downloaded rows are built from local
  // files and never have it, so their heart showed empty for liked tracks
  // and a click tried to like them again. We keep the Liked Music ids
  // (fetched in the background after connect, refreshed whenever that
  // playlist is opened) plus this session's own toggles, and every heart
  // reads through isLiked().
  let likedMusicIds = $state.raw<Set<string>>(new Set())
  let likeOverrides = $state.raw<Map<string, boolean>>(new Map())

  function isLiked(track: { id: string; liked?: boolean }): boolean {
    const override = likeOverrides.get(track.id)
    if (override !== undefined) return override
    return !!track.liked || likedMusicIds.has(track.id)
  }

  function setLikeOverride(videoId: string, liked: boolean): void {
    const next = new Map(likeOverrides)
    next.set(videoId, liked)
    likeOverrides = next
  }

  // A partial list (a continuation page failed) only adds ids: replacing
  // the set with it would empty the hearts of every liked track past the
  // failed page.
  function rememberLikedMusic(tracks: SearchResult[], partial = false): void {
    const ids = tracks.filter((t) => !t.unavailable).map((t) => t.id)
    likedMusicIds = partial ? new Set([...likedMusicIds, ...ids]) : new Set(ids)
  }
  // `partial` arrives from main as an optional field of the playlist result.
  function isPartial(data: unknown): boolean {
    return !!(data as { partial?: boolean } | null)?.partial
  }

  // Bumped whenever the account may have changed (connect, disconnect,
  // auth refresh): account-bound caches are dropped and a response that
  // started before the change is ignored.
  let accountGen = 0
  // Bumped with every account/channel switch. The playing track's list rows
  // carry liked flags from the account they were loaded under; after a
  // switch they're stale until the list is reloaded (playingListLikesGen).
  let likesGen = $state(0)
  let playingListLikesGen = $state(0)

  function resetAccountCaches(): void {
    accountGen++
    likesGen++
    likeOverrides = new Map()
    likedMusicIds = new Set()
    setAddablePlaylists(null)
  }

  async function loadLikedMusicIds(): Promise<void> {
    const gen = accountGen
    try {
      const data = await window.api.metadata.playlist('VLLM')
      if (gen !== accountGen) return
      rememberLikedMusic(data.tracks, isPartial(data))
    } catch (err) {
      console.warn('[likes] Liked Music prefetch failed:', err)
    }
  }

  // Mirror the new liked state across every place a copy of this track
  // lives — playlistView, searchResults, player's sourceList — so the
  // inline heart and any future row re-renders all agree without waiting
  // for a re-fetch. Called both optimistically (before the IPC returns)
  // and on revert if the API said no.
  function setTrackLikedEverywhere(videoId: string, liked: boolean): void {
    if (playlistView) {
      let changed = false
      const next = playlistView.tracks.map((t) => {
        if (t.id === videoId && t.liked !== liked) {
          changed = true
          return { ...t, liked }
        }
        return t
      })
      if (changed) playlistView = { ...playlistView, tracks: next }
    }
    if (searchResults.length > 0) {
      let changed = false
      const next = searchResults.map((t) => {
        if (t.id === videoId && t.liked !== liked) {
          changed = true
          return { ...t, liked }
        }
        return t
      })
      if (changed) searchResults = next
    }
    if (playing && playing.sourceList) {
      let changed = false
      const next = playing.sourceList.map((t) => {
        if (t.id === videoId && t.liked !== liked) {
          changed = true
          return { ...t, liked }
        }
        return t
      })
      if (changed) {
        const old = playing.sourceList
        playing = { ...playing, sourceList: next }
        // Read back: $state hands out its own proxy of the new array.
        if (latestList(playing.sourceList) !== old) listSuccessor.set(old, playing.sourceList)
      }
    }
  }

  async function toggleTrackLike(track: SearchResult): Promise<void> {
    if (!track.id || track.unavailable) return
    const newLiked = !isLiked(track)
    // Optimistic: heart fills/empties before the network round-trip lands.
    setLikeOverride(track.id, newLiked)
    setTrackLikedEverywhere(track.id, newLiked)
    const ok = await window.api.metadata.like(track.id, newLiked)
    if (!ok) {
      // Revert and tell the user; the heart visibly snaps back so they
      // know the action didn't take.
      setLikeOverride(track.id, !newLiked)
      setTrackLikedEverywhere(track.id, !newLiked)
      showToast(t('toast.likeFailed'))
      return
    }
    // Inside the Liked Music view, an unlike removes the row from the
    // visible list immediately — otherwise the user sees an empty heart
    // sitting in their Liked playlist, which is confusing.
    if (!newLiked && isLikedMusicId(openPlaylistId) && playlistView) {
      const next = playlistView.tracks.filter((t) => t.id !== track.id)
      playlistView = { ...playlistView, tracks: next }
      syncPlayingSourceList()
    }
  }

  // ---- add-to-playlist actions ------------------------------------------

  // Opens the add-to-playlist modal for a track. Renders immediately with
  // whatever's cached (or a loading state), then fills in the playlist list
  // + recents. Lazy: the editable-playlist list is only fetched the first
  // time the modal is opened in a session.
  async function openAddToPlaylist(track: SearchResult): Promise<void> {
    if (!track.id || track.unavailable) return
    addModal = {
      track,
      playlists: addablePlaylistsCache ?? [],
      recent: [],
      loading: addablePlaylistsCache == null,
      query: '',
      showAll: false,
      busyId: null
    }
    // Recents are cheap (a config read) — always refresh them.
    void window.api.playlist.recent().then((recent) => {
      if (addModal && addModal.track.id === track.id) addModal = { ...addModal, recent }
    })
    if (addablePlaylistsCache == null) {
      const gen = accountGen
      try {
        const playlists = await window.api.playlist.addable()
        if (gen === accountGen) setAddablePlaylists(playlists)
        // Guard against the user having closed/reopened the modal meanwhile.
        if (addModal && addModal.track.id === track.id) {
          addModal = { ...addModal, playlists, loading: false }
        }
      } catch (err) {
        console.warn('[add-to-playlist] failed to load playlists:', err)
        if (addModal && addModal.track.id === track.id) {
          addModal = { ...addModal, loading: false }
        }
        showToast(t('toast.addToPlaylistLoadFailed'))
      }
    }
  }

  function closeAddToPlaylist(): void {
    addModal = null
  }

  // Performs the add. Marks the tile busy during the IPC, then CLOSES the
  // modal on success (with a confirming toast) — the user picks one playlist
  // per open, matching what feels natural here. On failure the modal stays
  // open with a toast so the user can retry or pick another.
  async function addTrackToPlaylist(playlist: HomeItem | RecentPlaylist): Promise<void> {
    if (!addModal || addModal.busyId) return
    const track = addModal.track
    addModal = { ...addModal, busyId: playlist.id }
    const snapshot: RecentPlaylist = {
      id: playlist.id,
      title: playlist.title,
      thumbnail: playlist.thumbnail
    }
    let ok = false
    try {
      ok = await window.api.playlist.addTrack(snapshot, track.id)
    } catch (err) {
      console.warn('[add-to-playlist] add failed:', err)
    }
    // Bail if the user closed/reopened the modal for another track meanwhile.
    if (!addModal || addModal.track.id !== track.id) return
    if (ok) {
      showToast(t('toast.addedToPlaylist', { title: playlist.title }))
      closeAddToPlaylist()
    } else {
      addModal = { ...addModal, busyId: null }
      showToast(t('toast.addToPlaylistFailed'))
    }
  }

  // Playlists matching the current search box, with recents hoisted to the
  // front when no query is active. Drives the modal's tile grid.
  function filteredAddPlaylists(state: AddToPlaylistState): HomeItem[] {
    const q = state.query.trim().toLowerCase()
    if (q) {
      return uniqueBy(
        state.playlists.filter((p) => p.title.toLowerCase().includes(q)),
        (p) => p.id
      )
    }
    // No query: show recents first (in recent order), then the rest, deduped.
    const recentIds = new Set(state.recent.map((r) => r.id))
    const recentAsItems: HomeItem[] = state.recent
      .map((r) => state.playlists.find((p) => p.id === r.id))
      .filter((p): p is HomeItem => p != null)
    const rest = state.playlists.filter((p) => !recentIds.has(p.id))
    return uniqueBy([...recentAsItems, ...rest], (p) => p.id)
  }

  // Removes a track from the currently-open playlist (right-click → "Remove
  // from playlist"). Confirms first (destructive, mutates the real YT
  // playlist), then optimistically drops the row from the view and keeps the
  // player's sourceList in step so prev/next don't walk a stale list. Reverts
  // + toasts on failure. Guarded to the open editable playlist; setVideoId is
  // the row id edit_playlist needs.
  async function removeTrackFromOpenPlaylist(track: SearchResult): Promise<void> {
    // The playlist is captured BEFORE the confirm: whatever happens to the
    // view meanwhile, the edit goes to this playlist and nowhere else.
    const id = openPlaylistId
    const setVideoId = track.setVideoId
    if (!playlistView || !id || !setVideoId) return
    const ok = await askConfirm(t('confirm.removeFromPlaylist', { title: track.title }), {
      danger: true,
      confirmLabel: t('ctx.removeFromPlaylist')
    })
    if (!ok) return
    // Drop the row optimistically, only from the view of that playlist.
    let removedAt = -1
    if (playlistView && openPlaylistId === id) {
      removedAt = playlistView.tracks.findIndex((tk) => tk.setVideoId === setVideoId)
      if (removedAt >= 0) {
        playlistView = { ...playlistView, tracks: playlistView.tracks.filter((_, i) => i !== removedAt) }
        syncPlayingSourceList()
      }
    }
    // Unavailable rows carry a synthetic `__unavail__…` id; main removes
    // them by setVideoId alone.
    let done = false
    try {
      done = await window.api.playlist.removeTrack(id, track.id, setVideoId)
    } catch (err) {
      console.warn('[playlist] remove failed:', err)
    }
    if (!done) {
      // Put the row back where it was, but only into the same playlist and
      // only if it isn't there already (a reload meanwhile). Another
      // playlist opened meanwhile is left alone: just the toast.
      if (
        removedAt >= 0 &&
        playlistView &&
        openPlaylistId === id &&
        !playlistView.tracks.some((tk) => tk.setVideoId === setVideoId)
      ) {
        const tracks = playlistView.tracks.slice()
        tracks.splice(Math.min(removedAt, tracks.length), 0, track)
        playlistView = { ...playlistView, tracks }
        syncPlayingSourceList()
      }
      showToast(t('toast.removeFromPlaylistFailed'))
      return
    }
    showToast(t('toast.removedFromPlaylist', { title: track.title }))
  }

  // Radio as a fully-fledged playlist view. We synthesize a PlaylistView
  // with title "Радиостанция · {seed}" so the user can SEE what's queued
  // (matches YT Music's "Up next" panel) instead of the queue going dark
  // and prev/next pulling tracks out of nowhere.
  const RADIO_PREFIX = 'RADIO_'
  function isRadioId(id: string | null): boolean {
    return id != null && id.startsWith(RADIO_PREFIX)
  }
  // Cache the seed metadata so back/forward navigation to a RADIO_<id>
  // entry can rebuild the view without having to crawl the source list
  // again. Cleared on auth disconnect alongside the other view caches.
  let radioSeedCache = $state<Map<string, SearchResult>>(new Map())
  // Last loaded list per radio id: a Back/Forward revisit shows it again
  // instead of fetching a different mix. Plain map, cleared with the seeds.
  const radioListCache = new Map<string, SearchResult[]>()
  // The radio id whose load may autoplay its seed. Only an explicit user
  // action (Start radio, Retry) sets it; history navigation, a language
  // switch or an auth refresh never restart the seed over what is playing.
  let radioAutoplayId: string | null = null

  async function startRadioFromTrack(track: SearchResult): Promise<void> {
    if (!track.id || track.unavailable) return
    // Cache the seed BEFORE we navigate — loadPlaylistData(RADIO_…) will
    // look it up on history forward/back.
    radioSeedCache.set(track.id, track)
    radioSeedCache = new Map(radioSeedCache)
    // A fresh start fetches a fresh mix.
    radioListCache.delete(RADIO_PREFIX + track.id)
    // navigate → applyEntry → loadPlaylistData reads the flag
    // synchronously; it is cleared right after so a load that didn't
    // happen (the radio is already open) can't leave it armed.
    radioAutoplayId = RADIO_PREFIX + track.id
    navigate({ kind: 'playlist', id: RADIO_PREFIX + track.id })
    radioAutoplayId = null
  }

  function openCtxMenu(
    event: MouseEvent,
    track: SearchResult,
    sourceList: SearchResult[],
    sourceContext: { id?: string; title?: string } = {}
  ): void {
    event.preventDefault()
    event.stopPropagation()
    // Keep the original return target when the menu is reopened over itself.
    if (!ctxMenu) {
      ctxReturnFocus = rememberFocus(
        event.currentTarget instanceof HTMLElement
          ? event.currentTarget
          : document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null
      )
    }
    ctxKbd = false
    // A right click reports button 2; the keyboard's context-menu event
    // does not.
    ctxFromKeyboard = event.button !== 2
    ctxMenu = {
      x: event.clientX,
      y: event.clientY,
      items: buildTrackMenu(track, sourceList, sourceContext)
    }
  }

  // `restoreFocus`: closed from the keyboard or by picking an item, so focus
  // returns to the row. An outside click leaves focus where the click put it.
  function closeCtxMenu(restoreFocus = false): void {
    ctxMenu = null
    const back = ctxReturnFocus
    ctxReturnFocus = null
    if (!restoreFocus || !back) return
    back.restore()
    // A picked item may navigate away or remove the row on the next update:
    // focus then goes to the row in its place or to the view itself.
    requestAnimationFrame(() => {
      const now = document.activeElement
      if (!now || now === document.body) back.restore()
    })
  }

  // onMount stays synchronous so we can return a proper cleanup closure
  // (Svelte 5 typedef requires `() => () => void | Promise<never>` — an
  // async onMount that returns a teardown would violate the Promise<never>
  // branch). The asynchronous initial-load work runs in an IIFE; the IPC
  // subscribers and mouse listener are wired straight away so events that
  // arrive mid-init still land in the right handlers.
  onMount(() => {
    // Subscribe to per-track download progress; live updates for the bulk
    // progress UI + flipping each row's badge as it completes.
    const unsub = window.api.downloads.onProgress(handleDownloadProgress)
    // Live per-track percentage stream — drives the filling ring on each
    // download chip while bytes are being fetched.
    const unsubPct = window.api.downloads.onTrackProgress(handleTrackProgress)
    // App update snapshots from main. Subscribe first, then pull, so a
    // snapshot pushed before the subscription is not lost.
    // Block bodies, not `(s) => (x = s)`: the callback's return value crosses
    // contextBridge back to the preload, and a Svelte assignment returns the
    // $state proxy, which can't be cloned ("An object could not be cloned").
    const unsubUpd = window.api.updater.onState((s) => {
      updateState = s
      announceInstalled(s)
    })
    // Tray update item / update notification: open Settings on «О программе»,
    // where the update card lives. Normal Settings navigation keeps the last section.
    const unsubReveal = window.api.updater.onReveal(() => {
      if (miniMode) void window.api.window.exitMini()
      openSettings('about')
    })
    void window.api.updater.getState().then((s) => {
      updateState = s
      announceInstalled(s)
    })
    // Window maximize/restore state — seed for the initial paint, then
    // mirror OS-driven changes (Aero snap, double-click drag region,
    // system menu) so the custom titlebar's icon stays accurate.
    void window.api.window.isMaximized().then((m) => (windowMaximized = m))
    const unsubWin = window.api.window.onMaximizeChanged((m) => {
      windowMaximized = m
    })
    const unsubMini = window.api.window.onMiniChanged((state) => {
      miniMode = state.active
      miniLayout = state.layout
    })
    // Tray menu commands — main forwards "play-pause" / "next" / "prev"
    // from the right-click tray menu items here.
    const unsubTray = window.api.tray.onCommand((cmd) => {
      if (cmd === 'play-pause') togglePlay()
      else if (cmd === 'next') void playNext()
      else if (cmd === 'prev') void playPrev()
    })

    // MediaSession action handlers. Cross-platform path for OS-level
    // media-key support: Windows SMTC, macOS Now Playing, Linux MPRIS —
    // Chromium forwards them all from navigator.mediaSession. Set once
    // on mount; the metadata + playbackState are kept in sync by the
    // $effect block below.
    if ('mediaSession' in navigator) {
      // Explicit play / pause (not a toggle): the OS may send 'pause' twice,
      // and a second toggle would start playback again.
      navigator.mediaSession.setActionHandler('play', () => resumePlayback())
      navigator.mediaSession.setActionHandler('pause', () => pausePlayback())
      navigator.mediaSession.setActionHandler('nexttrack', () => void playNext())
      navigator.mediaSession.setActionHandler('previoustrack', () => void playPrev())
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (audioEl && typeof details.seekTime === 'number') {
          audioEl.currentTime = details.seekTime
          currentTime = details.seekTime
          syncMediaPositionState()
        }
      })
      // A more complete handler set reads as a "full" session to Windows SMTC,
      // which helps it stay the session media keys route to. Each is wrapped
      // because some platforms reject unknown actions.
      const safe = (action: MediaSessionAction, handler: MediaSessionActionHandler): void => {
        try {
          navigator.mediaSession.setActionHandler(action, handler)
        } catch {
          // action not supported on this platform — ignore
        }
      }
      safe('stop', () => pausePlayback())
      safe('seekbackward', (details) => {
        if (!audioEl) return
        const step = details.seekOffset ?? 10
        audioEl.currentTime = Math.max(0, audioEl.currentTime - step)
        currentTime = audioEl.currentTime
        syncMediaPositionState()
      })
      safe('seekforward', (details) => {
        if (!audioEl) return
        const step = details.seekOffset ?? 10
        audioEl.currentTime = Math.min(audioEl.duration || audioEl.currentTime, audioEl.currentTime + step)
        currentTime = audioEl.currentTime
        syncMediaPositionState()
      })
    }
    // Silent reconnect just refreshed cookies in main — drop the
    // logged-in-required caches and re-fetch whatever the user is
    // currently looking at. Stops the "empty Library on first launch
    // after upgrade until you Disconnect+Connect" bug.
    const unsubAccess = window.api.auth.onNeedsAccess((id) => {
      accessDialog = { browser: browserName(id) }
    })
    const unsubAuth = window.api.auth.onRefreshed((info) => {
      authExpired = null
      // Main re-read cookies after a rejected request: the views are fine,
      // only the auth-bound caches go.
      if (info.reason === 'auth-error') {
        console.log('[renderer] auth refreshed after an auth error')
        // The refreshed cookies may belong to another account.
        resetAccountCaches()
        void loadLikedMusicIds()
        return
      }
      console.log('[renderer] auth refreshed — re-fetching current view')
      // A load still in flight carries pre-refresh (often empty) data, but
      // only the loaders re-run below are invalidated: search is public
      // data, and an in-flight radio, Downloaded or pinned hover-play load
      // would otherwise be dropped and never re-run.
      homeLoad.invalidate()
      libraryLoad.invalidate()
      artistLoad.invalidate()
      homeLoading = false
      libraryLoading = false
      artistLoading = false
      homeSections = null
      libraryPlaylists = null
      pinnedPlaylists = []
      // Drop the like state and the editable-playlist cache: the refreshed
      // session may be another account.
      resetAccountCaches()
      void loadPinned()
      void loadLikedMusicIds()
      if (view === 'home') void loadHome({ force: true })
      else if (view === 'library') void loadLibraryData({ force: true })
      else if (view === 'artist' && openArtistId) void loadArtistData(openArtistId)
      // Radio is skipped (a reload would re-run the seed autoplay), and
      // Downloaded is local data. After a same-account refresh a playlist
      // load still in flight is left to finish (main holds InnerTube calls
      // until the startup reconnect is done), so a pinned hover-play
      // started meanwhile still plays. After an account or profile switch
      // that load ran on the old account's page: it is dropped and redone.
      if (
        openPlaylistId &&
        (!playlistLoading || info.reason === 'account') &&
        !isRadioId(openPlaylistId) &&
        !isDownloadedId(openPlaylistId)
      ) {
        const id = openPlaylistId
        playlistLoad.invalidate()
        playlistLoading = false
        playlistView = null
        openPlaylistId = null
        // Elsewhere it reloads on the next visit.
        if (view === 'playlist') void loadPlaylistData(id)
      } else if (
        openPlaylistId &&
        playlistLoading &&
        !isRadioId(openPlaylistId) &&
        !isDownloadedId(openPlaylistId)
      ) {
        // Same account, load in flight: it may have gone out before the
        // refreshed cookies were in. Redo it once it finishes (see
        // loadPlaylistData), so a hover-play waiting on it still plays.
        reloadAfterAuth = { id: openPlaylistId, ticket: playlistLoad.current }
      }
      if (view !== 'artist') {
        artistView = null
        openArtistId = null
      }
    })
    // Account state: pushes from main, plus one initial read. A push that
    // lands before the read resolves is newer, so the read is dropped then.
    let accountPushed = false
    const unsubAccount = window.api.account.onState((s) => {
      accountPushed = true
      applyAccountState(s)
    })
    void window.api.account
      .getState()
      .then((s) => {
        if (!accountPushed) applyAccountState(s)
      })
      .catch((err) => console.warn('[account] getState failed:', err))
    // Browser profile state: same push + initial read pattern.
    let profilePushed = false
    const unsubProfile = window.api.profile.onState((s) => {
      profilePushed = true
      applyProfileState(s)
    })
    void window.api.profile
      .getState()
      .then((s) => {
        if (!profilePushed) applyProfileState(s)
      })
      .catch((err) => console.warn('[profile] getState failed:', err))
    const unsubExpired = window.api.auth.onExpired((info) => {
      console.warn('[renderer] auth expired:', info.reason)
      authExpired = info.reason
    })
    // Back online after a stall that happened offline: resume where it was.
    const onOnline = (): void => {
      // Plays counted while offline wait in main's queue.
      window.api.history.flush().catch(() => {
        // Main logs failures; the 10-minute timer tries again.
      })
      // With a request in flight the flag stays set; endRequest retries.
      recoverAfterOnline()
    }
    window.addEventListener('online', onOnline)
    // Focus that came from a press (not Tab) lets Space/arrows act as
    // playback hotkeys on the focused control; see lib/hotkeys.
    const onPointerDownCapture = (): void => {
      focusFromPointer = true
    }
    window.addEventListener('pointerdown', onPointerDownCapture, true)
    // Mouse side-buttons: XButton1 (back) = event.button 3, XButton2
    // (forward) = event.button 4. Matches browsers and File Explorer on
    // Windows. preventDefault stops the default "navigate back" behaviour
    // that would otherwise leave dev-tools or Electron itself trying to
    // do something with the click.
    const onMouse = (e: MouseEvent): void => {
      if ((e.button === 3 || e.button === 4) && modalOpen()) {
        e.preventDefault()
        return
      }
      if (e.button === 3) {
        e.preventDefault()
        goBack()
      } else if (e.button === 4) {
        e.preventDefault()
        goForward()
      }
    }
    window.addEventListener('mouseup', onMouse)

    // Follow-scroll guard: a wheel anywhere means the user is driving the
    // list — pause the playing-track auto-scroll for a few seconds so it
    // never yanks the list out from under them. (scroll events are NOT used
    // here: our own smooth scrollIntoView fires those too.)
    const onWheelManual = (): void => {
      lastManualScrollAt = Date.now()
    }
    window.addEventListener('wheel', onWheelManual, { passive: true })

    // Context-menu dismissal: any click outside the menu OR an ESC press
    // closes it. The menu itself stops propagation on its own clicks so
    // picking an item doesn't immediately re-close before the action
    // fires (handler order: item onSelect → closeCtxMenu inside the
    // item-click handler in the menu DOM).
    const onWindowMouseDown = (e: MouseEvent): void => {
      const el = e.target as HTMLElement | null
      if (queueOpen && !(el && el.closest('.queue-pop, .queue-btn'))) queueOpen = false
      if (!ctxMenu) return
      if (el && el.closest('.ctx-menu')) return
      closeCtxMenu()
    }
    const onWindowKeyDown = (e: KeyboardEvent): void => {
      // Keyboard navigation: whatever gets focus next was not clicked.
      if (e.key === 'Tab') focusFromPointer = false
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        e.code === 'KeyF' &&
        topSearchEl &&
        !confirmDialog &&
        !addModal &&
        !accessDialog &&
        !accountChooser &&
        !profileChooser
      ) {
        e.preventDefault()
        topSearchEl.focus()
        topSearchEl.select()
        return
      }
      // Playback hotkeys. Not while typing, not while a dialog is open. On a
      // control focused by a click, Space/arrows drive playback; reached with
      // Tab, the control keeps its own keys (see lib/hotkeys).
      const info = describeKeyTarget(e.target)
      const kind = targetKind(info)
      if (
        kind !== 'text' &&
        !confirmDialog &&
        !addModal &&
        !accessDialog &&
        !accountChooser &&
        !profileChooser &&
        !ctxMenu &&
        playing &&
        !e.altKey &&
        !miniMode
      ) {
        const mod = e.ctrlKey || e.metaKey
        // preventDefault on keydown also stops the keyup "click" on a
        // pointer-focused button or row, so the row doesn't restart.
        if (e.code === 'Space' && !mod && spaceTogglesPlay(info)) {
          e.preventDefault()
          togglePlay()
          return
        }
        if (mod && e.code === 'ArrowRight' && modHotkeysAllowed(info)) {
          e.preventDefault()
          void playNext()
          return
        }
        if (mod && e.code === 'ArrowLeft' && modHotkeysAllowed(info)) {
          e.preventDefault()
          void playPrev()
          return
        }
        if (
          !mod &&
          (e.code === 'ArrowRight' || e.code === 'ArrowLeft') &&
          audioEl &&
          duration &&
          plainArrowsSeek(info)
        ) {
          e.preventDefault()
          const next = Math.min(duration, Math.max(0, audioEl.currentTime + (e.code === 'ArrowRight' ? 5 : -5)))
          audioEl.currentTime = next
          currentTime = next
          return
        }
        if (mod && (e.code === 'ArrowUp' || e.code === 'ArrowDown') && modHotkeysAllowed(info)) {
          e.preventDefault()
          setVolumeLevel((muted ? 0 : volume) + (e.code === 'ArrowUp' ? 0.05 : -0.05))
          return
        }
      }
      if (e.key === 'Escape') {
        // The dialog painted on top closes first: the same one that holds
        // focus and traps Tab (see topDialog). Dialogs come before the
        // queue popover and the context menu.
        const top = topDialog()?.dataset.dialog
        if (top === 'access' && accessDialog) {
          accessDialog = null
          return
        }
        if (top === 'confirm' && confirmDialog) {
          closeConfirm(false)
          return
        }
        if (top === 'profile' && profileChooser) {
          closeProfileChooser()
          return
        }
        if (top === 'account' && accountChooser) {
          closeAccountChooser()
          return
        }
        if (top === 'add' && addModal) {
          closeAddToPlaylist()
          return
        }
        if (queueOpen) {
          // Focus inside the popover would drop to <body> when it closes:
          // back to the button that opened it.
          const inside = document.activeElement?.closest('.queue-pop')
          queueOpen = false
          if (inside) document.querySelector<HTMLElement>('.queue-btn')?.focus({ preventScroll: true })
          return
        }
        if (ctxMenu) closeCtxMenu(true)
      } else if (
        e.key === 'Enter' &&
        confirmDialog &&
        topDialog()?.dataset.dialog === 'confirm' &&
        !(e.target instanceof Element && e.target.closest('button, a, input, select, textarea'))
      ) {
        // Enter on the card itself confirms. On a focused button (the dialog
        // opens with focus on Cancel) the button's own activation runs, so
        // Enter never confirms from Cancel.
        e.preventDefault()
        closeConfirm(true)
      }
    }
    window.addEventListener('mousedown', onWindowMouseDown)
    refreshWheelInverted()
    window.addEventListener('focus', refreshWheelInverted)
    window.addEventListener('keydown', onWindowKeyDown)

    void (async () => {
      // Load saved language so labels render in the right locale on first
      // paint. Fallback is 'ru' (handled by the IPC default).
      lang = await window.api.settings.getLang()
      // Restore the player's mode toggles so the user doesn't have to
      // flip shuffle / repeat every launch. Loaded before any track
      // could conceivably play so the first onAudioEnded uses the
      // correct mode.
      shuffleMode = await window.api.settings.getShuffleMode()
      repeatMode = await window.api.settings.getRepeatMode()
      autoContinue = await window.api.settings.getAutoContinue()
      reportHistory = await window.api.settings.getReportHistory()
      crossfadeDuration = await window.api.settings.getCrossfadeDuration()
      volume = await window.api.settings.getVolume()
      if (volume >= MIN_RESTORE_VOLUME) lastAudibleVolume = volume
      // Media-key health check: warn if 'global' mode is configured but
      // didn't take effect this launch (macOS Accessibility fallback, or the
      // shortcuts were grabbed by another app) — otherwise the user's keys
      // would just be silently dead with no clue why.
      void (async () => {
        const mode = await window.api.settings.getMediaKeyMode()
        if (mode !== 'global') return
        const st = await window.api.settings.getMediaKeyStatus()
        if (st.fellBack || (st.bootMode === 'global' && !st.active)) {
          showToast(t('settings.mediaKeys.globalFailed'))
        }
      })()
      // Audio output device: apply the saved sink, or — the streamer's
      // "emergency case" — warn when the saved device is gone (virtual mixer
      // not running, USB DAC unplugged). The saved value is deliberately NOT
      // cleared: if the mixer comes back, the next launch picks it up again.
      // Until then playback falls back to the system default automatically.
      void (async () => {
        const dev = await window.api.settings.getAudioOutputDevice()
        if (!dev) return
        savedOutputDevice = dev
        await refreshOutputDevices()
        const present = outputDevices.some((d) => d.id === dev.id)
        // 'noop' is fine here: with nothing playing there are no sinks yet —
        // the mount $effect routes the elements when they appear. Only an
        // actual rejection (or the device being absent) warrants the warning.
        if (present && (await applyAudioSink(dev.id)) !== 'failed') return
        const go = await askConfirm(t('audio.deviceMissing', { label: dev.label || dev.id }), {
          confirmLabel: t('audio.goToSettings'),
          cancelLabel: t('audio.later')
        })
        if (go) openSettings('sound')
      })()
      // Equalizer — load saved state. If it was left on, the graph
      // builds lazily on the first playTrack (audio elements only
      // exist once something is playing).
      const eq = await window.api.settings.getEqualizer()
      eqEnabled = eq.enabled
      eqPreset = eq.preset
      eqGains = eq.gains
      browsers = await window.api.auth.browsers()
      connectedBrowser = await window.api.auth.status()
      if (connectedBrowser) {
        // The startup reconnect may already have found the browser's data
        // unreadable (macOS, no Full Disk Access) before we subscribed.
        void window.api.auth.needsAccessStatus().then((id) => {
          if (id) accessDialog = { browser: browserName(id) }
        })
        void loadPinned()
        void loadLikedMusicIds()
        // Honour the user's preferred startup tab.
        const initial = normalizeStartTab(await window.api.settings.getDefaultTab())
        defaultTab = initial
        // Reset history to start from the chosen view so back-button
        // doesn't reveal a stale 'home' entry the user never visited.
        // applyEntry sets `view`; the Downloaded tab opens as a playlist.
        const entry: HistoryEntry = startEntry(initial, DOWNLOADED_ID)
        historyStack = [entry]
        historyIndex = 0
        applyEntry(entry)
        // Look for a saved playback session — if there is one we restore
        // the player bar straight away: same track, same queue, seeked
        // to where the user left off, PAUSED. Clicking Play resolves the
        // stream and continues. No banner, no auto-play (audio blasting
        // on Windows boot would be surprising).
        try {
          const saved = await window.api.session.get()
          if (saved && saved.track && saved.track.id) hydrateDeferredSession(saved)
        } catch (err) {
          console.warn('session restore failed', err)
        }
      }
    })()

    return () => {
      unsub()
      unsubPct()
      unsubUpd()
      unsubReveal()
      unsubAuth()
      unsubExpired()
      unsubAccount()
      unsubProfile()
      unsubAccess()
      unsubWin()
      unsubMini()
      unsubTray()
      window.removeEventListener('mouseup', onMouse)
      window.removeEventListener('wheel', onWheelManual)
      window.removeEventListener('mousedown', onWindowMouseDown)
      window.removeEventListener('focus', refreshWheelInverted)
      window.removeEventListener('keydown', onWindowKeyDown)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('pointerdown', onPointerDownCapture, true)
      disarmStall()
    }
  })

  // ---- hotkey target ----------------------------------------------------
  let focusFromPointer = false
  function describeKeyTarget(target: EventTarget | null): KeyTargetInfo {
    const raw = target instanceof Element ? target : null
    const el =
      raw?.closest('input, textarea, select, [contenteditable="true"], button, a, summary, [role]') ??
      raw
    return {
      tag: el?.tagName ?? '',
      type: el instanceof HTMLInputElement ? el.type : '',
      editable: el instanceof HTMLElement ? el.isContentEditable : false,
      role: el?.getAttribute('role') ?? '',
      focusFromPointer
    }
  }

  // ---- auth expiry notice ------------------------------------------------
  // Main reports that YouTube stopped accepting the session. Cleared by a
  // refresh, a reconnect or a disconnect.
  let authExpired = $state<'logged-out' | 'rejected' | null>(null)

  // ---- human-readable errors ---------------------------------------------
  // State keeps the classified error; the text is built at render time so a
  // language switch re-translates whatever is on screen. Raw text goes to
  // the log only.
  function presentError(e: unknown, ctx: ErrorContext): HumanError {
    const h = humanizeError(e, ctx, {
      online: navigator.onLine,
      premium: acctView.current?.premium ?? null
    })
    console.warn(`[error:${ctx}:${h.kind}]`, h.raw)
    return h
  }
  function errText(h: HumanError, leadKey?: string): string {
    const k = errorKeys(h)
    return t('err.compose', { lead: t(leadKey ?? k.lead), reason: t(k.reason, { detail: h.detail }) })
  }
  function failureText(f: PlayFailure): string {
    return errText(f.error, f.kind === 'skipLimit' ? 'err.lead.skipLimit' : undefined)
  }

  // ---- YouTube account (browser may hold several) -------------------------
  // Main discovers the accounts signed in to the connected browser and keeps
  // the choice by channel id; the renderer shows it and asks when there's
  // a choice to make. A switch that changes the active account also fires
  // auth:refreshed, whose handler reloads the views and drops caches.
  let accountState = $state<AccountState | null>(null)
  // Humanized once per state (presentError logs), translated at render time.
  let accountError = $state<HumanError | null>(null)
  let accountBusyId = $state<string | null>(null)
  let accountRefreshing = $state(false)
  // Avatar URLs that failed to load: the letter fallback shows instead.
  let failedPhotos = $state<Set<string>>(new Set())
  // Chooser dialog: `chooserPending` is requested by a state change and
  // waits out mini mode and other dialogs; `accountChooser` is on screen.
  let chooserPending = $state<'needs-choice' | 'missing' | null>(null)
  let accountChooser = $state<'needs-choice' | 'missing' | null>(null)
  let accountSettled: AccountStatus | null = null
  let missingChooserShown = false
  const acctView = $derived(accountView(accountState, browserName(connectedBrowser)))

  // Bumped on every account:state push; selectProfile uses it to tell
  // whether main reported anything while its call was running.
  let accountStatePushes = 0

  function applyAccountState(s: AccountState): void {
    accountStatePushes++
    const trigger = chooserTrigger(accountSettled, s, missingChooserShown)
    accountSettled = settledStatus(accountSettled, s)
    accountState = s
    accountError = s.status === 'error' ? presentError(s.error ?? '', 'account') : null
    if (trigger) chooserPending = trigger
    // Nothing left to choose: the open prompt is moot.
    if (s.status === 'ok' || s.status === 'not-connected' || s.accounts.length === 0) {
      chooserPending = null
      accountChooser = null
    }
    if (s.status === 'not-connected') {
      accountSettled = null
      missingChooserShown = false
    }
  }

  $effect(() => {
    if (
      chooserPending &&
      !accountChooser &&
      !profileBusyId &&
      !miniMode &&
      connectedBrowser &&
      !confirmDialog &&
      !addModal &&
      !accessDialog
    ) {
      if (chooserPending === 'missing') missingChooserShown = true
      accountChooser = chooserPending
      chooserPending = null
    }
  })

  // The chooser card. dialogFocus moves focus into it when it opens (the
  // selected, else the first account row), unless a dialog painted on top
  // of it holds focus; then it gets focus once that one closes.
  let acctChooserEl = $state<HTMLElement | null>(null)

  function closeAccountChooser(): void {
    accountChooser = null
  }

  // Toast for a failed switch. An unclassified failure carries English
  // internals in its detail, so it gets a plain retry hint instead.
  function accountSwitchFailText(e: unknown): string {
    const h = presentError(e, 'account')
    if (h.kind === 'unknown') {
      return t('err.compose', { lead: t('account.selectFailed'), reason: t('account.selectRetry') })
    }
    return errText(h, 'account.selectFailed')
  }

  async function selectAccount(a: AccountInfo): Promise<void> {
    if (accountBusyId || profileBusyId || accountRefreshing || acctView.busy || !isSelectable(a)) return
    if (accountState?.status === 'ok' && accountState.selectedChannelId === a.channelId) {
      closeAccountChooser()
      return
    }
    accountBusyId = a.channelId
    try {
      const res = await window.api.account.select(a.channelId)
      if (res.ok) {
        closeAccountChooser()
      } else {
        showToast(accountSwitchFailText(res.error ?? ''))
      }
    } catch (err) {
      showToast(accountSwitchFailText(err))
    } finally {
      accountBusyId = null
    }
  }

  async function refreshAccounts(): Promise<void> {
    if (accountRefreshing || accountBusyId || profileBusyId) return
    accountRefreshing = true
    // The profile list is re-read by the same button (a profile created or
    // removed in the browser since launch). Its failure is not worth a
    // toast: the account refresh below reports the real problem, if any.
    try {
      // Profiles first: a refresh that moves the session to another profile
      // re-reads the cookies and re-discovers the accounts itself, and an
      // account discovery running alongside would work on the cookies being
      // replaced. (main also queues account:refresh behind a profile switch.)
      if (profileState && profileState.status !== 'unsupported' && profileState.status !== 'not-connected') {
        await window.api.profile.refresh().catch((err) => console.warn('[profile] refresh failed:', err))
      }
      // The result is not applied here: main pushes every state change on
      // account:state, in order, and a returned snapshot could be older than
      // a push from a select that finished meanwhile.
      await window.api.account.refresh()
    } catch (err) {
      showToast(errText(presentError(err, 'account')))
    } finally {
      accountRefreshing = false
    }
  }

  // ---- Browser profile (one browser may hold several) ---------------------
  // Main enumerates the connected browser's profiles and keeps the choice
  // per browser. The chain is browser -> profile -> account: switching the
  // profile re-imports cookies and re-runs account discovery, whose state
  // arrives on account:state as usual.
  let profileState = $state<ProfileState | null>(null)
  let profileBusyId = $state<string | null>(null)
  // Profile step of the chooser; it goes before the account step.
  let profilePending = $state<'needs-choice' | 'missing' | null>(null)
  let profileChooser = $state<'needs-choice' | 'missing' | null>(null)
  let profileSettled: ProfileStatus | null = null
  let missingProfileShown = false
  const profBrowser = $derived(browserName(profileState?.browser ?? connectedBrowser))
  const profView = $derived(profileView(profileState, profBrowser))

  function applyProfileState(s: ProfileState): void {
    const trigger = profileChooserTrigger(profileSettled, s, missingProfileShown)
    profileSettled = settledProfileStatus(profileSettled, s)
    profileState = s
    if (trigger) profilePending = trigger
    if (profileChoiceSettled(s)) {
      profilePending = null
      profileChooser = null
    }
    if (s.status === 'not-connected') {
      profileSettled = null
      missingProfileShown = false
    }
  }

  $effect(() => {
    if (
      profilePending &&
      !profileChooser &&
      !miniMode &&
      connectedBrowser &&
      !confirmDialog &&
      !addModal &&
      !accessDialog
    ) {
      if (profilePending === 'missing') missingProfileShown = true
      profileChooser = profilePending
      profilePending = null
    }
  })

  // The profile step card (focus handled by dialogFocus, as the account step).
  let profChooserEl = $state<HTMLElement | null>(null)

  function closeProfileChooser(): void {
    profileChooser = null
  }

  function profileSwitchFailText(e: unknown): string {
    const h = presentError(e, 'account')
    if (h.kind === 'unknown') {
      return t('err.compose', { lead: t('profile.selectFailed'), reason: t('profile.selectRetry') })
    }
    return errText(h, 'profile.selectFailed')
  }

  async function selectProfile(p: BrowserProfile): Promise<void> {
    if (profileBusyId || accountBusyId || accountRefreshing || profView.busy) return
    const s = profileState
    if (s && (s.status === 'chosen' || s.status === 'single') && s.activeId === p.id) {
      closeProfileChooser()
      return
    }
    profileBusyId = p.id
    // The new profile gets its own account discovery. Forget the settled
    // account status, so a needs-choice there opens the account step even
    // when the old profile was already waiting for a choice.
    const prevSettled = accountSettled
    const pushesBefore = accountStatePushes
    accountSettled = null
    let ok = false
    try {
      const res = await window.api.profile.select(p.id)
      ok = res.ok
      if (res.ok) {
        closeProfileChooser()
      } else {
        showToast(profileSwitchFailText(res.error ?? ''))
      }
    } catch (err) {
      showToast(profileSwitchFailText(err))
    } finally {
      profileBusyId = null
      // Nothing switched: the old profile's account status still holds, so
      // a routine push later (loading -> needs-choice) is not a new entry
      // and does not reopen a chooser the user already dismissed. Unless
      // main reported account state meanwhile: that one is the truth now.
      if (!ok && accountStatePushes === pushesBefore) accountSettled = prevSettled
    }
  }

  // Display label: name, Google email (Chromium), "default" mark.
  function profileLabel(p: BrowserProfile): string {
    const base = [p.name, p.email].filter(Boolean).join(' · ')
    return p.isDefault ? `${base} (${t('profile.default')})` : base
  }

  // Second line of a profile row: email and when it was last used.
  function profileSub(p: BrowserProfile): string {
    const used = lastUsedNote(p.lastUsed, Date.now(), lang)
    return [p.email, used ? t(used.key, used.vars) : null].filter(Boolean).join(' · ')
  }

  function markPhotoFailed(url: string): void {
    if (failedPhotos.has(url)) return
    const next = new Set(failedPhotos)
    next.add(url)
    failedPhotos = next
  }

  async function connect(browser: { id: string; name: string }): Promise<void> {
    connecting = browser.id
    connectError = ''
    try {
      const ok = await window.api.auth.connect(browser.id)
      if (ok === 'needs-access') {
        accessDialog = { browser: browser.name }
      } else if (ok) {
        connectedBrowser = browser.id
        authExpired = null
        resetAccountCaches()
        void loadPinned()
        void loadLikedMusicIds()
        void loadHome()
      } else {
        connectError = t('connect.error', { browser: browser.name })
      }
    } finally {
      connecting = null
    }
  }

  async function disconnect(): Promise<void> {
    await window.api.auth.disconnect()
    // A response landing after this must not repopulate the views.
    resetLoaders()
    resetAccountCaches()
    connectedBrowser = null
    authExpired = null
    chooserPending = null
    accountChooser = null
    profilePending = null
    profileChooser = null
    // Reset here as well, not only on main's 'not-connected' push: the next
    // Connect must prompt again for needs-choice / missing.
    profileState = null
    profileSettled = null
    missingProfileShown = false
    homeSections = null
    searchResults = []
    searched = false
    playlistView = null
    openPlaylistId = null
    artistView = null
    openArtistId = null
    artistError = null
    // Any request still in flight is stale from here on.
    playGen++
    userPlayGen++
    pending = null
    resolvingId = null
    bulkGen++
    bulkResult = null
    failedKeys.clear()
    failStreak = 0
    recovery = null
    shufflePlan = null
    disarmStall()
    recoverWhenOnline = false
    playIntent = false
    playFailure = null
    playing = null
    playStatus = 'idle'
    libraryPlaylists = null
    libraryError = null
    pinnedPlaylists = []
    // The deferred-resume track points at something the now-anonymous
    // user can no longer resolve. Drop the pending seek so the next
    // resolved track plays from 0:00.
    pendingResumeTime = null
    pendingResumeId = null
    // Player ephemeral state — queue, history, transient UI bits.
    userQueue = []
    playHistory = []
    ctxMenu = null
    toast = null
    radioSeedCache = new Map()
    radioListCache.clear()
    // Tear down any in-flight crossfade + clear both audio srcs so the
    // disconnected user doesn't hear leftover playback on next login.
    cancelCrossfade()
    crossfadeTriggered = false
    setSrc('a', '')
    setSrc('b', '')
    historyStack = [{ kind: 'home' }]
    historyIndex = 0
    view = 'home'
  }

  // Library: data load is separate from view switching so history nav can
  // call it without re-pushing the entry.
  async function loadLibraryData(opts?: { force?: boolean }): Promise<void> {
    if (!opts?.force && (libraryPlaylists || libraryLoading)) return
    const tk = libraryLoad.begin()
    libraryError = null
    libraryLoading = true
    try {
      const res = await window.api.metadata.libraryPlaylists()
      if (!tk.isCurrent()) return
      libraryPlaylists = { ...res, items: uniqueBy(res.items, (i) => i.id) }
      // Library landing returns Liked Music as a tile. If we found it,
      // refresh the pinned snapshot so the sidebar shortcut has a real
      // cover even before the user opens the playlist.
      const lm = res.items.find(
        (it) => it.id === 'LM' || it.id === 'VLLM' || it.title === 'Liked Music'
      )
      if (lm && lm.thumbnail) {
        await window.api.settings.updatePinSnapshot({
          id: lm.id,
          title: lm.title,
          thumbnail: lm.thumbnail
        })
        await loadPinned()
      }
    } catch (e) {
      if (!tk.isCurrent()) return
      libraryError = presentError(e, 'library')
    } finally {
      if (tk.isCurrent()) libraryLoading = false
    }
  }

  function openLibrary(): void {
    navigate({ kind: 'library' })
  }

  function browserName(id: string | null): string {
    return browsers.find((b) => b.id === id)?.name ?? id ?? ''
  }

  // ---- home -----------------------------------------------------------------

  async function loadHome(opts?: { force?: boolean }): Promise<void> {
    if (homeLoading && !opts?.force) return
    const tk = homeLoad.begin()
    homeLoading = true
    homeError = null
    try {
      const res = await window.api.metadata.home()
      if (!tk.isCurrent()) return
      homeSections = uniqueSectionItems(res)
    } catch (e) {
      if (!tk.isCurrent()) return
      homeError = presentError(e, 'home')
      homeSections = null
    } finally {
      if (tk.isCurrent()) homeLoading = false
    }
  }

  async function openCard(item: HomeItem): Promise<void> {
    if (item.type === 'playlist' || item.type === 'album') {
      await openPlaylist(item.id, { fallbackTitle: item.title, fallbackThumbnail: item.thumbnail })
      return
    }
    if (item.type === 'artist') {
      openArtist(item.id)
      return
    }
    if (item.type === 'song' || item.type === 'video') {
      // No queue context — make a single-item list so the player still works.
      const synthetic: SearchResult = {
        id: item.id,
        title: item.title,
        artist: item.subtitle,
        duration: '',
        thumbnail: item.thumbnail
      }
      await playTrack(synthetic, [synthetic])
      return
    }
  }

  // ---- artist view ----------------------------------------------------------

  // Push a 'artist' history entry. Reused from card clicks AND from
  // clicks on artist names in track rows (when the row carries an
  // artistId from the page-proxy response).
  function openArtist(channelId: string): void {
    if (!channelId) return
    navigate({ kind: 'artist', id: channelId })
  }

  async function loadArtistData(id: string): Promise<void> {
    const tk = artistLoad.begin()
    openArtistId = id
    artistLoading = true
    artistError = null
    artistView = null
    try {
      const res = await window.api.metadata.artist(id)
      if (!tk.isCurrent()) return
      artistView = { ...res, sections: uniqueSectionItems(res.sections) }
      // Once songs land, refresh download status so the per-row chips
      // render correctly on the artist's top-songs list.
      void refreshDownloadStatus(res.songs)
    } catch (e) {
      if (!tk.isCurrent()) return
      artistError = presentError(e, 'artist')
    } finally {
      if (tk.isCurrent()) artistLoading = false
    }
  }

  // Big Play + Shuffle on the artist header — both target the top-songs
  // shelf since that's what's actually visible on the page. Play =
  // start at song 0; Shuffle = enable shuffleMode (if off) + start at
  // a random song. Matches Spotify's artist-page convention.
  async function playArtistFromStart(): Promise<void> {
    if (!artistView || artistView.songs.length === 0) return
    const first = firstPlayable(artistView.songs)
    if (!first) return
    await playTrack(first, artistView.songs, {
      id: undefined,
      title: artistView.title
    })
  }
  async function shufflePlayArtist(): Promise<void> {
    if (!artistView || artistView.songs.length === 0) return
    if (!shuffleMode) {
      shuffleMode = true
      shufflePlan = null
      await window.api.settings.setShuffleMode(true)
    }
    const songs = artistView.songs
    const idx = pickShuffleIndex(songs, '', undefined, Math.random)
    const track = idx >= 0 ? songs[idx] : firstPlayable(songs)
    if (!track) return
    await playTrack(track, songs, {
      id: undefined,
      title: artistView.title
    })
  }

  // ---- search ---------------------------------------------------------------

  async function doSearch(): Promise<void> {
    const q = query.trim()
    if (!q) return
    navigate({ kind: 'search' })
    // A new query while the previous one is in flight wins.
    const tk = searchLoad.begin()
    searching = true
    searchError = null
    try {
      const res = await window.api.metadata.search(q)
      if (!tk.isCurrent()) return
      searchResults = uniqueBy(res, (r) => r.id)
      searchedQuery = q
      searched = true
    } catch (e) {
      if (!tk.isCurrent()) return
      searchError = presentError(e, 'search')
      searchResults = []
    } finally {
      if (tk.isCurrent()) searching = false
    }
  }

  // ---- playlist -------------------------------------------------------------

  // Playlist data load (separated from view switching for history nav).
  // The fallback is only used on the cold path — back/forward find the
  // already-loaded playlistView in state if id matches.
  let playlistFallback: { title?: string; thumbnail?: string } | null = null

  // Resolves true when this load is still the current one and succeeded.
  // A same-account auth refresh landed while a playlist load was in flight
  // (a startup reconnect slower than main's gate): that load may have run
  // on the not-yet-refreshed session. It is redone once when it finishes.
  let reloadAfterAuth: { id: string; ticket: number } | null = null
  // The last radio load: its Retry repeats that load's autoplay choice.
  let lastRadioLoad: RadioLoadRecord | null = null

  type PlaylistLoadOpts = {
    autoplay?: boolean
    // Reload of the list on screen: keep its rows, title and cover while
    // fetching, and keep them (with a toast) if the reload fails.
    keepView?: boolean
  }

  async function loadPlaylistData(id: string, opts: PlaylistLoadOpts = {}): Promise<boolean> {
    const run = loadPlaylistDataOnce(id, opts)
    // loadPlaylistDataOnce takes its ticket synchronously.
    const ticket = playlistLoad.current
    const ok = await run
    const again = reloadAfterAuth
    if (again && again.ticket === ticket) {
      reloadAfterAuth = null
      if (again.id === id && openPlaylistId === id && playlistLoad.current === ticket) {
        const run2 = loadPlaylistDataOnce(id, { keepView: true })
        const ticket2 = playlistLoad.current
        const ok2 = await run2
        if (ok2) syncPlayingSourceList()
        // A failed second pass keeps the first pass's rows on screen, so
        // a play waiting on this load still has its list.
        return ok2 || (ok && playlistLoad.current === ticket2 && !playlistError)
      }
    }
    return ok
  }

  async function loadPlaylistDataOnce(id: string, opts: PlaylistLoadOpts = {}): Promise<boolean> {
    const keep = canKeepView(
      !!opts.keepView && !isRadioId(id) && !isDownloadedId(id),
      openPlaylistId,
      id,
      !!playlistError,
      playlistView?.tracks.length ?? 0
    )
    const wasPartial = playlistPartial
    const tk = playlistLoad.begin()
    openPlaylistId = id
    playlistLoading = true
    playlistError = null
    if (!keep) {
      playlistPartial = false
      // Reset per-playlist override state — it's recomputed below from
      // whatever's persisted in config for this id.
      playlistPinned = new Set()
      hasPlaylistOverride = false
    }
    // Radio "playlist": synthesise a view from the cached seed track +
    // a fresh getUpNext call. No override / pin / drag affordances apply
    // (the view is ephemeral). Auto-plays the seed after the related
    // tracks land so prev/next walks the radio list.
    if (isRadioId(id)) {
      playlistFallback = null
      const seedId = id.slice(RADIO_PREFIX.length)
      const seed = radioSeedCache.get(seedId) ?? {
        id: seedId,
        title: '',
        artist: '',
        duration: '',
        thumbnail: ''
      }
      // Render the seed alone immediately so the cover / title appear
      // while related tracks are fetched.
      playlistView = {
        title: t('radio.title', { title: seed.title || seedId }),
        subtitle: seed.artist,
        thumbnail: seed.thumbnail,
        tracks: [seed]
      }
      // A play request started while the list loads (any click) wins over
      // the seed autoplay.
      const genBefore = userPlayGen
      const autoplay = !!opts.autoplay || radioAutoplayId === id
      radioAutoplayId = null
      lastRadioLoad = { id, autoplay, userPlayGen: genBefore }
      // A revisit (Back/Forward, language switch) shows the list it left:
      // the one playing if this radio plays, else the cached one.
      if (!autoplay) {
        const known = playing?.sourceListId === id ? playing.sourceList : radioListCache.get(id)
        if (known && known.length > 0) {
          playlistView = {
            title: t('radio.title', { title: seed.title || seedId }),
            subtitle: seed.artist,
            thumbnail: seed.thumbnail,
            tracks: known
          }
          void refreshDownloadStatus(known)
          playlistLoading = false
          return true
        }
      }
      try {
        const related = await window.api.metadata.radio(seedId)
        if (!tk.isCurrent()) return false
        // Nothing playable besides the seed: an empty view, so the radio
        // empty state shows (with Retry) instead of a one-row "radio".
        const hasRelated = related.some((r) => !r.unavailable && r.id !== seed.id)
        const tracks = hasRelated ? [seed, ...related] : []
        if (hasRelated) {
          radioListCache.delete(id)
          radioListCache.set(id, tracks)
          // Only recent radios are worth keeping (insertion order = age).
          if (radioListCache.size > 20) radioListCache.delete(radioListCache.keys().next().value!)
        }
        const title = t('radio.title', { title: seed.title || seedId })
        playlistView = {
          title,
          subtitle: seed.artist,
          thumbnail: seed.thumbnail,
          tracks
        }
        void refreshDownloadStatus(tracks)
        // Auto-play the seed after the list materialises. Skip if the
        // user is already listening within THIS exact radio (e.g. they
        // hit browser-back and we re-entered loadPlaylistData) — yanking
        // playback back to the seed would be jarring.
        const playingThisRadio = playing?.sourceListId === id
        if (autoplay && hasRelated && !playingThisRadio && seed.id) {
          if (playing && playing.id === seed.id) {
            // Radio started from the track that's already playing (the
            // Now-playing column, or the context menu on the current row):
            // keep it playing and just switch its source to the radio, so
            // next/prev walk the radio list — re-resolving would cut the
            // sound and restart from 0:00.
            playing.sourceList = tracks
            playing.sourceListId = id
            playing.sourceListTitle = title
            playing.cursor = { key: rowKeyOf(seed), index: 0 }
            shufflePlan = null
            resetAutoplay()
            markPlayed(seed, playing.cursor, 'user', tracks)
            // playTrack would have done these two: warm the next radio
            // tracks and save the new source (a paused track wouldn't
            // otherwise persist it before quit).
            prefetchUpcoming()
            persistSessionFull()
          } else if (userPlayGen === genBefore) {
            await playTrack(seed, tracks, { id, title })
          }
        }
      } catch (e) {
        if (!tk.isCurrent()) return false
        // A failed radio sets playlistError: the view shows the real reason
        // with Retry (the empty state is only for an empty result).
        console.warn('[radio] related tracks failed for', seedId, e)
        playlistError = presentError(e, 'playlist')
        if (playlistView) playlistView = { ...playlistView, tracks: [] }
      } finally {
        if (tk.isCurrent()) playlistLoading = false
      }
      return tk.isCurrent() && !playlistError
    }
    // Synthetic "Downloaded" virtual playlist: data comes from the local
    // manifest, not InnerTube. Same UI as a normal playlist; the pin
    // button + bulk download are hidden because they don't apply.
    if (isDownloadedId(id)) {
      playlistFallback = null
      try {
        const data = await window.api.downloads.asPlaylist()
        // Everything in this list is by definition downloaded. Global truth,
        // so it is merged even when this load went stale.
        const s = new Set(downloadedIds)
        for (const tr of data.tracks) s.add(tr.id)
        downloadedIds = s
        if (!tk.isCurrent()) return false
        let tracks: SearchResult[] = data.tracks.map((tr) => ({
          id: tr.id,
          title: tr.title,
          artist: tr.artist,
          duration: tr.duration,
          thumbnail: tr.thumbnail
        }))
        // Apply the user's saved override (reshuffle / drag / pin) on
        // top of the newest-first default. Downloaded uses videoId as
        // its row key since there's no setVideoId for cached files.
        const override = await window.api.settings.getPlaylistOverride(DOWNLOADED_ID)
        if (!tk.isCurrent()) return false
        tracks = applyOverride(tracks, override, DOWNLOADED_ID)
        playlistPinned = new Set(override?.pinned ?? [])
        hasPlaylistOverride = override != null
        playlistView = {
          title: t('downloaded.title'),
          subtitle: t('downloaded.summary', {
            count: tc('count.tracks', data.tracks.length),
            size: fmtBytes(data.totalBytes)
          }),
          thumbnail: data.thumbnail,
          tracks
        }
      } catch (e) {
        if (!tk.isCurrent()) return false
        playlistError = presentError(e, 'playlist')
        playlistView = null
      } finally {
        if (tk.isCurrent()) playlistLoading = false
      }
      return tk.isCurrent() && !playlistError
    }
    // Keep the fallback cover in a local so a successful load can still
    // see it even after we clear the field. Big private playlists tend to
    // come back without a header thumbnail in the InnerTube response, and
    // the card-tile cover from the Library grid is a perfectly good
    // substitute.
    // A kept view (reload of the list on screen) is its own fallback.
    const kept = keep ? playlistView : null
    const fallbackTitle = kept?.title || playlistFallback?.title || ''
    const fallbackThumb = kept?.thumbnail || playlistFallback?.thumbnail || ''
    if (!kept) {
      playlistView = {
        title: fallbackTitle,
        subtitle: '',
        thumbnail: fallbackThumb,
        tracks: []
      }
    }
    playlistFallback = null
    try {
      const data = await window.api.metadata.playlist(id)
      // Id-keyed global state: fine to record even if this load went stale.
      if (isLikedMusicId(id)) rememberLikedMusic(data.tracks, isPartial(data))
      if (!tk.isCurrent()) return false
      // Apply the user's saved override (reshuffle / drag / pin) on
      // top of YT's natural order. Liked Music is special-cased to
      // prepend new tracks; everything else appends.
      const override = await window.api.settings.getPlaylistOverride(id)
      if (!tk.isCurrent()) return false
      const merged = applyOverride(data.tracks, override, id)
      playlistPinned = new Set(override?.pinned ?? [])
      hasPlaylistOverride = override != null
      const finalTitle = data.title || fallbackTitle
      const finalThumb = data.thumbnail || fallbackThumb
      playlistView = {
        ...data,
        title: finalTitle,
        thumbnail: finalThumb,
        tracks: merged
      }
      playlistPartial = isPartial(data)
      if (playlistPartial) console.warn(`[playlist] ${id} loaded partially: ${data.tracks.length} tracks`)
      // Once we have the track list, check which of them are already on
      // disk so the download badges render in the correct state.
      void refreshDownloadStatus(merged)
      // If this playlist is pinned (or it's Liked Music auto-pin),
      // refresh the persisted snapshot — first open of LM finally gets
      // a real cover into the sidebar shortcut. Uses the locals above,
      // never playlistView, which may belong to another list by now.
      if (isPinned(id) || isLikedMusicId(id)) {
        const snapTitle = finalTitle || 'Liked Music'
        if (snapTitle || finalThumb) {
          await window.api.settings.updatePinSnapshot({
            id,
            title: snapTitle,
            thumbnail: finalThumb
          })
          await loadPinned()
        }
      }
    } catch (e) {
      if (!tk.isCurrent()) return false
      if (kept) {
        // The rows the user was working with stay, with their partial
        // notice (and its Retry); the failure is only reported.
        playlistPartial = wasPartial
        showToast(errText(presentError(e, 'playlist')))
        return false
      }
      playlistError = presentError(e, 'playlist')
    } finally {
      if (tk.isCurrent()) playlistLoading = false
    }
    return tk.isCurrent() && !playlistError
  }

  async function openPlaylist(
    id: string,
    fallback?: { fallbackTitle?: string; fallbackThumbnail?: string }
  ): Promise<void> {
    playlistFallback = fallback
      ? { title: fallback.fallbackTitle, thumbnail: fallback.fallbackThumbnail }
      : null
    navigate({ kind: 'playlist', id })
  }

  // ---- player (requests) --------------------------------------------------

  const PREFETCH_AHEAD = 2
  const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/
  // Recently-played stack for shuffle prev. Capped to avoid unbounded
  // growth on long listening sessions.
  const PLAY_HISTORY_CAP = 50

  function playingContext(): { id?: string; title?: string } | undefined {
    if (!playing) return undefined
    return { id: playing.sourceListId, title: playing.sourceListTitle }
  }

  // The row of `playing` in its source list (the cursor row when it still
  // matches, else the first row with the id), or a minimal snapshot.
  function currentRow(): SearchResult | null {
    const p = playing
    if (!p) return null
    const c = p.cursor
    const at = c ? p.sourceList[c.index] : undefined
    if (at && at.id === p.id && rowKeyOf(at) === c!.key) return at
    const byId = p.sourceList.find((r) => r.id === p.id)
    if (byId) return byId
    const inTail = c?.tail ? autoTail[c.index] : undefined
    if (inTail && inTail.id === p.id) return inTail
    const tailById = autoTail.find((r) => r.id === p.id)
    if (tailById) return tailById
    return { id: p.id, title: p.title, artist: p.artist, duration: '', thumbnail: p.thumbnail }
  }

  function firstPlayable(list: SearchResult[]): SearchResult | null {
    const pick = pickNext({
      list,
      cursor: null,
      currentId: '',
      queue: [],
      shuffle: false,
      repeat: 'off'
    })
    return pick ? pick.track : null
  }

  function audioOf(key: 'a' | 'b'): HTMLAudioElement | undefined {
    return key === 'a' ? audioElA : audioElB
  }
  function srcOf(key: 'a' | 'b'): string {
    return key === 'a' ? audioASrc : audioBSrc
  }

  // The only way an element's src changes.
  function setSrc(key: 'a' | 'b', url: string): void {
    if (key === 'a') audioASrc = url
    else audioBSrc = url
    loadToken[key]++
    if (key === activeAudioKey) disarmStall()
  }

  // Runs fn on the next canplay, unless the element got another src since.
  function onceReady(el: HTMLAudioElement, key: 'a' | 'b', fn: () => void): void {
    const token = loadToken[key]
    const handler = (): void => {
      el.removeEventListener('canplay', handler)
      if (loadToken[key] !== token) return
      fn()
    }
    el.addEventListener('canplay', handler)
  }

  // Every play() goes through here. An interrupted load (AbortError) is
  // normal; an autoplay block only flips the UI; anything else on the
  // active element means the stream is unusable.
  function safePlay(el: HTMLAudioElement | undefined): void {
    if (!el) return
    playIntent = true
    el.play().catch((err: unknown) => {
      const name = (err as { name?: string } | null)?.name
      if (name === 'AbortError') return
      if (name === 'NotAllowedError') {
        console.warn('[audio] play() not allowed', err)
        isPlaying = false
        return
      }
      const key: 'a' | 'b' = el === audioElA ? 'a' : 'b'
      if (key !== activeAudioKey || !srcOf(key)) return
      console.warn('[audio] play() rejected', err)
      handleMediaFailure('play-rejected', err)
    })
  }

  async function playTrack(
    track: SearchResult,
    sourceList: SearchResult[],
    sourceContext?: { id?: string; title?: string },
    opts: { origin?: PlayOrigin; cursor?: ListCursor | null; fresh?: boolean; intoTail?: boolean } = {}
  ): Promise<void> {
    // Refuse to start an unavailable row — the stream resolve would
    // fail with a hard 404 anyway. UI also disables the click handler on
    // these rows, so this is belt-and-suspenders.
    if (track.unavailable) return
    const origin: PlayOrigin = opts.origin ?? 'user'
    // A re-click on the track that is already resolving is a no-op.
    if (pending?.kind === 'user' && pending.trackId === track.id) return
    const kind: RequestKind = origin === 'auto' ? 'auto' : origin === 'crossfade' ? 'crossfade' : 'user'
    const gen = beginRequest(kind, track.id)
    // The auto-skip cap counts failures since the user last chose a track.
    if (kind === 'user') failStreak = 0
    // A new selection takes over immediately instead of getting
    // overlapped by a fade the user already moved past.
    cancelCrossfade()
    playStatus = 'resolving'
    playFailure = null
    // An explicit retry, or a row that failed before, skips main's cached
    // URL: that one is what failed.
    const fresh = !!opts.fresh || failedKeys.has(rowKeyOf(track))
    let cursor: ListCursor | null
    if (origin === 'queue') cursor = playing?.cursor ?? null
    else if (opts.cursor !== undefined) cursor = opts.cursor
    // Without an explicit cursor a similar (tail) track keeps a tail
    // cursor, so its end continues the tail rather than the list start.
    else if (playing && latestList(sourceList) === playing.sourceList) cursor = cursorForAny(sourceList, autoTail, track)
    else cursor = cursorFor(sourceList, track)
    try {
      const r = await window.api.resolveAudio(track.id, { fresh })
      // A newer request owns the player now.
      if (!isCurrent(gen)) return
      // «Продолжать похожими треками» turned off while a Next or an
      // advance into the similar tracks was resolving: it doesn't play.
      // Keyed on the pick, not the cursor: a queued track played while the
      // cursor sits in the tail is not a similar track and must still play.
      if (opts.intoTail && !autoContinue && (origin === 'next' || origin === 'auto')) {
        endRequest(gen)
        if (origin === 'auto') isPlaying = false
        playStatus = playing?.streamUrl ? 'playing' : 'idle'
        return
      }
      await commitTrack(gen, track, r, { sourceList, context: sourceContext, cursor }, 'hard', origin)
    } catch (e) {
      onRequestFailed(gen, origin, track, sourceList, sourceContext, cursor, e)
    }
  }

  // Puts a resolved track into the player. 'hard' loads it on the active
  // element; 'fade' loads it on the other one and crossfades.
  async function commitTrack(
    gen: number,
    track: SearchResult,
    r: ResolvedAudio,
    src: { sourceList: SearchResult[]; context?: { id?: string; title?: string }; cursor: ListCursor | null },
    mode: 'hard' | 'fade',
    origin: PlayOrigin
  ): Promise<void> {
    endRequest(gen)
    committedGen = gen
    recovery = null
    shufflePlan = null
    recoverWhenOnline = false
    lastProgressTime = -1
    confirmProgress = 0
    // A drag on the old track's seek bar doesn't carry over.
    seeking = false
    // Shuffle prev walks this stack. Prev itself doesn't push: the target
    // was popped and the current track is left behind, so Prev, Prev walks
    // back instead of bouncing between two tracks.
    if (origin !== 'prev' && playing && playing.streamUrl && playing.id !== track.id) {
      const prev = currentRow()
      if (prev) pushHistory(prev)
    }
    // A fade needs a sounding outgoing track; otherwise switch hard.
    const outgoing = audioEl
    if (mode === 'fade' && (!outgoing || outgoing.ended || outgoing.paused)) mode = 'hard'
    let key: 'a' | 'b' = activeAudioKey
    let fadingKey: 'a' | 'b' = activeAudioKey
    let reload = false
    if (mode === 'hard') {
      // Same URL string on the same element: Svelte wouldn't reload it.
      reload = srcOf(activeAudioKey) === r.streamUrl
      loadOnActive(r.streamUrl)
      crossfadeTriggered = false
    } else {
      // Swap roles: the previously inactive audio becomes "active" and
      // holds the new track; the fading one keeps playing the old track.
      fadingKey = activeAudioKey
      key = activeAudioKey === 'a' ? 'b' : 'a'
      activeAudioKey = key
      setSrc(key, r.streamUrl)
      if (key === 'a') {
        gainA = 0
        gainB = 1
      } else {
        gainB = 0
        gainA = 1
      }
    }
    // Resolve the resume position for THIS track, then clear the pending
    // state immediately (one-shot). The seek only applies when the track
    // matches the id captured at session-restore time — a fresh play of any
    // other track starts at 0:00 and never inherits the saved position.
    const resumeAt =
      pendingResumeId === track.id && pendingResumeTime && pendingResumeTime > 1 ? pendingResumeTime : 0
    pendingResumeTime = null
    pendingResumeId = null
    // Another list (another playlist, search, radio) drops the similar
    // tracks fetched for the old one.
    const prevP = playing
    // A pick taken from an array that was replaced in place meanwhile (a
    // like, a reorder) belongs to the same list: use its live array.
    const liveList = latestList(src.sourceList)
    let cursor = src.cursor
    if (liveList !== src.sourceList && cursor && !cursor.tail) cursor = rebaseCursor(liveList, cursor)
    const sameList =
      !!prevP &&
      (liveList === prevP.sourceList || (!!src.context?.id && src.context.id === prevP.sourceListId))
    // Replaying the same list (its Play button, a row click, Retry on a list
    // row) starts it over too: the similar tracks fetched at its last end
    // and the rows played so far are dropped, so the next end fetches a new
    // batch. Tracks heard this session stay excluded via sessionPlayed.
    // Leaving the similar tracks forward for the list start (repeat 'all'
    // switched on in the tail) drops them as well: they were heard, and
    // the list's next end brings a new batch.
    const forward = origin === 'next' || origin === 'auto' || origin === 'crossfade'
    const leftTail = forward && !!prevP?.cursor?.tail && !!cursor && !cursor.tail
    if (!sameList || leftTail || (origin === 'user' && !!cursor && !cursor.tail)) {
      resetAutoplay()
      // A similar track committed right after the drop keeps a tail cursor
      // at the start, so the next batch (seeded by it) plays from row 0.
      if (cursor?.tail) cursor = { key: rowKeyOf(track), index: 0, tail: true }
    }
    markPlayed(track, cursor, origin, liveList)
    // The outgoing side of a crossfade stops feeding the tracker here: a
    // short track under a long fade counts by the span it had before it.
    if (mode === 'fade' && outgoing) {
      const done = settleOutgoing(playCount, outgoing.duration, crossfadeDuration)
      if (done) reportPlayToHistory(done)
    }
    // A new play for history counting. On a crossfade this element is the
    // incoming one and is already the active one, so it counts from here.
    // A restored session continues the play from before the quit.
    beginPlay(playCount, track.id, resumeAt)
    playing = {
      id: track.id,
      // Prefer the title we already have from InnerTube (full UTF-8 via
      // page-proxy) over yt-dlp's stdout — Windows yt-dlp output can
      // mojibake even with PYTHONIOENCODING set, depending on bundling.
      title: track.title || r.title,
      artist: track.artist,
      format: r.format,
      streamUrl: r.streamUrl,
      thumbnail: track.thumbnail,
      sourceList: liveList,
      sourceListId: src.context?.id,
      sourceListTitle: src.context?.title,
      cursor,
      expiresAt: r.expiresAt ?? null
    }
    // A list carried over from the previous track (Next, auto-advance, queue)
    // keeps the like flags of the account it was loaded under; only a list
    // taken fresh from a view counts as current.
    if (!(prevP && (liveList === prevP.sourceList || liveList === latestList(prevP.sourceList)))) {
      playingListLikesGen = likesGen
    }

    playStatus = 'playing'
    // Reset transport state so the UI doesn't briefly show old times. For
    // a deferred-resume start, seed currentTime to the saved position so
    // the seek bar doesn't jump back to 0:00 before canplay seeks.
    currentTime = resumeAt
    duration = 0
    // Build / resume the audio graph if the EQ or the OBS widget visualizer
    // needs it. Done here (a user-gesture-rooted call) so the AudioContext
    // isn't blocked by the autoplay policy. No-op when neither is on.
    if (needGraph) {
      ensureAudioGraph()
      resumeAudioCtxIfNeeded()
    }
    await tick()
    const el = audioOf(key)
    if (el) {
      if (reload) {
        loadToken[key]++
        el.load()
      }
      onceReady(el, key, () => {
        if (resumeAt > 1 && Number.isFinite(el.duration)) {
          try {
            el.currentTime = Math.min(resumeAt, el.duration - 1)
            currentTime = el.currentTime
          } catch {
            // ignore — some streams reject seek before fully ready
          }
        }
        prefetchUpcoming()
      })
      safePlay(el)
    }
    // Save the freshly-set track into config so a restart can resume it.
    persistSessionFull(resumeAt)
    if (mode === 'fade') runFadeAnimation(fadingKey, key)
  }

  function onRequestFailed(
    gen: number,
    origin: PlayOrigin,
    track: SearchResult,
    sourceList: SearchResult[],
    context: { id?: string; title?: string } | undefined,
    cursor: ListCursor | null,
    err: unknown
  ): void {
    // A stale rejection (the user moved on) changes nothing.
    if (!isCurrent(gen)) return
    endRequest(gen)
    console.warn('[play] resolve failed', track.id, err)
    // The picker steps over this row until something plays again.
    failedKeys.add(rowKeyOf(track))
    failStreak++
    let auto = origin === 'auto'
    if (origin === 'crossfade') {
      // The outgoing track still plays: keep the latch (no retry on every
      // timeupdate); its natural end runs autoAdvance, which skips the row.
      if (!audioEl?.ended) return
      auto = true
    }
    if (auto) {
      if (autoSkipDecision(failStreak) === 'skip') {
        skipToast(track, err)
        void autoAdvance()
      } else {
        reportPlaybackError('skipLimit', err, track, sourceList, context, cursor)
      }
      return
    }
    // A user request: the previous track (if any) keeps playing.
    reportPlaybackError('resolve', err, track, sourceList, context, cursor)
  }

  // The single writer of playFailure.
  function reportPlaybackError(
    kind: PlayFailure['kind'],
    e: unknown,
    track: SearchResult,
    sourceList: SearchResult[],
    source: { id?: string; title?: string } | undefined,
    cursor: ListCursor | null
  ): void {
    playFailure = { kind, error: presentError(e, 'playback'), track, sourceList, source, cursor }
    playStatus = 'error'
  }

  function retryPlaybackFailure(): void {
    const f = playFailure
    if (!f) return
    if (f.kind === 'media' && playing && playing.streamUrl && playing.id === f.track.id) {
      playFailure = null
      playStatus = 'playing'
      recovery = null
      playIntent = true
      void recoverActive('retry')
      return
    }
    playFailure = null
    failedKeys.delete(rowKeyOf(f.track))
    void playTrack(f.track, f.sourceList, f.source, {
      origin: 'user',
      fresh: true,
      cursor: f.cursor
    })
  }

  function dismissPlaybackError(): void {
    playFailure = null
    playStatus = playing?.streamUrl ? 'playing' : 'idle'
  }

  function skipToast(track: SearchResult, e: unknown): void {
    const h = presentError(e, 'playback')
    showToast(
      t('err.skipped', {
        title: track.title || track.id,
        reason: t(errorKeys(h).reason, { detail: h.detail })
      })
    )
  }

  // Wraps adding to the history stack with the size cap and the id dedupe.
  function pushHistory(track: SearchResult): void {
    const last = playHistory[playHistory.length - 1]
    if (last && last.id === track.id) return
    const next =
      playHistory.length >= PLAY_HISTORY_CAP
        ? playHistory.slice(playHistory.length - PLAY_HISTORY_CAP + 1)
        : playHistory.slice()
    next.push(track)
    playHistory = next
  }

  // ---- player (selection) -------------------------------------------------

  function ensureShufflePlan(): number | undefined {
    if (!shuffleMode || !playing) return undefined
    if (!shufflePlan || shufflePlan.forGen !== committedGen) {
      shufflePlan = {
        forGen: committedGen,
        index: pickShuffleIndex(playing.sourceList, playing.id, failedKeys, Math.random, shufflePlayed())
      }
    }
    return shufflePlan.index >= 0 ? shufflePlan.index : undefined
  }

  // Shuffle draws without repeats only while similar tracks follow the
  // list (each row once, then the tail). With the setting off it keeps the
  // old endless random order.
  function shufflePlayed(): ReadonlySet<string> | undefined {
    return autoContinue ? listPlayed : undefined
  }

  // Shuffle with repeat 'off' falls back to the endless random order when
  // no similar tracks can follow the pass (offline, the fetch failed or
  // came back empty, the seed was already asked).
  function shuffleEndless(): boolean {
    if (!shuffleMode || repeatMode !== 'off' || !autoContinue || !playing) return false
    if (tailUpcoming(autoTail, playing.cursor, playing.id, 1, failedKeys).length > 0) return false
    return !tailCanArrive()
  }

  function computeNextPick(): OrderPick<SearchResult> | null {
    if (!playing) return null
    return pickNext({
      list: playing.sourceList,
      cursor: playing.cursor,
      currentId: playing.id,
      queue: userQueue,
      shuffle: shuffleMode,
      repeat: repeatMode,
      skipKeys: failedKeys,
      shuffleHint: ensureShufflePlan(),
      played: shufflePlayed(),
      tail: autoTail,
      endless: shuffleEndless()
    })
  }

  // Removes the first queue entry that is this exact object.
  function consumeQueued(track: SearchResult): void {
    const i = userQueue.indexOf(track)
    if (i >= 0) userQueue = userQueue.filter((_, k) => k !== i)
  }

  async function playPick(pick: OrderPick<SearchResult>, origin: 'next' | 'auto'): Promise<void> {
    if (!playing) return
    const list = playing.sourceList
    if (pick.source === 'queue') {
      // Consumed now: a queued track that fails is gone from the queue and
      // its key is in failedKeys. The list cursor stays where it was.
      consumeQueued(pick.track)
      await playTrack(pick.track, list, playingContext(), { origin, cursor: playing.cursor })
      return
    }
    await playTrack(pick.track, list, playingContext(), {
      origin,
      cursor: pick.cursor,
      intoTail: pick.source === 'tail'
    })
  }

  // Next button, hotkey, tray, SMTC. Ignores repeat-one (that only applies
  // to a track that ended by itself).
  async function playNext(): Promise<void> {
    if (!playing) return
    let pick = computeNextPick()
    // End of the list: similar tracks, once fetched. Picked again after
    // the wait even when the fetch failed: the queue may have changed.
    if (!pick && tailCanArrive()) {
      const gen = committedGen
      await waitForTail()
      if (!playing || committedGen !== gen || userRequestPending()) return
      pick = computeNextPick()
    }
    if (!pick) return
    await playPick(pick, 'next')
  }

  // An autoAdvance waiting for the similar tracks. A second advance (a
  // give-up during the wait) leaves it alone; a Play press takes over
  // (bumps the token) so the wait ends without switching tracks.
  let advanceWaiting = false
  let advanceToken = 0

  function cancelAdvanceWait(): void {
    if (!advanceWaiting) return
    advanceToken++
    advanceWaiting = false
    if (playStatus === 'resolving' && !pending) playStatus = playing?.streamUrl ? 'playing' : 'idle'
  }

  // Natural end, or stepping over a failed track.
  async function autoAdvance(): Promise<void> {
    if (!playing) return
    // The user's own click wins.
    if (pending?.kind === 'user') return
    if (advanceWaiting) return
    let pick = computeNextPick()
    if (!pick && tailCanArrive()) {
      // The list ended before its similar tracks arrived: wait for them.
      const gen = committedGen
      const token = ++advanceToken
      advanceWaiting = true
      playStatus = 'resolving'
      try {
        await waitForTail()
      } finally {
        if (token === advanceToken) advanceWaiting = false
      }
      // A click, a Play press or a recovery during the wait owns the
      // player now.
      if (!playing || committedGen !== gen || token !== advanceToken || userRequestPending()) return
      // Picked again whether or not the fetch brought anything: a track
      // queued during the wait still plays, and a failed fetch lets
      // shuffle fall back to its endless order.
      pick = computeNextPick()
    }
    if (!pick) {
      isPlaying = false
      if (playStatus === 'resolving') playStatus = playing.streamUrl ? 'playing' : 'idle'
      return
    }
    await playPick(pick, 'auto')
  }

  async function playPrev(): Promise<void> {
    if (!playing) return
    // Restart-on-prev: if we're more than 3s into the current track, the first
    // Prev press restarts it (seek to 0) rather than jumping to the previous
    // track — matches Spotify / YT Music / foobar / basically every player.
    // Press Prev again within the first 3s to actually go back a track.
    if (playing.streamUrl && audioEl && audioEl.currentTime > 3) {
      audioEl.currentTime = 0
      currentTime = 0
      // A replay from the start: counts for history again.
      beginPlay(playCount, playing.id)
      return
    }
    const list = playing.sourceList
    // In shuffle mode, "prev" walks back through what we actually played,
    // not the original list order — otherwise it would feel arbitrary.
    if (shuffleMode && playHistory.length > 0) {
      const entry = playHistory[playHistory.length - 1]
      playHistory = playHistory.slice(0, -1)
      await playTrack(entry, list, playingContext(), {
        origin: 'prev',
        cursor: cursorForAny(list, autoTail, entry, playing.cursor?.index)
      })
      return
    }
    const prev = pickPrevInList(list, playing.cursor, playing.id, failedKeys, autoTail)
    if (!prev) return
    await playTrack(prev.track, list, playingContext(), { origin: 'prev', cursor: prev.cursor })
  }

  // Warms main's resolver cache for what plays next: the queue first, then
  // the planned shuffle pick or the next list rows.
  function prefetchUpcoming(): void {
    const p = playing
    if (!p) return
    const ids: string[] = []
    const add = (id: string): void => {
      if (ids.length >= PREFETCH_AHEAD || id === p.id || ids.includes(id)) return
      if (VIDEO_ID_RE.test(id)) ids.push(id)
    }
    for (const q of userQueue) add(q.id)
    if (p.cursor?.tail) {
      // Walking the tail (repeat 'all' leaves it for the list start).
      if (repeatMode === 'all') {
        for (const u of listUpcoming(p.sourceList, p.cursor, p.id, repeatMode, PREFETCH_AHEAD + 4, failedKeys)) {
          add(u.track.id)
        }
      }
    } else if (shuffleMode) {
      const i = ensureShufflePlan()
      if (i !== undefined) add(p.sourceList[i].id)
    } else {
      for (const u of listUpcoming(p.sourceList, p.cursor, p.id, repeatMode, PREFETCH_AHEAD + 4, failedKeys)) {
        add(u.track.id)
      }
    }
    // Similar tracks after the list's last rows. Repeat 'one' never leaves
    // the list for them; inside the tail an explicit Next still walks it.
    if (repeatMode === 'off' || (repeatMode === 'one' && p.cursor?.tail)) {
      for (const u of tailUpcoming(autoTail, p.cursor, p.id, PREFETCH_AHEAD + 4, failedKeys)) {
        add(u.track.id)
      }
    }
    if (ids.length > 0) void window.api.prefetchAudio(ids)
    maybeFetchTail()
  }

  // ---- autoplay tail ("continue with similar tracks") ---------------------
  // When the list runs out (no queue, repeat off), playback goes on with a
  // YouTube Music mix seeded by the list's last track. The mix is fetched
  // while the last or second-to-last list track plays, so the switch and the
  // crossfade go the same way as any list transition. pickNext walks it
  // after the list; the user queue still comes first.

  // Bumped whenever the tail is dropped, so a fetch for the old list is
  // ignored when it lands.
  let tailGen = 0
  let tailFetch: Promise<void> | null = null
  // A similar-tracks request that hangs counts as failed after this.
  const TAIL_FETCH_TIMEOUT_MS = 15_000
  // Keys of list rows played since the list (or the user's last pick in it)
  // started. Shuffle draws without repeats from it.
  let listPlayed = new Set<string>()
  // Video ids played this session (oldest first), so a mix doesn't bring
  // back what was just heard.
  const SESSION_PLAYED_CAP = 500
  let sessionPlayed = new Set<string>()

  // Drops the similar tracks. A similar track playing right now keeps a
  // tail cursor re-keyed to itself at the start, so the next batch is
  // seeded by it and plays from its first row (the old index would point
  // past the new batch).
  function dropTail(): void {
    tailGen++
    tailFetch = null
    tailFetching = false
    tailSeedsTried = new Set()
    autoTail = []
    tailExhausted = false
    if (playing?.cursor?.tail) playing.cursor = { key: playing.id, index: 0, tail: true }
  }

  function resetAutoplay(): void {
    dropTail()
    listPlayed = new Set()
  }

  // A new shuffle round: only the playing list row counts as played.
  function restartShuffleRound(): void {
    const c = playing?.cursor
    listPlayed = c && !c.tail ? new Set([c.key]) : new Set()
  }

  // In-place list updates (a like, a reorder) replace the playing list's
  // array. Each old array points at its replacement, so a pick taken from
  // the old array still counts as the same list when it commits.
  const listSuccessor = new WeakMap<SearchResult[], SearchResult[]>()
  function latestList(list: SearchResult[]): SearchResult[] {
    let l = list
    for (let i = 0; i < 32; i++) {
      const n = listSuccessor.get(l)
      if (!n || n === l) break
      l = n
    }
    return l
  }

  function markPlayed(
    track: SearchResult,
    cursor: ListCursor | null,
    origin: PlayOrigin,
    list: readonly SearchResult[]
  ): void {
    sessionPlayed.delete(track.id)
    sessionPlayed.add(track.id)
    if (sessionPlayed.size > SESSION_PLAYED_CAP) {
      const oldest = sessionPlayed.values().next().value
      if (oldest !== undefined) sessionPlayed.delete(oldest)
    }
    // A queued track keeps the list cursor of the row before it.
    if (origin === 'queue' || !cursor || cursor.tail) return
    // A track the user picked starts a new shuffle round.
    if (origin === 'user') listPlayed = new Set()
    listPlayed.add(cursor.key)
    // Repeat 'all' in shuffle: a new round once every row has played.
    // Failed rows count as done, or the round would never end.
    if (shuffleMode && repeatMode === 'all' && shuffleRoundDone(list, listPlayed, failedKeys)) {
      listPlayed = new Set([cursor.key])
    }
  }

  // Read through a call so TS doesn't keep a narrowing across an await.
  function userRequestPending(): boolean {
    return pending?.kind === 'user'
  }

  // A fetch is running, or one would start right now.
  function tailCanArrive(): boolean {
    if (tailFetch) return true
    maybeFetchTail()
    return tailFetch !== null
  }

  // Waits for the running tail fetch (starting one if due). True when it
  // finished for the same track, so a fresh pick is worth trying.
  async function waitForTail(): Promise<boolean> {
    if (!tailCanArrive()) return false
    const f = tailFetch
    const gen = committedGen
    const tg = tailGen
    if (f) await f
    return !!playing && committedGen === gen && tailGen === tg
  }

  function maybeFetchTail(): void {
    const p = playing
    if (!p || !autoContinue || repeatMode !== 'off' || tailFetch || tailExhausted) return
    // Offline: try again on a later track instead of giving up.
    if (typeof navigator !== 'undefined' && !navigator.onLine) return
    const seed = tailSeed({
      list: p.sourceList,
      cursor: p.cursor,
      currentId: p.id,
      shuffle: shuffleMode,
      repeat: repeatMode,
      tail: autoTail,
      skipKeys: failedKeys,
      played: listPlayed
    })
    if (!seed || !VIDEO_ID_RE.test(seed) || tailSeedsTried.has(seed)) return
    tailSeedsTried = new Set([...tailSeedsTried, seed])
    const gen = tailGen
    tailFetching = true
    tailFetch = (async () => {
      let timer: ReturnType<typeof setTimeout> | null = null
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), TAIL_FETCH_TIMEOUT_MS)
        })
        const rows = await Promise.race([window.api.metadata.radio(seed), timeout])
        if (gen !== tailGen) return
        const exclude = new Set<string>(sessionPlayed)
        exclude.add(seed)
        for (const r of playing?.sourceList ?? []) exclude.add(r.id)
        for (const r of autoTail) exclude.add(r.id)
        const fresh = filterTailRows(rows, exclude, (id) => VIDEO_ID_RE.test(id))
        if (fresh.length === 0) {
          tailExhausted = true
          console.warn('[autoplay] no new similar tracks for', seed)
          return
        }
        autoTail = [...autoTail, ...fresh]
        // warn level: only warnings and errors are mirrored into main.log.
        console.warn(`[autoplay] similar tracks added: ${fresh.length} (seed ${seed})`)
      } catch (err) {
        if (gen !== tailGen) return
        tailExhausted = true
        console.warn('[autoplay] similar tracks fetch failed for', seed, err)
      } finally {
        if (timer) clearTimeout(timer)
        if (gen === tailGen) {
          tailFetch = null
          tailFetching = false
        }
      }
      if (gen !== tailGen) return
      // The fade window may have opened while the fetch ran and found no
      // next track: let it try again now (into the new rows, or into
      // shuffle's endless fallback after a failure).
      if (crossfadeTriggered && crossfadeNoPick && !crossfadeActive && !pending) {
        crossfadeTriggered = false
      }
      crossfadeNoPick = false
      // Warm the first similar tracks now that they are known.
      prefetchUpcoming()
    })()
  }

  // A counted play goes to main, which sends or queues it. Failures are
  // main's business (logged there), never the player's.
  function reportPlayToHistory(play: CountedPlay): void {
    if (!reportHistory) return
    window.api.history.report(play.videoId, play.playId).catch((e) => {
      console.warn('[history] report failed:', e)
    })
  }

  // Bumped by every toggle: only the latest one may revert the switch.
  let reportHistoryToken = 0
  async function changeReportHistory(on: boolean): Promise<void> {
    const token = ++reportHistoryToken
    reportHistory = on
    try {
      await window.api.settings.setReportHistory(on)
    } catch (e) {
      console.warn('[settings] setReportHistory failed:', e)
      // A newer toggle owns the switch now; an older failure leaves it be.
      if (token !== reportHistoryToken) return
      // The switch shows what is saved, not what was clicked.
      reportHistory = !on
      showToast(t('settings.saveFailed'))
    }
  }

  async function changeAutoContinue(on: boolean): Promise<void> {
    autoContinue = on
    if (on) {
      tailExhausted = false
      maybeFetchTail()
    } else {
      // Already playing a similar track: it finishes, nothing follows.
      // A Next or a fade into the similar tracks still resolving is
      // dropped when it lands (see playTrack / startCrossfade).
      dropTail()
    }
    await window.api.settings.setAutoContinue(on)
  }

  // Fired when the active <audio> finishes a track naturally. Respects
  // repeat-one (replay the same track), then auto-advances.
  function onAudioEnded(): void {
    if (repeatMode === 'one' && audioEl) {
      try {
        audioEl.currentTime = 0
        // Each loop is a new play for history.
        beginPlay(playCount, playing?.id ?? null)
        safePlay(audioEl)
        return
      } catch {
        // fall through to auto-advance if the seek failed
      }
    }
    // A request in flight decides what plays next: a user click wins, a
    // pending crossfade commits as a hard switch, a recovery finishes.
    if (pending) return
    void autoAdvance()
  }

  // ---- per-audio event handlers ------------------------------------------
  // Both audio elements share the same handler set, parametrised by 'a'/'b'.
  // We only update UI state when the event came from the CURRENTLY-active
  // audio — the fading-out audio during a crossfade continues to fire its
  // own timeupdate / ended, and we don't want those touching the seek bar
  // or kicking off another track.

  // Seconds of real progress on the committed track (seeks excluded).
  let confirmProgress = 0

  function onAudioElementPlay(key: 'a' | 'b'): void {
    if (key === activeAudioKey) isPlaying = true
  }
  function onAudioPlaying(key: 'a' | 'b'): void {
    if (key !== activeAudioKey) return
    disarmStall()
    recoverWhenOnline = false
  }
  function onAudioElementPause(key: 'a' | 'b'): void {
    if (key !== activeAudioKey) return
    isPlaying = false
    disarmStall()
    const el = audioOf(key)
    // A pause caused by an error or the natural end is not the user's.
    if (el && !el.error && !el.ended && el.readyState > 0) playIntent = false
    persistPosition()
  }
  function onAudioElementSeeked(key: 'a' | 'b'): void {
    if (key !== activeAudioKey) return
    persistPosition()
    syncMediaPositionState()
    // The OBS widget interpolates the position; a jump has to be told.
    sendWidgetState(true)
  }
  function onAudioElementLoaded(key: 'a' | 'b'): void {
    if (key !== activeAudioKey) return
    const a = audioOf(key)
    duration = a?.duration ?? 0
    syncMediaPositionState()
  }
  function onAudioElementTimeUpdate(key: 'a' | 'b'): void {
    if (key !== activeAudioKey) return
    const a = audioOf(key)
    if (!a) return
    if (!seeking) currentTime = a.currentTime
    const t0 = a.currentTime
    if (lastProgressTime >= 0 && t0 !== lastProgressTime) {
      disarmStall()
      const d = t0 - lastProgressTime
      // Small forward steps are playback; jumps are seeks.
      if (d > 0 && d < 2 && !a.paused) confirmProgress += d
    }
    lastProgressTime = t0
    const counted = notePlayProgress(playCount, t0, a.paused, a.duration)
    if (counted) reportPlayToHistory(counted)
    // Confirmed playback: the failure bookkeeping starts over.
    if (committedGen !== confirmedForGen && confirmProgress >= CONFIRM_PLAY_SECONDS) {
      confirmedForGen = committedGen
      failStreak = 0
      failedKeys.clear()
    }
    maybePersistSessionOnTime()
    syncMediaPositionState()
    maybeStartCrossfade()
  }
  function onAudioElementEnded(key: 'a' | 'b'): void {
    // Safety net for the crossfade gain ramp. During a fade the OUTGOING
    // element is the non-active one; its natural end is expected. Normally
    // the rAF ramp has already finished the fade by now, but if rAF was
    // throttled (an occluded window pauses requestAnimationFrame) the
    // incoming track is still sitting at gain 0 — silent. Snapping the
    // fade to completion here forces the new track up to full volume the
    // instant the old one ends, so we never strand it playing inaudibly.
    // (backgroundThrottling:false should keep rAF alive, but this guards
    // the case regardless of platform throttling quirks.)
    if (crossfadeActive && key !== activeAudioKey) {
      finishCrossfade(key, activeAudioKey)
      return
    }
    // Only the ACTIVE audio's natural end advances the queue.
    if (key !== activeAudioKey) return
    // The incoming track ended while the fade still ran (a track shorter
    // than the fade, or a seek to its end): finish the fade now;
    // finishCrossfade sees the ended element and advances.
    if (crossfadeActive) {
      finishCrossfade(key === 'a' ? 'b' : 'a', key)
      return
    }
    onAudioEnded()
  }
  function onAudioElementError(key: 'a' | 'b'): void {
    const el = audioOf(key)
    if (!el) return
    if (key !== activeAudioKey) {
      // The outgoing track of a fade died: snap the fade.
      if (crossfadeActive) finishCrossfade(key, activeAudioKey)
      return
    }
    const src = srcOf(key)
    const code = el.error?.code
    if (classifyMediaError(code, src) === 'ignore') return
    if (!playing || src !== playing.streamUrl) return
    console.warn(`[audio] error ${code ?? '?'} on ${key}: ${el.error?.message ?? ''}`)
    handleMediaFailure(
      `error:${code ?? '?'}`,
      new Error(`media error ${code ?? '?'}${el.error?.message ? `: ${el.error.message}` : ''}`)
    )
  }

  // ---- media recovery ----------------------------------------------------

  // The active stream failed (error event, rejected play(), stall). Re-
  // resolve a fresh URL and resume at the same spot, a couple of times per
  // track; after that the track counts as failed.
  function handleMediaFailure(reason: string, cause?: unknown): void {
    if (!playing || !playing.streamUrl) return
    // The user is moving on anyway, or a recovery is already running.
    if (pending?.kind === 'user' || pending?.kind === 'recover') return
    // This track already failed; its successor is being picked.
    if (gaveUpForGen === committedGen) return
    if (deferUntilOnline(reason)) return
    if (crossfadeActive) cancelCrossfade()
    const d = decideRecovery(recovery, committedGen, confirmProgress)
    recovery = d.next
    if (d.action === 'retry') {
      void recoverActive(reason)
      return
    }
    giveUpOnActive(
      cause ??
        new Error(
          reason === 'stall' ? 'playback stalled: timed out waiting for audio data' : `playback failed (${reason})`
        )
    )
  }

  // Offline, a fresh resolve can't succeed: no attempt is spent and the
  // window 'online' listener resumes the track.
  function deferUntilOnline(why: string): boolean {
    if (navigator.onLine !== false) return false
    // A downloaded file that fails is broken on disk; waiting for the
    // network won't fix it, so it goes through the normal give-up/skip.
    if (playing?.streamUrl.startsWith('media://')) return false
    console.warn(`[audio] ${why} while offline, waiting for the network`)
    disarmStall()
    recoverWhenOnline = true
    return true
  }

  function giveUpOnActive(cause: unknown): void {
    if (!playing) return
    if (gaveUpForGen === committedGen) return
    const row = currentRow()
    if (!row) return
    gaveUpForGen = committedGen
    failedKeys.add(rowKeyOf(row))
    failStreak++
    const ctx = playingContext()
    if (!playIntent) {
      reportPlaybackError('media', cause, row, playing.sourceList, ctx, playing.cursor)
      return
    }
    if (autoSkipDecision(failStreak) === 'skip') {
      skipToast(row, cause)
      void autoAdvance()
    } else {
      reportPlaybackError('skipLimit', cause, row, playing.sourceList, ctx, playing.cursor)
    }
  }

  async function recoverActive(reason: string): Promise<void> {
    if (!playing || !playing.streamUrl) return
    const key = activeAudioKey
    const el = audioOf(key)
    if (!el) return
    const pos = el.currentTime || currentTime
    const wantPlay = playIntent
    const id = playing.id
    const oldSrc = srcOf(key)
    const gen = beginRequest('recover', id)
    disarmStall()
    console.warn(`[audio] recover (${reason}) ${id} at ${pos.toFixed(1)}s`)
    try {
      // A broken local file falls back to the network.
      const r = await window.api.resolveAudio(id, {
        fresh: true,
        skipOffline: oldSrc.startsWith('media://')
      })
      if (!isCurrent(gen)) return
      endRequest(gen)
      if (!playing || playing.id !== id || activeAudioKey !== key) return
      playing = { ...playing, streamUrl: r.streamUrl, format: r.format, expiresAt: r.expiresAt ?? null }
      const sameUrl = srcOf(key) === r.streamUrl
      if (!sameUrl) setSrc(key, r.streamUrl)
      await tick()
      if (sameUrl) {
        loadToken[key]++
        el.load()
      }
      onceReady(el, key, () => {
        if (pos > 0 && Number.isFinite(el.duration)) {
          try {
            el.currentTime = Math.max(0, Math.min(pos, el.duration - 1))
            currentTime = el.currentTime
          } catch {
            // ignore — some streams reject seek before fully ready
          }
        }
      })
      // A pause pressed while the resolve ran is honoured.
      if (wantPlay && playIntent) safePlay(el)
    } catch (e) {
      if (!isCurrent(gen)) return
      endRequest(gen)
      console.warn('[audio] recover failed', e)
      if (deferUntilOnline('recover failed')) return
      giveUpOnActive(e)
    }
  }

  // ---- crossfade helpers -------------------------------------------------

  // Load a stream URL onto whichever audio is currently active, with
  // full gain. Silences and clears the inactive one. Used by hard
  // switches — instant load, no fade.
  function loadOnActive(streamUrl: string): void {
    if (activeAudioKey === 'a') {
      setSrc('a', streamUrl)
      setSrc('b', '')
      gainA = 1
      gainB = 0
    } else {
      setSrc('b', streamUrl)
      setSrc('a', '')
      gainB = 1
      gainA = 0
    }
  }

  // Tear down any in-progress crossfade. After this, the currently-
  // active audio holds the canonical track at full gain; the other one
  // is silenced + cleared. The latch is kept while only a crossfade
  // resolve is pending (so a failed one isn't retried every timeupdate);
  // a fade that already ran belonged to the previous track.
  function cancelCrossfade(): void {
    if (crossfadeRaf != null) {
      cancelAnimationFrame(crossfadeRaf)
      crossfadeRaf = null
    }
    if (crossfadeActive) crossfadeTriggered = false
    crossfadeActive = false
    // Pause + clear whichever audio is currently inactive (during a
    // fade that's whichever one was the OLD outgoing track).
    if (activeAudioKey === 'a') {
      audioElB?.pause()
      setSrc('b', '')
      gainB = 0
      gainA = 1
    } else {
      audioElA?.pause()
      setSrc('a', '')
      gainA = 0
      gainB = 1
    }
  }

  // Called from onAudioElementTimeUpdate on the ACTIVE audio. Decides
  // whether the current track is close enough to its end to start
  // overlapping the next one. Bails when crossfade is disabled, already
  // triggered, repeat-one (which restarts the same track), while paused or
  // seeking, while another request is in flight, or without play intent.
  function maybeStartCrossfade(): void {
    if (crossfadeDuration <= 0) return
    if (crossfadeTriggered) return
    if (repeatMode === 'one') return
    if (!playing || pending || seeking || !playIntent) return
    const a = audioEl
    if (!a || a.paused) return
    const dur = a.duration
    if (!Number.isFinite(dur) || dur <= 0) return
    const remaining = dur - a.currentTime
    if (!Number.isFinite(remaining)) return
    // Outside the fade window — wait.
    if (remaining > crossfadeDuration) return
    // Already past the end — let the natural ended handler take over.
    if (remaining < 0.05) return
    void startCrossfade()
  }

  async function startCrossfade(): Promise<void> {
    if (crossfadeTriggered) return
    // Latched until the next commit or the fade's end: no candidate (or a
    // failed resolve) is not retried on every timeupdate.
    crossfadeTriggered = true
    const pick = computeNextPick()
    // No next track (yet): a tail fetch landing in the window releases
    // the latch (see maybeFetchTail).
    crossfadeNoPick = !pick
    if (!pick || !playing) return
    const track = pick.track
    const cursorAtPick = pick.source === 'queue' ? playing.cursor : pick.cursor
    const context = playingContext()
    const listAtPick = playing.sourceList
    const gen = beginRequest('crossfade', track.id)
    try {
      const r = await window.api.resolveAudio(track.id, { fresh: failedKeys.has(rowKeyOf(track)) })
      // A click or a recovery took over; the URL stays in main's cache.
      if (!isCurrent(gen)) return
      // The trigger is checked again: a pause, a seek back or repeat-one
      // during the resolve cancels the fade (the latch is released so a
      // later timeupdate can trigger it again). A track that already ended
      // still advances.
      const a = audioEl
      const remaining = a ? a.duration - a.currentTime : NaN
      const stillDue =
        !!a?.ended ||
        (!!a &&
          playIntent &&
          !a.paused &&
          !seeking &&
          Number.isFinite(remaining) &&
          remaining <= crossfadeDuration + 1)
      // A fade into the similar tracks after the setting was turned off
      // doesn't start either.
      if (repeatMode === 'one' || !stillDue || (pick.source === 'tail' && !autoContinue)) {
        endRequest(gen)
        crossfadeTriggered = false
        return
      }
      // A queued pick leaves the queue now, if the user hasn't removed it
      // meanwhile (then it still plays: it was already chosen).
      if (pick.source === 'queue') consumeQueued(track)
      const list = playing?.sourceList ?? listAtPick
      await commitTrack(
        gen,
        track,
        r,
        { sourceList: list, context, cursor: rebaseCursor(list, cursorAtPick) },
        'fade',
        'crossfade'
      )
    } catch (e) {
      // A queued track that fails is gone from the queue, as in playPick.
      if (pick.source === 'queue' && isCurrent(gen)) consumeQueued(track)
      onRequestFailed(gen, 'crossfade', track, listAtPick, context, cursorAtPick, e)
    }
  }

  function runFadeAnimation(fadingKey: 'a' | 'b', newKey: 'a' | 'b'): void {
    crossfadeActive = true
    const start = performance.now()
    const durMs = Math.max(100, crossfadeDuration * 1000)
    const step = (): void => {
      if (!crossfadeActive) return
      const elapsed = performance.now() - start
      const t = Math.max(0, Math.min(1, elapsed / durMs))
      // Linear amplitude ramp — perceptually close enough to equal-
      // power for typical music crossfade, and dead simple.
      const fadingGain = 1 - t
      const newGain = t
      if (fadingKey === 'a') gainA = fadingGain
      else gainB = fadingGain
      if (newKey === 'a') gainA = newGain
      else gainB = newGain
      if (t < 1) {
        crossfadeRaf = requestAnimationFrame(step)
      } else {
        finishCrossfade(fadingKey, newKey)
      }
    }
    crossfadeRaf = requestAnimationFrame(step)
  }

  function finishCrossfade(fadingKey: 'a' | 'b', newKey: 'a' | 'b'): void {
    // Called from the rAF step or from an `ended` / `error` handler; in the
    // latter case a frame may still be scheduled.
    if (crossfadeRaf != null) cancelAnimationFrame(crossfadeRaf)
    crossfadeRaf = null
    crossfadeActive = false
    crossfadeTriggered = false
    if (fadingKey === 'a') {
      audioElA?.pause()
      setSrc('a', '')
      gainA = 0
    } else {
      audioElB?.pause()
      setSrc('b', '')
      gainB = 0
    }
    if (newKey === 'a') gainA = 1
    else gainB = 1
    // The incoming track already ended during the fade: its `ended` event
    // was swallowed while the fade ran, and no more timeupdates arrive, so
    // advance from here or playback stops silently.
    if (newKey === activeAudioKey && audioOf(newKey)?.ended) onAudioEnded()
  }

  // Is a track from the currently-open playlist what's playing? Drives
  // the play-button icon in the playlist header (play vs pause).
  const isPlayingFromOpenPlaylist = $derived(
    playing != null && openPlaylistId != null && playing.sourceListId === openPlaylistId
  )

  // Total duration of the currently-open playlist's tracks. Returned in
  // seconds; the renderer composes a localised string via
  // formatTotalDuration() before display. Zero when the playlist has no
  // duration info (e.g. the Downloaded virtual playlist whose manifest
  // doesn't store track durations).
  const playlistTotalSeconds = $derived(
    playlistView == null
      ? 0
      : playlistView.tracks.reduce((sum, t) => sum + parseDuration(t.duration), 0)
  )

  // Liked state of the currently-playing track, derived from whatever
  // list it was launched from. setTrackLikedEverywhere keeps that list
  // in sync after toggle, so this stays accurate without us having to
  // store `liked` on `playing` itself.
  const playingLiked = $derived(
    playing == null
      ? false
      : isLiked({
          id: playing.id,
          liked:
            playingListLikesGen === likesGen
              ? playing.sourceList?.find((t) => t.id === playing!.id)?.liked
              : undefined
        })
  )

  // Player-bar heart toggle. Synthesizes a minimal SearchResult so
  // toggleTrackLike's optimistic update path can run against `playing`.
  async function togglePlayingLikeFromBar(): Promise<void> {
    if (!playing) return
    await toggleTrackLike({
      id: playing.id,
      title: playing.title,
      artist: playing.artist,
      duration: '',
      thumbnail: playing.thumbnail,
      liked: playingLiked
    })
  }

  // Big Play button in the playlist header. If a track from THIS playlist
  // is currently playing → toggle pause/play (so the same button does
  // pause). Otherwise start from track 0 with the playlist as the source
  // list (sticky prev/next will follow it).
  function togglePlaylistPlay(): void {
    if (isPlayingFromOpenPlaylist && audioEl) {
      if (audioEl.paused) resumePlayback()
      else pausePlayback()
      return
    }
    void playPlaylistFromStart()
  }

  async function playPlaylistFromStart(): Promise<void> {
    if (!playlistView || playlistView.tracks.length === 0) return
    const tracks = playlistView.tracks
    // Match YT Music: shuffle ON + Play All → start at a random playable
    // track rather than position 0. Off → first playable as before.
    let track: SearchResult | null = null
    if (shuffleMode) {
      const idx = pickShuffleIndex(tracks, '', undefined, Math.random)
      if (idx >= 0) track = tracks[idx]
    }
    track = track ?? firstPlayable(tracks)
    if (!track) return
    await playTrack(track, tracks, {
      id: openPlaylistId ?? undefined,
      title: playlistView.title
    })
  }

  // ---- streamer bundle (reshuffle / pin / drag) --------------------------

  // After any operation that swaps playlistView.tracks for a new array
  // (reshuffle / drag-reorder / reset-to-default), the player's
  // sourceList still references the OLD array — so prev/next walk the
  // pre-change order. Re-point sourceList at the live array so the
  // very next track click reflects the new arrangement.
  function syncPlayingSourceList(): void {
    if (!playing || !playlistView || !openPlaylistId) return
    if (playing.sourceListId !== openPlaylistId) return
    const list = playlistView.tracks
    const old = playing.sourceList
    playing = { ...playing, sourceList: list, cursor: rebaseCursor(list, playing.cursor) }
    playingListLikesGen = likesGen
    // Skip a link that would close a cycle (A→B then B→A).
    if (old !== playing.sourceList && latestList(playing.sourceList) !== old) listSuccessor.set(old, playing.sourceList)
    shufflePlan = null
    persistSessionFull()
  }

  // One-shot reshuffle of the current playlist. Pinned rows stay where
  // they are; Fisher-Yates randomises the rest. Saves the new order so
  // the next open shows the same arrangement.
  async function reshuffleCurrentPlaylist(): Promise<void> {
    if (!playlistView || playlistView.tracks.length < 2) return
    const next = reshuffleTracks(playlistView.tracks, playlistPinned)
    playlistView = { ...playlistView, tracks: next }
    syncPlayingSourceList()
    await savePlaylistOverride()
  }

  // Toggle pinned status of a track. Pinned tracks keep their position
  // when the user reshuffles, and get a 📌 indicator on the row.
  async function togglePinTrack(track: SearchResult): Promise<void> {
    const k = rowKey(track)
    const next = new Set(playlistPinned)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    playlistPinned = next
    await savePlaylistOverride()
  }

  function isTrackPinned(track: SearchResult): boolean {
    return playlistPinned.has(rowKey(track))
  }

  // HTML5 drag-and-drop reorder. dataTransfer is required for Chrome
  // to actually fire dragover/drop on the targets; we don't use the
  // payload, the source index lives in dragIndex state.
  function onRowDragStart(e: DragEvent, idx: number): void {
    if (!playlistView) return
    // Radio rows aren't reorderable — the list is ephemeral and
    // savePlaylistOverride would be a no-op anyway.
    if (isRadioId(openPlaylistId)) return
    dragIndex = idx
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', String(idx))
    }
  }
  function onRowDragOver(e: DragEvent, idx: number): void {
    if (dragIndex == null) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    if (dragOverIndex !== idx) dragOverIndex = idx
  }
  async function onRowDrop(e: DragEvent, idx: number): Promise<void> {
    e.preventDefault()
    const from = dragIndex
    dragIndex = null
    dragOverIndex = null
    if (from == null || !playlistView || from === idx) return
    const next = playlistView.tracks.slice()
    const [moved] = next.splice(from, 1)
    // When dragging downwards, the destination index shifts by -1 after
    // the splice — drop ABOVE the hovered row regardless of direction.
    const dest = from < idx ? idx - 1 : idx
    next.splice(dest, 0, moved)
    playlistView = { ...playlistView, tracks: next }
    syncPlayingSourceList()
    await savePlaylistOverride()
  }
  function onRowDragEnd(): void {
    dragIndex = null
    dragOverIndex = null
  }

  // Hover-play on a sidebar pinned playlist: same effect as clicking the
  // pin to navigate AND immediately hitting Play at the top of the
  // resulting view. We materialise the navigation inline (rather than
  // calling navigate() + waiting for applyEntry) so we can await the
  // data load and then chain the play in a single async flow.
  async function playPinnedPlaylist(p: PinnedPlaylist): Promise<void> {
    playlistFallback = { title: p.title, thumbnail: p.thumbnail }
    const current = historyStack[historyIndex]
    if (!current || current.kind !== 'playlist' || current.id !== p.id) {
      historyStack = [...historyStack.slice(0, historyIndex + 1), { kind: 'playlist', id: p.id }]
      historyIndex = historyStack.length - 1
    }
    view = 'playlist'
    // Anything played while the list loads (a click elsewhere) wins.
    const genBefore = userPlayGen
    const ok = await loadPlaylistData(p.id)
    if (!ok || openPlaylistId !== p.id || view !== 'playlist') return
    if (userPlayGen !== genBefore) return
    if (playlistView && playlistView.tracks.length > 0) {
      const first = firstPlayable(playlistView.tracks)
      if (first) {
        await playTrack(first, playlistView.tracks, {
          id: p.id,
          title: p.title
        })
      }
    }
  }
</script>

<svelte:window bind:innerWidth={winWidth} />

<main class:mini={miniMode} class:platform-mac={isMac}>
  {#if !miniMode}
    <!-- The playing cover, blurred, behind the whole window. Keyed on the
         URL so a new cover fades in OVER the old one; the old one stays
         fully opaque until the fade is done (fading both at once would
         let the dark base show through mid-way). |global: the transitions
         must run when the key block swaps, not only when the if toggles. -->
    <div class="cover-backdrop" aria-hidden="true" style:--cover-dim={coverDim}>
      {#key coverUrl}
        {#if coverUrl}
          <img
            class="cover-backdrop-img"
            src={coverUrl}
            alt=""
            in:fade|global={{ duration: prefersReducedMotion.current ? 0 : 700 }}
            out:fade|global={{ delay: prefersReducedMotion.current ? 0 : 700, duration: 1 }}
          />
        {/if}
      {/key}
      <div class="cover-backdrop-shade"></div>
    </div>
  {/if}
  <!-- Custom window controls. Hidden on macOS where the native traffic
       lights (left side, positioned via trafficLightPosition in main)
       cover min/max/close already. Rendered in the window's top-right
       corner: the "Now playing" column when it's open, otherwise the end
       of the top bar (or the connect-screen header). The maximize/restore
       icon swaps based on `windowMaximized`, seeded on mount and re-synced
       via window:maximize-changed so Aero snap / OS gestures stay
       reflected. -->
  {#snippet windowControls()}
      <div class="window-controls">
        <button
          class="win-ctrl"
          onclick={() => void window.api.window.minimize()}
          aria-label={t('window.minimize')}
          title={t('window.minimize')}
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <line x1="5" y1="13" x2="19" y2="13" />
          </svg>
        </button>
        <button
          class="win-ctrl"
          onclick={async () => {
            windowMaximized = await window.api.window.toggleMaximize()
          }}
          aria-label={windowMaximized ? t('window.restore') : t('window.maximize')}
          title={windowMaximized ? t('window.restore') : t('window.maximize')}
        >
          {#if windowMaximized}
            <!-- Restore icon: two overlapping rectangles -->
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
              <rect x="7" y="4" width="13" height="13" rx="1.5" />
              <path d="M4 7v13h13" />
            </svg>
          {:else}
            <!-- Maximize icon: single rounded rectangle -->
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8">
              <rect x="5" y="5" width="14" height="14" rx="1.5" />
            </svg>
          {/if}
        </button>
        <button
          class="win-ctrl close"
          onclick={() => void window.api.window.close()}
          aria-label={t('window.close')}
          title={t('window.close')}
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
  {/snippet}

  <!-- Settings row: title + hint on the left, the control on the right.
       `extra` is an optional second hint line under the first. -->
  {#snippet setRow(title: string, hint: string | null, control: Snippet, extra: string | null = null)}
    <div class="set-row">
      <div class="set-row-text">
        <div class="set-row-title">{title}</div>
        {#if hint}<p class="settings-hint">{hint}</p>{/if}
        {#if extra}<p class="settings-hint">{extra}</p>{/if}
      </div>
      <div class="set-row-ctl">{@render control()}</div>
    </div>
  {/snippet}

  <!-- Account avatar: the channel photo, or the first letter of the name on
       an accent circle when there is no photo or it fails to load. -->
  {#snippet accountAvatar(a: AccountInfo, big: boolean)}
    <span class="acct-avatar" class:big aria-hidden="true">
      {#if a.photo && !failedPhotos.has(a.photo)}
        {@const url = a.photo}
        <img src={url} alt="" referrerpolicy="no-referrer" onerror={() => markPhotoFailed(url)} />
      {:else}
        <span class="acct-initial">{initialOf(a.name)}</span>
      {/if}
    </span>
  {/snippet}
  {#snippet premiumChip(premium: boolean | null)}
    {@const key = premiumChipKey(premium)}
    {#if key}
      <span class="acct-chip" class:premium={premium === true}>{t(key)}</span>
    {/if}
  {/snippet}
  <!-- One account as a pressable row; shared by Settings and the chooser. -->
  {#snippet accountRow(a: AccountInfo, selectedId: string | null)}
    {@const selectable = isSelectable(a)}
    {@const busy = selectable && accountBusyId === a.channelId}
    {@const pressed = selectable && selectedId === a.channelId}
    <button
      class="acct-row"
      class:selected={pressed}
      aria-pressed={pressed}
      aria-busy={busy}
      disabled={!selectable || accountBusyId != null || profileBusyId != null || accountRefreshing || acctView.busy}
      title={busy ? t('account.switching') : undefined}
      onclick={() => void selectAccount(a)}
    >
      {@render accountAvatar(a, false)}
      <span class="acct-row-text">
        <span class="acct-row-name">{a.name}</span>
        {#if !selectable}
          <span class="acct-row-sub">{t('account.noChannel')}</span>
        {:else if isBrand(a)}
          <!-- Brand channel: the kind label tells it apart from its Google account. -->
          <span class="acct-row-sub">
            <span class="acct-row-kind">{t('account.channel')}</span>{#if a.handle}{' · '}{a.handle}{/if}
          </span>
        {:else if a.handle || a.email}
          <!-- Email only stands in when there is no handle to tell rows apart. -->
          <span class="acct-row-sub">{a.handle ?? a.email}</span>
        {/if}
      </span>
      {@render premiumChip(a.premium)}
      <span class="acct-row-mark" aria-hidden="true">
        {#if busy}
          <span class="spinner spinner-inline"></span>
        {:else if selectedId === a.channelId}
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        {/if}
      </span>
    </button>
  {/snippet}
  <!-- Accounts grouped as Google account → its brand channels (indented). -->
  {#snippet accountGroups(groups: AccountGroup[], selectedId: string | null)}
    {#each groups as g (accountKey(g.google))}
      {@render accountRow(g.google, selectedId)}
      {#if g.channels.length > 0}
        <div class="acct-sub-rows">
          {#each g.channels as ch (accountKey(ch))}
            {@render accountRow(ch, selectedId)}
          {/each}
        </div>
      {/if}
    {/each}
  {/snippet}
  <!-- One browser profile as a pressable row; Settings and the chooser. -->
  {#snippet profileRow(p: BrowserProfile, selectedId: string | null)}
    {@const busy = profileBusyId === p.id}
    {@const pressed = selectedId === p.id}
    {@const sub = profileSub(p)}
    <button
      class="acct-row"
      class:selected={pressed}
      aria-pressed={pressed}
      aria-busy={busy}
      disabled={profileBusyId != null || accountBusyId != null || accountRefreshing || profView.busy}
      title={busy ? t('profile.switching') : undefined}
      onclick={() => void selectProfile(p)}
    >
      <span class="acct-avatar prof-avatar" aria-hidden="true">
        <span class="acct-initial">{initialOf(p.name)}</span>
      </span>
      <span class="acct-row-text">
        <span class="acct-row-name">{p.name}</span>
        {#if sub}<span class="acct-row-sub">{sub}</span>{/if}
      </span>
      {#if p.isDefault}<span class="acct-chip">{t('profile.default')}</span>{/if}
      <span class="acct-row-mark" aria-hidden="true">
        {#if busy}
          <span class="spinner spinner-inline"></span>
        {:else if pressed}
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        {/if}
      </span>
    </button>
  {/snippet}

  <!-- On/off switch. A native button, so Space and Enter toggle it. -->
  {#snippet switchBtn(on: boolean, label: string, disabled: boolean, toggle: () => void)}
    <button
      class="switch"
      class:on
      role="switch"
      aria-checked={on}
      aria-label={label}
      {disabled}
      onclick={toggle}
    >
      <span class="switch-knob"></span>
    </button>
  {/snippet}

  <!-- Loading skeletons: grey placeholders in the shape of what's coming
       (rows, shelves, tiles) with a soft shimmer, instead of a lone
       spinner in the corner. Widths vary per row so it doesn't read as a
       barcode. The shimmer stops under prefers-reduced-motion (app.css). -->
  {#snippet skelRows(n: number)}
    <div class="skel-rows" role="status" aria-busy="true">
      <span class="sr-only">{t('common.loading')}</span>
      {#each Array.from({ length: n }) as _, i (i)}
        <div class="skel-row" aria-hidden="true">
          <span class="skel skel-num"></span>
          <span class="skel skel-thumb"></span>
          <span class="skel-lines">
            <span class="skel skel-line" style:width="{42 + ((i * 37) % 38)}%"></span>
            <span class="skel skel-line short" style:width="{22 + ((i * 23) % 26)}%"></span>
          </span>
          <span class="skel skel-time"></span>
        </div>
      {/each}
    </div>
  {/snippet}
  {#snippet skelCards(n: number, row: boolean)}
    <div class={row ? 'shelf-row' : 'grid'} aria-hidden="true">
      {#each Array.from({ length: n }) as _, i (i)}
        <div class="card-tile skel-card">
          <div class="skel tile-thumb"></div>
          <span class="skel skel-line" style:width="{60 + ((i * 29) % 30)}%"></span>
          <span class="skel skel-line short" style:width="{40 + ((i * 17) % 30)}%"></span>
        </div>
      {/each}
    </div>
  {/snippet}
  {#snippet skelShelf()}
    <section class="section shelf">
      <div class="shelf-head"><span class="skel skel-heading"></span></div>
      {@render skelCards(8, true)}
    </section>
  {/snippet}

  <!-- Empty state: centred in what's left of the view below any header. -->
  {#snippet emptyState(icon: string, title: string, text: string | null, actions: EmptyAction[])}
    <div class="empty-state">
      <span class="empty-icon" aria-hidden="true">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d={icon} /></svg>
      </span>
      <h2 class="empty-title">{title}</h2>
      {#if text}
        <p class="empty-text">{text}</p>
      {/if}
      {#if actions.length > 0}
        <div class="empty-actions">
          {#each actions as a (a.label)}
            <button class="empty-btn" class:primary={a.primary} onclick={a.onClick}>{a.label}</button>
          {/each}
        </div>
      {/if}
    </div>
  {/snippet}

  <!-- Up next: the user's queue, then the source list (or a note when
       shuffle / repeat-one make the order unknowable). Shared by the
       Now-playing column and the queue popover. -->
  {#snippet queueRow(r: SearchResult, onPlay: () => void)}
    <button class="q-row" onclick={onPlay} title={r.artist ? `${r.title} — ${r.artist}` : r.title}>
      <span
        class="q-thumb"
        style:background-image={r.thumbnail ? `url("${thumbnailFor(r.id, r.thumbnail)}")` : 'none'}
      ></span>
      <span class="q-meta">
        <span class="q-title">{r.title}</span>
        <span class="q-artist">{r.artist}</span>
      </span>
      <span class="q-time">{r.duration}</span>
    </button>
  {/snippet}
  {#snippet upNextList()}
    {#if upNext.queued.length > 0}
      <div class="q-label">{t('np.queued')}</div>
      {#each upNext.queued as r, i (i + ':' + r.id)}
        {@render queueRow(r, () => playQueuedAt(i))}
      {/each}
    {/if}
    <div class="q-label">{t('np.queue')}</div>
    {#if upNext.mode === 'shuffle'}
      <p class="q-note">
        {playing?.sourceListTitle
          ? t('np.queueShuffle', { title: playing.sourceListTitle })
          : t('np.queueShuffleNoTitle')}
      </p>
    {:else if upNext.mode === 'repeatOne'}
      <p class="q-note">{t('np.queueRepeatOne')}</p>
    {:else if upNext.next.length > 0}
      {#each upNext.next as u, i (i + ':' + u.track.id)}
        {@render queueRow(u.track, () => playFromUpNext(u.track, u.index))}
      {/each}
    {:else if upNext.similar.length === 0}
      <p class="q-note">{upNext.similarSoon ? t('np.queueSimilarSoon') : t('np.queueEnd')}</p>
    {/if}
    {#if upNext.similar.length > 0}
      <div class="q-label q-label-similar">
        <span>{t('np.similar')}</span>
        {#if !upNext.inTail}<span class="q-chip">{t('np.similarAfterList')}</span>{/if}
      </div>
      {#each upNext.similar as u, i (i + ':' + u.track.id)}
        {@render queueRow(u.track, () => playFromUpNext(u.track, u.index, true))}
      {/each}
      <p class="q-note q-note-similar">{t('np.similarHint')}</p>
    {/if}
  {/snippet}

  {#if !miniMode}
    {#if !connectedBrowser}
      <header>
        <img class="wordmark" src={wordmark} alt="eCoda" />
        {#if !isMac}{@render windowControls()}{/if}
      </header>
    {/if}

  {#if !connectedBrowser}
    <section class="card">
      <h2>{t('connect.title')}</h2>
      <p class="hint">{t('connect.hint')}</p>
      {#if browsers.length > 0}
        <div class="browsers">
          {#each browsers as b (b.id)}
            <button onclick={() => connect(b)} disabled={connecting !== null}>
              {connecting === b.id ? t('connect.checking', { browser: b.name }) : b.name}
            </button>
          {/each}
        </div>
        <!-- Safari on macOS reads its cookies from the app sandbox, which
             requires Full Disk Access for eCoda. Without that, yt-dlp
             gets a permission error and the "no login found" message
             would be misleading. Show a hint while Safari is in the
             list so users know what to do BEFORE picking it. -->
        {#if isMac && browsers.some((b) => b.id === 'safari')}
          <p class="hint" style:margin-top="0.6rem">{t('connect.safariFda')}</p>
        {/if}
      {:else}
        <p class="status">{t('connect.noBrowsers')}</p>
      {/if}
      {#if connectError}
        <p class="status error">{connectError}</p>
        <button class="ghost" onclick={() => window.api.auth.openYouTube()}>
          {t('connect.openYouTube')}
        </button>
      {/if}
    </section>
  {:else}
    <div class="layout">
      <aside class="sidebar">
        <div class="sidebar-brand">
          <img class="wordmark" src={wordmark} alt="eCoda" />
        </div>
        <nav class="side-nav" aria-label={t('nav.sections')}>
          <button
            class="nav"
            class:active={view === 'home'}
            aria-current={view === 'home' ? 'page' : undefined}
            onclick={() => navigate({ kind: 'home' })}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z" /></svg>
            {t('nav.home')}
          </button>
          <button
            class="nav"
            class:active={view === 'library'}
            aria-current={view === 'library' ? 'page' : undefined}
            onclick={openLibrary}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 4v16M10 4v16M15 4l5 16" /></svg>
            {t('nav.library')}
          </button>
          <button
            class="nav"
            class:active={view === 'playlist' && isDownloadedId(openPlaylistId)}
            aria-current={view === 'playlist' && isDownloadedId(openPlaylistId) ? 'page' : undefined}
            onclick={() => navigate({ kind: 'playlist', id: DOWNLOADED_ID })}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14" /></svg>
            {t('nav.downloaded')}
          </button>
        </nav>

        {#if pinnedPlaylists.length > 0}
          <div class="side-group">
          <div class="side-label">{t('nav.pinned')}</div>
          <div class="pin-list">
            {#each pinnedPlaylists as p (p.id)}
              <button
                class="pin-row"
                class:active={view === 'playlist' && openPlaylistId === p.id}
                aria-current={view === 'playlist' && openPlaylistId === p.id ? 'page' : undefined}
                title={p.title}
                onclick={() =>
                  openPlaylist(p.id, { fallbackTitle: p.title, fallbackThumbnail: p.thumbnail })}
              >
                <!-- Liked Music always gets our own gradient + heart: YouTube's
                     remote cover for it sometimes failed to load as a CSS
                     background (no retry) and left an empty square. -->
                <div
                  class="pin-thumb"
                  class:liked-thumb={isLikedMusicId(p.id)}
                  style:background-image={p.thumbnail && !isLikedMusicId(p.id) ? `url("${p.thumbnail}")` : 'none'}
                >
                  {#if isLikedMusicId(p.id)}
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
                      <path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" />
                    </svg>
                  {/if}
                </div>
                <span class="pin-title">
                  {isLikedMusicId(p.id) ? t('liked.music') : p.title}
                </span>
                <span
                  class="pin-play"
                  role="button"
                  tabindex="0"
                  aria-label={t('player.play')}
                  title={t('player.play')}
                  onclick={(e) => {
                    e.stopPropagation()
                    void playPinnedPlaylist(p)
                  }}
                  onkeydown={(e) => {
                    if (activatesSpan(e.key, focusFromPointer)) {
                      e.preventDefault()
                      e.stopPropagation()
                      void playPinnedPlaylist(p)
                    }
                  }}
                >
                  <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                </span>
              </button>
            {/each}
          </div>
          </div>
        {/if}

        <div class="nav-spacer"></div>
        <button
          class="nav"
          class:active={view === 'settings'}
          aria-current={view === 'settings' ? 'page' : undefined}
          onclick={() => openSettings()}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" /><circle cx="15" cy="6" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="17" cy="18" r="2" /></svg>
          {t('nav.settings')}
          {#if updDot}
            <span class="upd-dot" role="img" aria-label={t('settings.update.dot')}></span>
          {/if}
        </button>
      </aside>

      <div class="center">
        <div class="topbar">
            <div class="history-nav">
              <button
                class="hist"
                onclick={goBack}
                disabled={!canBack}
                aria-label={t('nav.back')}
                title={t('nav.back')}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
              </button>
              <button
                class="hist"
                onclick={goForward}
                disabled={!canForward}
                aria-label={t('nav.forward')}
                title={t('nav.forward')}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
              </button>
            </div>
          <label class="top-search">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <input
              type="search"
              bind:this={topSearchEl}
              bind:value={query}
              placeholder={t('search.placeholder')}
              aria-label={t('nav.search')}
              onkeydown={(e) => e.key === 'Enter' && doSearch()}
            />
          </label>
          {#if !npVisible && !isMac}{@render windowControls()}{/if}
        </div>

      <section class="view-wrap" tabindex="-1" data-focus-fallback>
        {#if view === 'home'}
          <!-- Pinned playlists + Downloaded as wide tiles: the places the
               user actually returns to, one click from the start page.
               Always shown, also offline and when YouTube sent nothing. -->
          <section class="section">
            <h3>{t('nav.pinned')}</h3>
            <div class="pin-tiles">
              {#each pinnedPlaylists as p (p.id)}
                <button
                  class="pin-tile"
                  onclick={() =>
                    openPlaylist(p.id, { fallbackTitle: p.title, fallbackThumbnail: p.thumbnail })}
                >
                  <span
                    class="pin-tile-cover"
                    class:liked-thumb={isLikedMusicId(p.id)}
                    style:background-image={p.thumbnail && !isLikedMusicId(p.id) ? `url("${p.thumbnail}")` : 'none'}
                  >
                    {#if isLikedMusicId(p.id)}
                      <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">
                        <path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" />
                      </svg>
                    {/if}
                  </span>
                  <span class="pin-tile-title">{isLikedMusicId(p.id) ? t('liked.music') : p.title}</span>
                </button>
              {/each}
              <button
                class="pin-tile"
                onclick={() => navigate({ kind: 'playlist', id: DOWNLOADED_ID })}
              >
                <span class="pin-tile-cover downloaded">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14" />
                  </svg>
                </span>
                <span class="pin-tile-text">
                  <span class="pin-tile-title">{t('nav.downloaded')}</span>
                  <span class="pin-tile-sub">{t('home.downloadedSub')}</span>
                </span>
              </button>
            </div>
          </section>
          <!-- Only the shelves area switches between loading, offline, error
               and the shelves; the tiles above stay usable throughout. -->
          {#if homeLoading || (homeSections === null && !homeError)}
            <div class="skel-page" role="status" aria-busy="true">
              <span class="sr-only">{t('home.loading')}</span>
              <div aria-hidden="true">
                {@render skelShelf()}
                {@render skelShelf()}
              </div>
            </div>
          {:else if homeError?.kind === 'offline'}
            {@render emptyState(EMPTY_ICONS.offline, t('home.offline'), t('home.offlineText'), [
              { label: t('empty.openDownloaded'), onClick: openDownloaded, primary: true },
              { label: t('home.retry'), onClick: () => void loadHome({ force: true }) }
            ])}
          {:else if homeError}
            <p class="status error" role="alert">{errText(homeError)}</p>
            <div class="status-actions">
              <button class="empty-btn primary" onclick={() => void loadHome({ force: true })}>
                {t('home.retry')}
              </button>
              <button class="empty-btn" onclick={openDownloaded}>{t('empty.openDownloaded')}</button>
            </div>
          {:else if homeSections && homeSections.length > 0}
          <!-- Keyed by index: two shelves may share a title (or have none). -->
          {#each homeSections as section, si (si + ':' + section.title)}
            <section class="section shelf">
              <div class="shelf-head">
                <h3>{section.title}</h3>
                <div class="shelf-nav">
                  <button
                    class="shelf-arrow prev"
                    onclick={(e) => scrollShelf(e, -1)}
                    aria-label={t('shelf.prev')}
                    title={t('shelf.prev')}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
                  </button>
                  <button
                    class="shelf-arrow next"
                    onclick={(e) => scrollShelf(e, 1)}
                    aria-label={t('shelf.next')}
                    title={t('shelf.next')}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
                  </button>
                </div>
              </div>
              <div class="shelf-row" use:shelfOverflow>
                {#each section.items as item, ii (ii + ':' + item.id)}
                  <button class="card-tile" onclick={() => openCard(item)} title={item.title}>
                    <div
                      class="tile-thumb"
                      style:background-image={item.thumbnail
                        ? `url("${item.thumbnail}")`
                        : 'none'}
                    ></div>
                    <div class="tile-title">{item.title}</div>
                    <div class="tile-subtitle">{item.subtitle}</div>
                  </button>
                {/each}
              </div>
            </section>
          {/each}
          {:else}
            {@render emptyState(EMPTY_ICONS.home, t('home.empty'), t('home.emptyText'), [
              { label: t('common.refresh'), onClick: () => void loadHome({ force: true }), primary: true }
            ])}
          {/if}
        {:else if view === 'search'}
          {#if !searched && !searching && !searchError}
            <p class="status">{t('search.hint')}</p>
          {/if}
          {#if searching}
            {@render skelRows(8)}
          {/if}
          {#if searchError}
            <p class="status error" role="alert">{errText(searchError)}</p>
          {/if}
          {#if searched && !searching && searchResults.length === 0 && !searchError}
            {@render emptyState(EMPTY_ICONS.search, t('search.empty'), t('search.emptyText', { query: searchedQuery }), [
              { label: t('search.clear'), onClick: clearSearch, primary: true }
            ])}
          {/if}
          {#if searchResults.length > 0}
            <h3 class="results-title">{t('search.resultsFor', { query: searchedQuery })}</h3>
            <ul class="track-list">
              {#each searchResults as r, i (i + ':' + r.id)}
                <li class="track-li">
                  <button
                    class="track-row"
                    class:current={playing?.id === r.id}
                    onclick={() => playTrack(r, searchResults)}
                    oncontextmenu={(e) => openCtxMenu(e, r, searchResults)}
                  >
                    <span class="row-num" aria-hidden="true">
                      {#if playing?.id === r.id}
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z" /></svg>
                      {:else}
                        {i + 1}
                      {/if}
                    </span>
                    <div
                      class="thumb"
                      class:resolving={resolvingId === r.id}
                      style:background-image={r.thumbnail ? `url("${r.thumbnail}")` : 'none'}
                    >
                      {#if resolvingId === r.id}
                        <span class="thumb-spinner" aria-hidden="true"></span>
                      {/if}
                    </div>
                    <div class="meta">
                      <div class="title">{r.title}</div>
                      <div class="artist">
                        {#if r.artistId}
                          <span
                            class="artist-link"
                            role="link"
                            tabindex="0"
                            onclick={(e) => {
                              e.stopPropagation()
                              openArtist(r.artistId!)
                            }}
                            onkeydown={(e) => {
                              if (activatesSpan(e.key, focusFromPointer)) {
                                e.preventDefault()
                                openArtist(r.artistId!)
                              }
                            }}>{r.artist}</span>
                        {:else}
                          {r.artist}
                        {/if}
                      </div>
                    </div>
                  </button>
                  <button
                    class="like-btn"
                    class:liked={isLiked(r)}
                    onclick={() => void toggleTrackLike(r)}
                    aria-label={isLiked(r) ? t('like.remove') : t('like.add')}
                    title={isLiked(r) ? t('like.remove') : t('like.add')}
                  >
                    <svg viewBox="0 0 24 24" width="18" height="18" fill={isLiked(r) ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" />
                    </svg>
                  </button>
                  <div class="duration">{r.duration}</div>
                </li>
              {/each}
            </ul>
          {/if}
        {:else if view === 'playlist'}
          {#if playlistView}
            <div class="playlist-header">
              <div
                class="playlist-cover"
                style:background-image={playlistView.thumbnail
                  ? `url("${playlistView.thumbnail}")`
                  : 'none'}
              ></div>
              <div class="playlist-info">
                <div class="playlist-title">
                  {#if isDownloadedId(openPlaylistId)}
                    {t('downloaded.title')}
                  {:else if isLikedMusicId(openPlaylistId)}
                    {t('liked.music')}
                  {:else}
                    {playlistView.title || t('playlist.untitled')}
                  {/if}
                </div>
                <div class="playlist-subtitle">
                  {#if isDownloadedId(openPlaylistId)}
                    {t('downloaded.subtitle')}
                  {:else if isRadioId(openPlaylistId)}
                    {t('radio.subtitle')}
                  {:else if playlistView.isAlbum && playlistView.artistName}
                    <!-- Album-specific layout: "Album · Artist (link)
                         · 2024". Falls through to the YT-provided full
                         subtitle when the artist info isn't extractable. -->
                    {t('album.label')}
                    {#if playlistView.artistId}
                      ·
                      <span
                        class="artist-link"
                        role="link"
                        tabindex="0"
                        onclick={() => openArtist(playlistView!.artistId!)}
                        onkeydown={(e) => {
                          if (activatesSpan(e.key, focusFromPointer)) {
                            e.preventDefault()
                            openArtist(playlistView!.artistId!)
                          }
                        }}>{playlistView.artistName}</span>
                    {:else}
                      · {playlistView.artistName}
                    {/if}
                    {#if playlistView.year}
                      · {playlistView.year}
                    {/if}
                  {:else}
                    {playlistView.subtitle}
                  {/if}
                </div>
                {#if !playlistLoading}
                  <div class="playlist-count">
                    {tc('count.tracks', playlistView.tracks.length)}
                    {#if playlistTotalSeconds > 0}
                      · {formatTotalDuration(playlistTotalSeconds, lang)}
                    {/if}
                  </div>
                  {#if playlistView.tracks.length > 0}
                    <div class="playlist-actions">
                      <!-- Big Play button: plays the playlist from track 0
                           when nothing from it is currently active, or
                           toggles pause/play when we're listening to it. -->
                      <button
                        class="play-big"
                        onclick={togglePlaylistPlay}
                        aria-label={isPlayingFromOpenPlaylist && isPlaying
                          ? t('player.pause')
                          : t('player.play')}
                        title={isPlayingFromOpenPlaylist && isPlaying
                          ? t('player.pause')
                          : t('player.play')}
                      >
                        {#if isPlayingFromOpenPlaylist && isPlaying}
                          <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor">
                            <path d="M6 5h4v14H6z" />
                            <path d="M14 5h4v14h-4z" />
                          </svg>
                        {:else}
                          <!-- Play triangle nudged 2px right to centre it
                               optically in the circle (the geometric
                               centroid of a rightward triangle sits left
                               of the bounding box centre). -->
                          <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor">
                            <path d="M9 5v14l11-7z" />
                          </svg>
                        {/if}
                      </button>

                      <!-- Reshuffle: one-shot Fisher-Yates of non-pinned
                           rows. Different from the player-bar's continuous
                           shuffle: this PERMANENTLY reorders the saved
                           order; each click is a new arrangement. Pinned
                           rows stay in their positions. Hidden on the
                           radio view — radio is ephemeral, no override
                           to persist. -->
                      {#if playlistView.tracks.length > 1 && !isRadioId(openPlaylistId)}
                        <button
                          class="dl-icon-btn"
                          onclick={reshuffleCurrentPlaylist}
                          aria-label={t('playlist.reshuffle')}
                          title={t('playlist.reshuffle')}
                        >
                          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                            <path d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/>
                          </svg>
                        </button>
                      {/if}

                      <!-- Reset to default order — only when there's a
                           saved override. Drops the override entirely
                           (pins + custom order both gone) and reloads
                           the playlist in YT's natural sequence. Guarded
                           by a confirm dialog so an accidental click
                           doesn't wipe a stream prep that took an hour. -->
                      {#if hasPlaylistOverride}
                        <button
                          class="dl-icon-btn"
                          onclick={resetPlaylistOrder}
                          aria-label={t('playlist.resetOrder')}
                          title={t('playlist.resetOrder')}
                        >
                          <!-- restart_alt: circular arrow with start mark -->
                          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                            <path d="M12 5V2L8 6l4 4V7c3.31 0 6 2.69 6 6 0 2.97-2.17 5.43-5 5.91v2.02c3.95-.49 7-3.85 7-7.93 0-4.42-3.58-8-8-8zm-6 8c0-1.65.67-3.15 1.76-4.24L6.34 7.34A7.94 7.94 0 0 0 4 13c0 4.08 3.05 7.44 7 7.93v-2.02c-2.83-.48-5-2.94-5-5.91z"/>
                          </svg>
                        </button>
                      {/if}

                      <!-- Compact download chip: arrow + small N badge when
                           there are tracks left to fetch, ✓ when everything
                           is on disk. Hidden on Downloaded view because by
                           definition everything is already cached there. -->
                      {#if !isDownloadedId(openPlaylistId) && !isRadioId(openPlaylistId)}
                        {#if bulkCancelling}
                          <!-- Cancel pressed: disabled until the old batch
                               has really stopped, so a second click can't
                               start a batch next to it. -->
                          <button
                            class="dl-icon-btn busy"
                            disabled
                            aria-label={t('downloads.cancellingBulk')}
                            title={t('downloads.cancellingBulk')}
                          >
                            <span class="busy-content">
                              <span class="spinner spinner-inline"></span>
                            </span>
                          </button>
                        {:else if bulkProgress && bulkProgress.playlistId === openPlaylistId}
                          <!-- During a bulk download, the chip is clickable
                               and cancels the rest of the batch. Hover
                               swaps the spinner+count for a big ✕ so the
                               cancel affordance is visible. -->
                          <button
                            class="dl-icon-btn busy cancelable"
                            onclick={cancelBulkDownload}
                            aria-label={t('downloads.cancelBulk')}
                            title={t('downloads.cancelBulk')}
                          >
                            <span class="busy-content">
                              <span class="spinner spinner-inline"></span>
                              <span class="dl-count">{bulkProgress.done}/{bulkProgress.total}</span>
                            </span>
                            <span class="cancel-x" aria-hidden="true">✕</span>
                          </button>
                        {:else}
                          <!-- Unavailable rows can't be downloaded and a video
                               listed twice downloads once: neither counts. -->
                          {@const pendingCount = pendingDownloads(playlistView.tracks, downloadedIds).length}
                          {#if pendingCount > 0}
                            <!-- Another playlist's batch is running: one at
                                 a time. -->
                            <button
                              class="dl-icon-btn"
                              onclick={downloadCurrentPlaylist}
                              disabled={bulkBusy}
                              aria-label={bulkBusy ? t('downloads.otherBulk') : t('playlist.download.bulk', { n: pendingCount })}
                              title={bulkBusy ? t('downloads.otherBulk') : t('playlist.download.bulk', { n: pendingCount })}
                            >
                              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                                <path d="M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z" />
                              </svg>
                              <span class="dl-count">{pendingCount}</span>
                            </button>
                          {:else}
                            <button
                              class="dl-icon-btn done"
                              aria-label={t('playlist.download.allSaved')}
                              title={t('playlist.download.allSaved')}
                              disabled
                            >
                              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                                <path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
                              </svg>
                            </button>
                          {/if}
                        {/if}
                      {/if}

                      {#if !isLikedMusicId(openPlaylistId) && !isDownloadedId(openPlaylistId) && !isRadioId(openPlaylistId)}
                        <button
                          class="pin-toggle"
                          class:pinned={isPinned(openPlaylistId)}
                          onclick={togglePinCurrent}
                          title={isPinned(openPlaylistId)
                            ? t('playlist.pinTitle.remove')
                            : t('playlist.pinTitle.add')}
                        >
                          {#if isPinned(openPlaylistId)}
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                              <path d="M16 9V4l1-1V1H7v2l1 1v5l-2 2v2h5v7l1 1 1-1v-7h5v-2l-2-2z" />
                            </svg>
                            {t('playlist.pinned')}
                          {:else}
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                              <path d="M14 4v5l2 2v2h-5v7l-1 1-1-1v-7H4v-2l2-2V4H4V2h14v2h-2zm-2 0H8v5l-2 2h10l-2-2V4z"/>
                            </svg>
                            {t('playlist.pin')}
                          {/if}
                        </button>
                      {/if}
                    </div>

                    {#if bulkResult && bulkResult.playlistId === openPlaylistId}
                      <div class="bulk-result" class:has-fail={bulkResult.failed.length > 0}>
                        <div class="bulk-result-line">
                          {t('downloads.summary.ok', {
                            ok: bulkResult.ok,
                            total: bulkResult.total
                          })}
                          {#if bulkResult.failed.length > 0}
                            · {t('downloads.summary.failed', { n: bulkResult.failed.length })}
                          {/if}
                        </div>
                        <div class="bulk-result-actions">
                          {#if bulkResult.failed.length > 0}
                            <button class="dl-bulk retry" onclick={retryFailedDownloads}>
                              {t('downloads.summary.retry')}
                            </button>
                          {/if}
                          <button class="dl-bulk dismiss" onclick={() => (bulkResult = null)}>
                            {t('downloads.summary.dismiss')}
                          </button>
                        </div>
                      </div>
                    {/if}
                    {#if playlistPartial}
                      {@const partialId = openPlaylistId}
                      <div class="bulk-result has-fail" role="status">
                        <div class="bulk-result-line">{t('playlist.partial')}</div>
                        <div class="bulk-result-actions">
                          <button
                            class="dl-bulk retry"
                            onclick={() => {
                              // The full list replaces the partial one under
                              // the player too.
                              // The partial rows stay on screen while it reloads.
                              if (partialId) void loadPlaylistData(partialId, { keepView: true }).then((ok) => {
                                if (ok) syncPlayingSourceList()
                              })
                            }}
                          >
                            {t('err.retry')}
                          </button>
                        </div>
                      </div>
                    {/if}
                  {/if}
                {/if}
              </div>
            </div>
          {/if}
          {#if playlistLoading && !(playlistView && playlistView.tracks.length > 0)}
            {@render skelRows(10)}
          {:else if playlistLoading}
            <div class="spinner"></div>
          {/if}
          <!-- A failed load (radio included) shows the real reason with
               Retry; the empty states below are only for a load that
               succeeded with no tracks. -->
          {#if playlistError}
            <p class="status error" role="alert">{errText(playlistError)}</p>
            {#if openPlaylistId}
              {@const retryId = openPlaylistId}
              <button
                onclick={() =>
                  void loadPlaylistData(retryId, {
                    autoplay: isRadioId(retryId) && radioRetryAutoplay(lastRadioLoad, retryId, userPlayGen)
                  })}>{t('err.retry')}</button
              >
            {/if}
          {/if}
          {#if !playlistLoading && !playlistError && playlistView && playlistView.tracks.length === 0}
            {#if isDownloadedId(openPlaylistId)}
              {@render emptyState(EMPTY_ICONS.download, t('downloaded.empty'), t('downloaded.emptyText'), [
                { label: t('empty.openLibrary'), onClick: openLibrary, primary: true }
              ])}
            {:else if isLikedMusicId(openPlaylistId)}
              {@render emptyState(EMPTY_ICONS.heart, t('empty.liked'), t('empty.likedText'), [
                { label: t('empty.openHome'), onClick: () => navigate({ kind: 'home' }), primary: true }
              ])}
            {:else if isRadioId(openPlaylistId)}
              {@const radioId = openPlaylistId}
              {@render emptyState(EMPTY_ICONS.radio, t('empty.radio'), t('empty.radioText'), [
                { label: t('home.retry'), onClick: () => { if (radioId) void loadPlaylistData(radioId, { autoplay: radioRetryAutoplay(lastRadioLoad, radioId, userPlayGen) }) }, primary: true }
              ])}
            {:else}
              {@const kind = playlistEmptyKind(openPlaylistId, playlistView)}
              {#if kind === 'editable'}
                {@render emptyState(EMPTY_ICONS.playlist, t('empty.playlist'), t('empty.playlistText'), [
                  { label: t('empty.findTracks'), onClick: focusSearch, primary: true }
                ])}
              {:else if kind === 'album'}
                {@render emptyState(EMPTY_ICONS.playlist, t('empty.album'), null, [])}
              {:else}
                <!-- Playlists of other users, or editability not known yet:
                     same heading, no add hint, no action. -->
                {@render emptyState(EMPTY_ICONS.playlist, t('empty.playlist'), null, [])}
              {/if}
            {/if}
          {/if}
          {#if playlistView && playlistView.tracks.length > 0}
            <div class="track-head" aria-hidden="true">
              <span class="row-num">#</span>
              <span class="th-thumb"></span>
              <span class="th-meta">
                <span>{t('tracks.title')}</span>
                <span class="th-artist">{t('tracks.artist')}</span>
              </span>
              <span class="th-like"></span>
              <span class="duration">{t('tracks.time')}</span>
              <span class="th-dl"></span>
            </div>
            <ul class="track-list">
              <!-- Key by index+id rather than r.id alone — a playlist
                   can legitimately contain the same videoId twice (user
                   added a track to the playlist twice), and Svelte 5
                   throws on duplicate keys. -->
              {#each playlistView.tracks as r, idx (`${idx}-${r.id}`)}
                <li
                  class="track-li"
                  class:unavailable={r.unavailable}
                  class:pinned={isTrackPinned(r)}
                  class:dragging={dragIndex === idx}
                  class:drag-over={dragOverIndex === idx && dragIndex !== idx}
                  draggable={true}
                  ondragstart={(e) => onRowDragStart(e, idx)}
                  ondragover={(e) => onRowDragOver(e, idx)}
                  ondrop={(e) => onRowDrop(e, idx)}
                  ondragend={onRowDragEnd}
                  animate:flip={{ duration: motion(240), easing: quintOut }}
                >
                  <!-- Unavailable rows are aria-disabled, not disabled: a
                       disabled button gets no contextmenu event, and the
                       menu's «Remove from playlist» is how such a row is
                       cleaned up. playTrack refuses them anyway. -->
                  <button
                    class="track-row"
                    class:current={idx === playingRowIndex}
                    onclick={() => {
                      if (r.unavailable) return
                      void playTrack(r, playlistView!.tracks, {
                        id: openPlaylistId ?? undefined,
                        title: playlistView!.title
                      })
                    }}
                    oncontextmenu={(e) =>
                      openCtxMenu(e, r, playlistView!.tracks, {
                        id: openPlaylistId ?? undefined,
                        title: playlistView!.title
                      })}
                    aria-disabled={r.unavailable ? 'true' : undefined}
                    title={r.unavailable ? t('track.unavailable') : undefined}
                  >
                    <span class="row-num" aria-hidden="true">
                      {#if idx === playingRowIndex}
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z" /></svg>
                      {:else}
                        {idx + 1}
                      {/if}
                    </span>
                    <div
                      class="thumb"
                      class:resolving={resolvingId === r.id}
                      style:background-image={`url("${thumbnailFor(r.id, r.thumbnail)}")`}
                    >
                      {#if resolvingId === r.id}
                        <span class="thumb-spinner" aria-hidden="true"></span>
                      {/if}
                    </div>
                    <div class="meta">
                      <div class="title">{r.title}</div>
                      <div class="artist">
                        {#if r.unavailable}
                          {t('track.unavailable')}
                        {:else if r.artistId}
                          <span
                            class="artist-link"
                            role="link"
                            tabindex="0"
                            onclick={(e) => {
                              e.stopPropagation()
                              openArtist(r.artistId!)
                            }}
                            onkeydown={(e) => {
                              if (activatesSpan(e.key, focusFromPointer)) {
                                e.preventDefault()
                                openArtist(r.artistId!)
                              }
                            }}>{r.artist}</span>
                        {:else}
                          {r.artist}
                        {/if}
                      </div>
                    </div>
                    {#if isTrackPinned(r)}
                      <!-- 📌 stay-put indicator: this row's position is
                           preserved across reshuffles. Click-through
                           target is the surrounding row button. -->
                      <span class="pin-mark" title={t('ctx.pinnedHint')}>
                        <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor">
                          <path d="M16 9V4l1-1V1H7v2l1 1v5l-2 2v2h5v7l1 1 1-1v-7h5v-2l-2-2z" />
                        </svg>
                      </span>
                    {/if}
                  </button>
                  <!-- Inline like toggle, YT-Music-style: filled heart =
                       liked, outlined = not. Optimistic update; reverts
                       if the IPC fails. Disabled on unavailable rows. -->
                  <button
                    class="like-btn"
                    class:liked={isLiked(r)}
                    onclick={() => void toggleTrackLike(r)}
                    aria-label={isLiked(r) ? t('like.remove') : t('like.add')}
                    title={isLiked(r) ? t('like.remove') : t('like.add')}
                    disabled={r.unavailable}
                  >
                    <svg viewBox="0 0 24 24" width="18" height="18" fill={isLiked(r) ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" />
                    </svg>
                  </button>
                  <div class="duration">{r.duration}</div>
                  <button
                    class="dl-btn"
                    class:done={downloadedIds.has(r.id)}
                    class:busy={downloadingIds.has(r.id)}
                    title={r.unavailable
                      ? t('track.unavailable')
                      : downloadedIds.has(r.id)
                        ? t('track.dl.done')
                        : downloadingIds.has(r.id)
                          ? t('track.dl.cancel')
                          : t('track.dl.idle')}
                    onclick={() => toggleTrackDownload(r)}
                    disabled={r.unavailable}
                  >
                    {#if downloadedIds.has(r.id)}
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
                    {:else if downloadingIds.has(r.id)}
                      <!-- Filling progress ring driven by yt-dlp's live
                           percent. Background arc + foreground arc using
                           the stroke-dasharray-on-r≈15.9 trick (full
                           circumference ≈ 100, so the dasharray value
                           equals the percent). On hover the ring fades
                           and a ✕ takes over so the user knows the
                           click cancels the download. -->
                      <span class="busy-content">
                        <svg class="dl-ring" viewBox="0 0 36 36" width="18" height="18">
                          <circle
                            cx="18"
                            cy="18"
                            r="15.9"
                            fill="none"
                            stroke="rgba(255,255,255,0.18)"
                            stroke-width="3"
                          />
                          <circle
                            cx="18"
                            cy="18"
                            r="15.9"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="3"
                            stroke-dasharray="{downloadPercent.get(r.id) ?? 0}, 100"
                            transform="rotate(-90 18 18)"
                            stroke-linecap="round"
                          />
                        </svg>
                      </span>
                      <span class="cancel-x" aria-hidden="true">✕</span>
                    {:else}
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14" /></svg>
                    {/if}
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        {:else if view === 'artist'}
          {#if artistLoading && !artistView}
            <div class="skel-page" role="status" aria-busy="true">
              <span class="sr-only">{t('common.loading')}</span>
              <div class="artist-header" aria-hidden="true">
                <span class="skel artist-photo"></span>
                <div class="artist-info skel-artist-info">
                  <span class="skel skel-title"></span>
                  <span class="skel skel-line short" style:width="40%"></span>
                </div>
              </div>
              {@render skelRows(6)}
            </div>
          {/if}
          {#if artistError}
            <p class="status error" role="alert">{errText(artistError)}</p>
            {#if openArtistId}
              {@const retryArtist = openArtistId}
              <button onclick={() => void loadArtistData(retryArtist)}>{t('err.retry')}</button>
            {/if}
          {/if}
          {#if artistView}
            <div class="artist-header">
              {#if artistView.thumbnail}
                <div
                  class="artist-photo"
                  style:background-image={`url("${artistView.thumbnail}")`}
                ></div>
              {:else}
                <div class="artist-photo artist-photo-empty" aria-hidden="true">
                  <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d={EMPTY_ICONS.artist} /></svg>
                </div>
              {/if}
              <div class="artist-info">
                <div class="artist-name">{artistView.title || t('artist.untitled')}</div>
                {#if artistView.subtitle}
                  <div class="artist-sub">{formatSubscriberLine(artistView.subtitle, lang)}</div>
                {/if}
                {#if artistView.songs.length > 0}
                  <div class="artist-actions">
                    <button
                      class="play-big"
                      onclick={playArtistFromStart}
                      aria-label={t('player.play')}
                      title={t('player.play')}
                    >
                      <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor">
                        <path d="M9 5v14l11-7z" />
                      </svg>
                    </button>
                    <button
                      class="dl-icon-btn"
                      onclick={shufflePlayArtist}
                      aria-label={t('artist.shufflePlay')}
                      title={t('artist.shufflePlay')}
                    >
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                        <path d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/>
                      </svg>
                    </button>
                  </div>
                {/if}
              </div>
            </div>
            {#if artistView.songs.length > 0}
              <div class="section">
                <h3>{t('artist.topSongs')}</h3>
                <ul class="track-list">
                  {#each artistView.songs as r, idx (`art-${idx}-${r.id}`)}
                    <li class="track-li" class:unavailable={r.unavailable}>
                      <button
                        class="track-row"
                        class:current={playing?.id === r.id}
                        onclick={() => playTrack(r, artistView!.songs, { title: artistView!.title })}
                        oncontextmenu={(e) => openCtxMenu(e, r, artistView!.songs, { title: artistView!.title })}
                        disabled={r.unavailable}
                        title={r.unavailable ? t('track.unavailable') : undefined}
                      >
                        <span class="row-num" aria-hidden="true">
                              {#if playing?.id === r.id}
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z" /></svg>
                              {:else}
                                {idx + 1}
                              {/if}
                            </span>
                            <div
                          class="thumb"
                          class:resolving={resolvingId === r.id}
                          style:background-image={`url("${thumbnailFor(r.id, r.thumbnail)}")`}
                        >
                          {#if resolvingId === r.id}
                            <span class="thumb-spinner" aria-hidden="true"></span>
                          {/if}
                        </div>
                        <div class="meta">
                          <div class="title">{r.title}</div>
                          <div class="artist">
                            {#if r.unavailable}
                              {t('track.unavailable')}
                            {:else if r.artistId}
                              <span
                                class="artist-link"
                                role="link"
                                tabindex="0"
                                onclick={(e) => {
                                  e.stopPropagation()
                                  openArtist(r.artistId!)
                                }}
                                onkeydown={(e) => {
                                  if (activatesSpan(e.key, focusFromPointer)) {
                                    e.preventDefault()
                                    openArtist(r.artistId!)
                                  }
                                }}>{r.artist}</span>
                            {:else}
                              {r.artist}
                            {/if}
                          </div>
                        </div>
                      </button>
                      <button
                        class="like-btn"
                        class:liked={isLiked(r)}
                        onclick={() => void toggleTrackLike(r)}
                        aria-label={isLiked(r) ? t('like.remove') : t('like.add')}
                        title={isLiked(r) ? t('like.remove') : t('like.add')}
                        disabled={r.unavailable}
                      >
                        <svg viewBox="0 0 24 24" width="18" height="18" fill={isLiked(r) ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
                          <path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" />
                        </svg>
                      </button>
                      <div class="duration">{r.duration}</div>
                      <button
                        class="dl-btn"
                        class:done={downloadedIds.has(r.id)}
                        class:busy={downloadingIds.has(r.id)}
                        title={r.unavailable
                          ? t('track.unavailable')
                          : downloadedIds.has(r.id)
                            ? t('track.dl.done')
                            : downloadingIds.has(r.id)
                              ? t('track.dl.cancel')
                              : t('track.dl.idle')}
                        onclick={() => toggleTrackDownload(r)}
                        disabled={r.unavailable}
                      >
                        {#if downloadedIds.has(r.id)}
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
                        {:else if downloadingIds.has(r.id)}
                          <span class="busy-content">
                            <svg class="dl-ring" viewBox="0 0 36 36" width="18" height="18">
                              <circle cx="18" cy="18" r="15.9" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="3" />
                              <circle cx="18" cy="18" r="15.9" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="{downloadPercent.get(r.id) ?? 0}, 100" transform="rotate(-90 18 18)" stroke-linecap="round" />
                            </svg>
                          </span>
                          <span class="cancel-x" aria-hidden="true">✕</span>
                        {:else}
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14" /></svg>
                        {/if}
                      </button>
                    </li>
                  {/each}
                </ul>
              </div>
            {/if}
            <!-- Only a completely empty artist page gets the empty state;
                 albums/singles below already carry the tracks. -->
            {#if artistView.songs.length === 0 && artistView.sections.length === 0 && !artistLoading}
              {@render emptyState(EMPTY_ICONS.artist, t('artist.empty'), null, [])}
            {/if}
            {#each artistView.sections as section, si (si + ':' + section.title)}
              <div class="section">
                <h3>{section.title}</h3>
                <div class="grid">
                  {#each section.items as item, ii (ii + ':' + item.id)}
                    <button class="card-tile" onclick={() => openCard(item)}>
                      <div
                        class="tile-thumb"
                        class:circle={item.type === 'artist'}
                        style:background-image={item.thumbnail ? `url("${item.thumbnail}")` : 'none'}
                      ></div>
                      <div class="tile-title">{item.title}</div>
                      <div class="tile-subtitle">{item.subtitle}</div>
                    </button>
                  {/each}
                </div>
              </div>
            {/each}
          {/if}
        {:else if view === 'settings'}
          <div class="settings-page">
            <nav class="set-nav" aria-label={t('settings.nav')}>
              <h3 class="set-title">{t('settings.title')}</h3>
              <div class="set-tabs">
                {#each SETTINGS_SECTIONS as s (s)}
                  <button
                    class="set-tab"
                    class:active={settingsSection === s}
                    aria-current={settingsSection === s ? 'true' : undefined}
                    onclick={() => (settingsSection = s)}
                  >
                    <span>{t('settings.section.' + s)}</span>
                    {#if s === 'about' && updDot}
                      <span class="upd-dot" role="img" aria-label={t('settings.update.dot')}></span>
                    {/if}
                  </button>
                {/each}
              </div>
            </nav>

            <div class="set-body">
              <h2 class="set-h">{t('settings.section.' + settingsSection)}</h2>

              {#if settingsSection === 'general'}
                {#snippet langCtl()}
                  <div class="seg">
                    {#each Object.entries(LANG_LABELS) as [code, label] (code)}
                      <button
                        class="seg-btn"
                        class:active={lang === code}
                        aria-pressed={lang === code}
                        onclick={() => changeLang(code as Lang)}
                      >
                        {label}
                      </button>
                    {/each}
                  </div>
                {/snippet}
                {#snippet startTabCtl()}
                  <div class="seg">
                    {#each [['home', 'nav.home'], ['library', 'nav.library'], ['downloaded', 'nav.downloaded']] as [tab, key] (tab)}
                      <button
                        class="seg-btn"
                        class:active={defaultTab === tab}
                        aria-pressed={defaultTab === tab}
                        onclick={() => void changeDefaultTab(tab as StartTab)}
                      >
                        {t(key)}
                      </button>
                    {/each}
                  </div>
                {/snippet}
                {#snippet closeCtl()}
                  <div class="seg">
                    <button
                      class="seg-btn"
                      class:active={closeAction === 'tray'}
                      aria-pressed={closeAction === 'tray'}
                      onclick={() => void changeCloseAction('tray')}
                    >
                      {t('settings.closeAction.tray')}
                    </button>
                    <button
                      class="seg-btn"
                      class:active={closeAction === 'quit'}
                      aria-pressed={closeAction === 'quit'}
                      onclick={() => void changeCloseAction('quit')}
                    >
                      {t('settings.closeAction.quit')}
                    </button>
                  </div>
                {/snippet}
                {#snippet autoContinueCtl()}
                  {@render switchBtn(
                    autoContinue,
                    t('settings.autoContinue.title'),
                    false,
                    () => void changeAutoContinue(!autoContinue)
                  )}
                {/snippet}
                {#snippet reportHistoryCtl()}
                  {@render switchBtn(
                    reportHistory,
                    t('settings.reportHistory.title'),
                    false,
                    () => void changeReportHistory(!reportHistory)
                  )}
                {/snippet}
                {#snippet autoUpdateCtl()}
                  {@render switchBtn(
                    updateState?.autoUpdate ?? true,
                    t('settings.autoUpdate.title'),
                    updateState === null,
                    () => void toggleAutoUpdate()
                  )}
                {/snippet}
                <div class="set-cols">
                <div class="set-col">
                <section class="set-group">
                  {@render setRow(t('settings.lang.title'), t('settings.lang.hint'), langCtl)}
                  {@render setRow(t('settings.startTab.title'), t('settings.startTab.hint'), startTabCtl)}
                  {@render setRow(t('settings.closeAction.title'), t('settings.closeAction.hint'), closeCtl)}
                  {@render setRow(
                    t('settings.autoContinue.title'),
                    t('settings.autoContinue.hint'),
                    autoContinueCtl
                  )}
                  {@render setRow(
                    t('settings.reportHistory.title'),
                    t('settings.reportHistory.hint'),
                    reportHistoryCtl
                  )}
                </section>
                </div>
                <div class="set-col">
                <h4 class="set-group-label">{t('settings.group.updates')}</h4>
                <section class="set-group">
                  {@render setRow(
                    t('settings.autoUpdate.title'),
                    t('settings.autoUpdate.hint'),
                    autoUpdateCtl
                  )}
                </section>
                </div>
                </div>
              {:else if settingsSection === 'sound'}
                {#snippet outputCtl()}
                  <div class="output-row">
                    <!-- Re-enumerate on focus so plugging in / starting a virtual
                         mixer shows up without reopening Settings. -->
                    <select
                      class="output-select"
                      aria-label={t('settings.output.title')}
                      bind:value={selectedOutputId}
                      onfocus={() => void refreshOutputDevices()}
                    >
                      <option value="">{t('settings.output.systemDefault')}</option>
                      {#if savedOutputDevice && !outputDevices.some((d) => d.id === savedOutputDevice!.id)}
                        <!-- Saved device currently absent — keep it pickable so the
                             select doesn't silently snap to another value. -->
                        <option value={savedOutputDevice.id}>
                          ⚠ {savedOutputDevice.label || savedOutputDevice.id} ({t('settings.output.missing')})
                        </option>
                      {/if}
                      {#each outputDevices as d (d.id)}
                        <option value={d.id}>{d.label}</option>
                      {/each}
                    </select>
                    <button class="output-save" onclick={() => void saveOutputDevice()}>
                      {t('settings.output.save')}
                    </button>
                  </div>
                {/snippet}
                {#snippet crossfadeCtl()}
                  <div class="crossfade-row">
                    <input
                      type="range"
                      class="crossfade-slider"
                      aria-label={t('settings.crossfade.title')}
                      min="0"
                      max="12"
                      step="1"
                      value={crossfadeDuration}
                      oninput={(e) =>
                        void changeCrossfadeDuration(
                          Number((e.currentTarget as HTMLInputElement).value)
                        )}
                      style:--p="{(crossfadeDuration / 12) * 100}%"
                    />
                    <span class="crossfade-value">
                      {crossfadeDuration === 0
                        ? t('settings.crossfade.off')
                        : t('settings.crossfade.seconds', { n: crossfadeDuration })}
                    </span>
                  </div>
                {/snippet}
                {#snippet eqCtl()}
                  {@render switchBtn(eqEnabled, t('settings.eq.title'), false, () =>
                    toggleEqualizer(!eqEnabled)
                  )}
                {/snippet}
                <div class="set-cols">
                <div class="set-col">
                <section class="set-group">
                  <!-- Column layout: device names are long, the select would not
                       fit next to two hint paragraphs. -->
                  <div class="set-row set-row-col">
                    <div class="set-row-text">
                      <div class="set-row-title">{t('settings.output.title')}</div>
                      <p class="settings-hint">{t('settings.output.hint')}</p>
                      <p class="settings-hint">{t('settings.output.hintLong')}</p>
                    </div>
                    {@render outputCtl()}
                  </div>
                  {@render setRow(t('settings.crossfade.title'), t('settings.crossfade.hint'), crossfadeCtl)}
                </section>
                </div>
                <div class="set-col">
                <h4 class="set-group-label">{t('settings.group.eq')}</h4>
                <section class="set-group">
                  {@render setRow(
                    t('settings.eq.title'),
                    t('settings.eq.hintPreset', { preset: t('eq.preset.' + eqPreset) }),
                    eqCtl
                  )}
                  <div class="set-wide">
                    <!-- Preset chips. Active one is highlighted; "custom"
                         only shows as active after a manual slider tweak that
                         doesn't match any preset. -->
                    <div class="eq-presets" class:disabled={!eqEnabled}>
                      {#each EQ_PRESET_ORDER as p (p)}
                        <button
                          class="eq-preset"
                          class:active={eqPreset === p}
                          aria-pressed={eqPreset === p}
                          disabled={!eqEnabled}
                          onclick={() => applyEqPreset(p)}
                        >
                          {t('eq.preset.' + p)}
                        </button>
                      {/each}
                      {#if eqPreset === 'custom'}
                        <span class="eq-preset active eq-preset-custom">{t('eq.preset.custom')}</span>
                      {/if}
                    </div>

                    <!-- 10 vertical sliders. Each is a rotated range input;
                         value is dB (-12..+12). The band label sits under
                         each, the current dB above. -->
                    <div class="eq-bands" class:disabled={!eqEnabled}>
                      {#each EQ_BAND_LABELS as label, i (label)}
                        <div class="eq-band">
                          <span class="eq-band-db">{eqGains[i] > 0 ? '+' : ''}{eqGains[i]}</span>
                          <input
                            type="range"
                            class="eq-slider"
                            aria-label={label}
                            min="-12"
                            max="12"
                            step="1"
                            value={eqGains[i]}
                            disabled={!eqEnabled}
                            oninput={(e) =>
                              setEqBand(i, Number((e.currentTarget as HTMLInputElement).value))}
                          />
                          <span class="eq-band-label">{label}</span>
                        </div>
                      {/each}
                    </div>
                  </div>
                </section>
                </div>
                </div>
              {:else if settingsSection === 'downloads'}
                {#snippet cacheOpenCtl()}
                  <button class="settings-btn" onclick={() => openInExplorer('offline')}>
                    {t('settings.cache.open')}
                  </button>
                {/snippet}
                {#snippet verifyCtl()}
                  <button class="settings-btn" onclick={verifyCacheAction} disabled={verifying}>
                    {verifying ? t('settings.cache.verifying') : t('settings.cache.verifyBtn')}
                  </button>
                {/snippet}
                {#snippet clearCtl()}
                  <button
                    class="settings-btn danger"
                    onclick={clearCache}
                    disabled={clearingCache || !cacheStats || cacheStats.tracks === 0}
                  >
                    {clearingCache ? t('settings.cache.clearing') : t('settings.cache.clearBtn')}
                  </button>
                {/snippet}
                <div class="set-cols">
                <div class="set-col">
                <section class="set-group">
                  <div class="set-row set-row-col">
                    <div class="set-row-text">
                      <div class="set-row-title">{t('settings.quality.title')}</div>
                      <p class="settings-hint">{t('settings.quality.hint')}</p>
                    </div>
                    <div class="quality-row">
                      {#each ['best', 'medium', 'low'] as q (q)}
                        <button
                          class="quality-btn"
                          class:active={audioQuality === q}
                          aria-pressed={audioQuality === q}
                          onclick={() => changeAudioQuality(q as 'best' | 'medium' | 'low')}
                        >
                          <span class="quality-label">{t(`settings.quality.${q}`)}</span>
                          <span class="quality-sub">{t(`settings.quality.${q}Sub`)}</span>
                        </button>
                      {/each}
                    </div>
                  </div>
                </section>
                </div>
                <div class="set-col">
                <section class="set-group">
                  {@render setRow(
                    t('settings.cache.title'),
                    cacheStats
                      ? t('settings.cache.stats', {
                          count: tc('count.tracks', cacheStats.tracks),
                          size: fmtBytes(cacheStats.bytes)
                        })
                      : t('settings.cache.loading'),
                    cacheOpenCtl,
                    t('settings.cache.hint')
                  )}
                  {@render setRow(
                    t('settings.cache.verify'),
                    t('settings.cache.verifyHint'),
                    verifyCtl,
                    verifyResult
                      ? t('settings.cache.verifyResult', {
                          entries: verifyResult.manifestEntries,
                          files: verifyResult.filesOnDisk,
                          dead: verifyResult.removedDeadEntries,
                          orphans: verifyResult.recoveredOrphans
                        })
                      : null
                  )}
                  {@render setRow(t('settings.cache.clear'), t('settings.cache.clearHint'), clearCtl)}
                </section>
                </div>
                </div>
              {:else if settingsSection === 'keys'}
                {#snippet mediaKeysCtl()}
                  <div class="seg">
                    <button
                      class="seg-btn"
                      class:active={mediaKeyMode === 'system'}
                      aria-pressed={mediaKeyMode === 'system'}
                      onclick={() => void changeMediaKeyMode('system')}
                    >
                      {t('settings.mediaKeys.system')}
                    </button>
                    <button
                      class="seg-btn"
                      class:active={mediaKeyMode === 'global'}
                      aria-pressed={mediaKeyMode === 'global'}
                      onclick={() => void changeMediaKeyMode('global')}
                    >
                      {t('settings.mediaKeys.global')}
                    </button>
                  </div>
                {/snippet}
                <div class="set-cols">
                <div class="set-col">
                <section class="set-group">
                  <div class="set-row set-row-col">
                    <div class="set-row-title">{t('settings.keys.title')}</div>
                    <dl class="keys-list">
                      <dt><kbd>{t('settings.keys.space')}</kbd></dt>
                      <dd>{t('settings.keys.playPause')}</dd>
                      <dt><kbd>←</kbd> <kbd>→</kbd></dt>
                      <dd>{t('settings.keys.seek')}</dd>
                      <dt><kbd>{isMac ? '⌘' : 'Ctrl'}</kbd> + <kbd>←</kbd> <kbd>→</kbd></dt>
                      <dd>{t('settings.keys.track')}</dd>
                      <dt><kbd>{isMac ? '⌘' : 'Ctrl'}</kbd> + <kbd>↑</kbd> <kbd>↓</kbd></dt>
                      <dd>{t('settings.keys.volume')}</dd>
                      <dt><kbd>{isMac ? '⌘' : 'Ctrl'}</kbd> + <kbd>F</kbd></dt>
                      <dd>{t('settings.keys.search')}</dd>
                    </dl>
                  </div>
                </section>
                </div>
                <div class="set-col">
                <section class="set-group">
                  {@render setRow(t('settings.mediaKeys.title'), t('settings.mediaKeys.hint'), mediaKeysCtl)}
                </section>
                </div>
                </div>
              {:else if settingsSection === 'stream'}
                {@const ws = widgetSettings}
                {#snippet widgetToggleCtl()}
                  {@render switchBtn(
                    !!widgetSettings?.enabled,
                    t('settings.widget.title'),
                    widgetSettings === null,
                    () => void changeWidget({ enabled: !widgetSettings?.enabled })
                  )}
                {/snippet}
                {#snippet widgetSwitch(field: 'showNext' | 'visualizer' | 'hideOnPause', label: string)}
                  {@render switchBtn(!!widgetSettings?.[field], label, false, () =>
                    void changeWidget({ [field]: !widgetSettings?.[field] } as Partial<WidgetSettings>)
                  )}
                {/snippet}
                {#snippet widgetShowNextCtl()}
                  {@render widgetSwitch('showNext', t('settings.widget.showNext.title'))}
                {/snippet}
                {#snippet widgetVizCtl()}
                  {@render widgetSwitch('visualizer', t('settings.widget.visualizer.title'))}
                {/snippet}
                {#snippet widgetHideCtl()}
                  {@render widgetSwitch('hideOnPause', t('settings.widget.hideOnPause.title'))}
                {/snippet}
                {#snippet widgetSlider(
                  field: 'holdSec' | 'scale' | 'plate',
                  min: number,
                  max: number,
                  step: number,
                  label: string,
                  valueText: string
                )}
                  {@const v = widgetSettings?.[field] ?? min}
                  <div class="crossfade-row">
                    <input
                      type="range"
                      class="crossfade-slider"
                      aria-label={label}
                      {min}
                      {max}
                      {step}
                      value={v}
                      oninput={(e) =>
                        onWidgetSlider(field, Number((e.currentTarget as HTMLInputElement).value), false)}
                      onchange={(e) =>
                        onWidgetSlider(field, Number((e.currentTarget as HTMLInputElement).value), true)}
                      style:--p="{((v - min) / (max - min)) * 100}%"
                    />
                    <span class="crossfade-value">{valueText}</span>
                  </div>
                {/snippet}
                {#snippet widgetHoldCtl()}
                  {@render widgetSlider(
                    'holdSec',
                    5,
                    30,
                    1,
                    t('settings.widget.hold.title'),
                    t('settings.widget.seconds', { n: widgetSettings?.holdSec ?? 12 })
                  )}
                {/snippet}
                {#snippet widgetScaleCtl()}
                  {@render widgetSlider(
                    'scale',
                    50,
                    150,
                    5,
                    t('settings.widget.scale.title'),
                    t('settings.widget.percent', { n: widgetSettings?.scale ?? 100 })
                  )}
                {/snippet}
                {#snippet widgetAnchorCtl()}
                  <div class="widget-anchor" role="group" aria-label={t('settings.widget.anchor.title')}>
                    {#each WIDGET_ANCHORS as a (a)}
                      <button
                        class="widget-anchor-cell"
                        class:active={widgetSettings?.anchor === a}
                        aria-pressed={widgetSettings?.anchor === a}
                        aria-label={t(`settings.widget.anchor.${a}`)}
                        title={t(`settings.widget.anchor.${a}`)}
                        onclick={() => void changeWidget({ anchor: a })}
                      ><span class="widget-anchor-dot"></span></button>
                    {/each}
                  </div>
                {/snippet}
                {#snippet widgetPlateCtl()}
                  {@render widgetSlider(
                    'plate',
                    0,
                    100,
                    5,
                    t('settings.widget.plate.title'),
                    t('settings.widget.percent', { n: widgetSettings?.plate ?? 85 })
                  )}
                {/snippet}
                {#snippet widgetAccentCtl()}
                  <div class="seg">
                    {#each WIDGET_ACCENTS as a (a)}
                      <button
                        class="seg-btn"
                        class:active={widgetSettings?.accent === a}
                        aria-pressed={widgetSettings?.accent === a}
                        onclick={() => void changeWidget({ accent: a })}
                      >
                        {t('settings.widget.accent.' + a)}
                      </button>
                    {/each}
                  </div>
                {/snippet}
                {#snippet widgetPlateModeCtl()}
                  <div class="seg">
                    {#each WIDGET_PLATE_MODES as m (m)}
                      <button
                        class="seg-btn"
                        class:active={widgetSettings?.plateMode === m}
                        aria-pressed={widgetSettings?.plateMode === m}
                        onclick={() => void changeWidget({ plateMode: m })}
                      >
                        {t('settings.widget.plateMode.' + m)}
                      </button>
                    {/each}
                  </div>
                {/snippet}
                {#snippet widgetColorInput(field: 'accentColor' | 'accentColor2' | 'plateColor' | 'plateColor2', label: string)}
                  <input
                    type="color"
                    class="widget-color"
                    aria-label={label}
                    title={label}
                    value={widgetSettings?.[field] ?? '#000000'}
                    oninput={(e) => onWidgetColor(field, (e.currentTarget as HTMLInputElement).value, false)}
                    onchange={(e) => onWidgetColor(field, (e.currentTarget as HTMLInputElement).value, true)}
                  />
                {/snippet}
                {#snippet widgetColorPair(
                  c1: 'accentColor' | 'plateColor',
                  c2: 'accentColor2' | 'plateColor2',
                  gradField: 'accentGradient' | 'plateGradient',
                  label1: string,
                  label2: string
                )}
                  {@const grad = !!widgetSettings?.[gradField]}
                  <div class="widget-colors">
                    {@render widgetColorInput(c1, label1)}
                    {#if grad}
                      <span class="widget-color-arrow" aria-hidden="true">→</span>
                      {@render widgetColorInput(c2, label2)}
                    {/if}
                    <span class="widget-grad">
                      <span class="widget-grad-label">{t('settings.widget.gradient')}</span>
                      {@render switchBtn(grad, t('settings.widget.gradient'), false, () =>
                        void changeWidget({ [gradField]: !grad } as Partial<WidgetSettings>)
                      )}
                    </span>
                  </div>
                {/snippet}
                {#snippet widgetAccentColorCtl()}
                  {@render widgetColorPair(
                    'accentColor',
                    'accentColor2',
                    'accentGradient',
                    t('settings.widget.color1'),
                    t('settings.widget.color2')
                  )}
                {/snippet}
                {#snippet widgetPlateColorCtl()}
                  {@render widgetColorPair(
                    'plateColor',
                    'plateColor2',
                    'plateGradient',
                    t('settings.widget.color1'),
                    t('settings.widget.color2')
                  )}
                {/snippet}
                {#snippet widgetAngleCtl()}
                  {@const angle = widgetSettings?.plateAngle ?? 135}
                  <div class="crossfade-row widget-angle-row">
                    <span
                      class="widget-angle-swatch"
                      aria-hidden="true"
                      style:background={swatchCss(
                        widgetSettings?.plateColor ?? '',
                        widgetSettings?.plateColor2 ?? '',
                        angle
                      )}
                    >
                      <span class="widget-angle-arrow" style:transform="rotate({angle}deg)">↑</span>
                    </span>
                    <input
                      type="range"
                      class="crossfade-slider"
                      aria-label={t('settings.widget.angle.title')}
                      aria-valuetext={`${angle}°`}
                      min="0"
                      max="345"
                      step="15"
                      value={angle}
                      oninput={(e) =>
                        onWidgetSlider('plateAngle', Number((e.currentTarget as HTMLInputElement).value), false)}
                      onchange={(e) =>
                        onWidgetSlider('plateAngle', Number((e.currentTarget as HTMLInputElement).value), true)}
                      style:--p="{(angle / 345) * 100}%"
                    />
                    <span class="crossfade-value widget-angle-value">{angle}°</span>
                  </div>
                {/snippet}
                <!-- Wide view: options on the left, the live preview sticks on the
                     right. Narrow: one column, the preview card joins the «Вид»
                     card right under the tiles (CSS order + .set-col contents). -->
                <div class="set-cols stream-cols" class:solo={!ws?.enabled}>
                <div class="set-col">
                <section class="set-group">
                  {@render setRow(
                    t('settings.widget.title'),
                    t('settings.widget.hint'),
                    widgetToggleCtl,
                    widgetSettings === null ? t('settings.widget.unavailable') : null
                  )}
                  {#if ws?.enabled}
                    <div class="set-row widget-status">
                      <span class="widget-dot tone-{widgetLine.tone}" aria-hidden="true"></span>
                      <p class="settings-hint widget-status-text" class:error={widgetLine.tone === 'error'} role="status">
                        {t(widgetLine.key)}
                      </p>
                      {#if widgetLine.retry}
                        <button class="settings-btn small" onclick={() => void retryWidget()}>
                          {t('settings.widget.retry')}
                        </button>
                      {/if}
                    </div>
                  {/if}
                </section>
                {#if ws?.enabled}
                  <h4 class="set-group-label">{t('settings.widget.group.view')}</h4>
                  <section class="set-group widget-views-group">
                    <div class="set-wide widget-views-wrap">
                      <div class="widget-views" role="group" aria-label={t('settings.widget.views')}>
                        {#each WIDGET_VIEWS as v (v)}
                          <button
                            class="widget-tile"
                            class:active={ws.view === v}
                            aria-pressed={ws.view === v}
                            onclick={() => void changeWidget({ view: v })}
                          >
                            <span class="widget-tile-art widget-chk" aria-hidden="true">
                              {#if v === 'card'}
                                <span class="wt-card">
                                  <span class="wt-cover"></span>
                                  <span class="wt-lines">
                                    <span class="wt-l1"></span>
                                    <span class="wt-l2"></span>
                                    <span class="wt-prog"></span>
                                  </span>
                                </span>
                              {:else if v === 'strip'}
                                <span class="wt-strip">
                                  <span class="wt-cover"></span>
                                  <span class="wt-l1"></span>
                                </span>
                              {:else if v === 'cover'}
                                <span class="wt-square">
                                  <span class="wt-cover"></span>
                                  <span class="wt-l1"></span>
                                </span>
                              {:else}
                                <span class="wt-text">
                                  <span class="wt-l1"></span>
                                  <span class="wt-l2"></span>
                                </span>
                              {/if}
                            </span>
                            <span class="widget-tile-label">{t(WIDGET_VIEW_LABELS[v])}</span>
                          </button>
                        {/each}
                      </div>
                    </div>
                  </section>
                  <div class="set-block stream-after">
                  <h4 class="set-group-label">{t('settings.widget.group.options')}</h4>
                  <section class="set-group">
                    <!-- Two choices spelled out as cards: a bare "Always / On
                         change" toggle didn't say what the widget would do. -->
                    <div class="set-row set-row-col">
                      <div class="set-row-text">
                        <div class="set-row-title" id="widget-showmode-title">
                          {t('settings.widget.showMode.title')}
                        </div>
                      </div>
                      <div class="widget-modes" role="radiogroup" aria-labelledby="widget-showmode-title">
                        {#each WIDGET_SHOW_MODES as m (m)}
                          <button
                            class="widget-mode"
                            class:active={ws.showMode === m}
                            role="radio"
                            aria-checked={ws.showMode === m}
                            onclick={() => void changeWidget({ showMode: m })}
                          >
                            <span class="widget-mode-radio" aria-hidden="true"></span>
                            <span class="widget-mode-text">
                              <span class="widget-mode-title">{t('settings.widget.showMode.' + m)}</span>
                              <span class="widget-mode-hint">
                                {m === 'onChange'
                                  ? t('settings.widget.showMode.hint.onChange', { n: ws.holdSec })
                                  : t('settings.widget.showMode.hint.always')}
                              </span>
                            </span>
                          </button>
                        {/each}
                      </div>
                      {#if ws.showMode === 'onChange'}
                        <div class="widget-hold">
                          <span class="widget-hold-label">{t('settings.widget.hold.title')}</span>
                          {@render widgetHoldCtl()}
                        </div>
                      {/if}
                    </div>
                    {@render setRow(t('settings.widget.showNext.title'), null, widgetShowNextCtl)}
                    {@render setRow(
                      t('settings.widget.visualizer.title'),
                      t('settings.widget.visualizer.hint'),
                      widgetVizCtl
                    )}
                    {@render setRow(t('settings.widget.hideOnPause.title'), null, widgetHideCtl)}
                    {@render setRow(t('settings.widget.scale.title'), null, widgetScaleCtl)}
                    {@render setRow(
                      t('settings.widget.anchor.title'),
                      t('settings.widget.anchor.hint'),
                      widgetAnchorCtl
                    )}
                  </section>
                  </div>
                  <div class="set-block stream-after">
                  <h4 class="set-group-label">{t('settings.widget.group.colors')}</h4>
                  <section class="set-group">
                    {@render setRow(t('settings.widget.plateMode.title'), t('settings.widget.plateMode.hint'), widgetPlateModeCtl)}
                    {#if widgetColorShown?.plateColor}
                      {@render setRow(t('settings.widget.plateColor.title'), null, widgetPlateColorCtl)}
                    {/if}
                    {#if widgetColorShown?.plateAngle}
                      {@render setRow(t('settings.widget.angle.title'), null, widgetAngleCtl)}
                    {/if}
                    {@render setRow(t('settings.widget.plate.title'), t('settings.widget.plate.hint'), widgetPlateCtl)}
                    {@render setRow(t('settings.widget.accent.title'), t('settings.widget.accent.hint'), widgetAccentCtl)}
                    {#if widgetColorShown?.accentColor}
                      {@render setRow(t('settings.widget.accentColor.title'), null, widgetAccentColorCtl)}
                    {/if}
                  </section>
                  </div>
                  <div class="set-block stream-after">
                  <h4 class="set-group-label">{t('settings.widget.group.presets')}</h4>
                  <section class="set-group">
                    <div class="set-row set-row-col preset-wrap">
                      {#if widgetPresets.length === 0}
                        <p class="settings-hint">{t('settings.widget.presets.empty')}</p>
                      {:else}
                        <ul class="preset-list" aria-label={t('settings.widget.group.presets')}>
                          {#each widgetPresets as p (p.id)}
                            {@const sw = presetSwatch(p.look)}
                            {@const active = activePresetId === p.id}
                            <li class="preset-row" class:active>
                              {#if presetEdit && presetEdit.target === p.id}
                                <span class="preset-swatch" aria-hidden="true" style:background={sw.plate}>
                                  <span class="preset-swatch-accent" style:background={sw.accent}></span>
                                </span>
                                <input
                                  class="widget-url preset-name-input"
                                  aria-label={t('settings.widget.presets.nameLabel')}
                                  bind:value={presetEdit.value}
                                  use:focusSelect
                                  onkeydown={onPresetNameKey}
                                  oninput={clampPresetName}
                                  onblur={() => void commitPresetEdit(false)}
                                />
                              {:else}
                                <button
                                  class="preset-apply"
                                  aria-pressed={active}
                                  title={active ? t('settings.widget.presets.active') : t('settings.widget.presets.apply')}
                                  disabled={!widgetSettings}
                                  onclick={() => void applyWidgetPreset(p)}
                                >
                                  <span class="preset-swatch" aria-hidden="true" style:background={sw.plate}>
                                    <span class="preset-swatch-accent" style:background={sw.accent}></span>
                                  </span>
                                  <span class="preset-name">{p.name}</span>
                                  {#if active}
                                    <svg class="preset-check" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                                    </svg>
                                  {/if}
                                </button>
                                <button
                                  class="settings-btn small preset-update"
                                  disabled={presetBusy}
                                  title={t('settings.widget.presets.updateHint')}
                                  onclick={() => void updateWidgetPreset(p)}
                                >
                                  {t('settings.widget.presets.update')}
                                </button>
                                <button
                                  class="preset-icon"
                                  aria-label={t('settings.widget.presets.rename', { name: p.name })}
                                  title={t('settings.widget.presets.renameShort')}
                                  data-preset-focus="rename-{p.id}"
                                  disabled={presetBusy}
                                  onclick={() => startRenamePreset(p)}
                                >
                                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z" />
                                    <path d="M14 8l3 3" />
                                  </svg>
                                </button>
                                <button
                                  class="preset-icon danger"
                                  aria-label={t('settings.widget.presets.deleteNamed', { name: p.name })}
                                  title={t('settings.widget.presets.delete')}
                                  disabled={presetBusy}
                                  onclick={() => void deleteWidgetPreset(p)}
                                >
                                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="M4 7h16" />
                                    <path d="M10 11v6M14 11v6" />
                                    <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
                                    <path d="M9 7V4h6v3" />
                                  </svg>
                                </button>
                              {/if}
                            </li>
                          {/each}
                        </ul>
                      {/if}
                      {#if presetEdit && presetEdit.target === PRESET_NEW}
                        <div class="preset-new">
                          <input
                            class="widget-url preset-name-input"
                            aria-label={t('settings.widget.presets.nameLabel')}
                            bind:value={presetEdit.value}
                            use:focusSelect
                            onkeydown={onPresetNameKey}
                            oninput={clampPresetName}
                          />
                          <button
                            class="settings-btn small"
                            disabled={presetBusy || !cleanPresetName(presetEdit.value)}
                            onclick={() => void commitPresetEdit(true)}
                          >
                            {t('settings.widget.presets.save')}
                          </button>
                          <button class="settings-btn small" onclick={() => cancelPresetEdit(true)}>
                            {t('confirm.cancel')}
                          </button>
                        </div>
                      {:else}
                        <button
                          class="settings-btn"
                          data-preset-focus="new"
                          disabled={presetsFull || presetBusy || !widgetSettings}
                          onclick={startNewPreset}
                        >
                          {t('settings.widget.presets.saveCurrent')}
                        </button>
                        {#if presetsFull}
                          <p class="settings-hint">{t('settings.widget.presets.full', { n: WIDGET_PRESET_CAP })}</p>
                        {/if}
                      {/if}
                    </div>
                  </section>
                  </div>
                  <div class="set-block stream-after">
                  <h4 class="set-group-label">{t('settings.widget.group.obs')}</h4>
                  <section class="set-group">
                    <div class="set-row set-row-col">
                      <label class="set-row-title" for="widget-url">{t('settings.widget.url.title')}</label>
                      <div class="widget-url-row">
                        <input
                          id="widget-url"
                          class="widget-url"
                          readonly
                          value={widgetStatus?.url ?? ''}
                          onfocus={(e) => (e.currentTarget as HTMLInputElement).select()}
                        />
                        <button
                          class="settings-btn widget-copy"
                          disabled={!widgetStatus?.url}
                          onclick={() => void copyWidgetUrl()}
                        >
                          {t('settings.widget.copy')}
                        </button>
                      </div>
                      {#if widgetObsSize}
                        <p class="settings-hint">
                          {t('settings.widget.size', { w: widgetObsSize.w, h: widgetObsSize.h })}
                        </p>
                      {/if}
                      <p class="settings-hint">{t('settings.widget.howto')}</p>
                    </div>
                  </section>
                  </div>
                  {#if !isMac}
                    <!-- OBS 28+ captures one app's audio natively (Windows 10 2004+);
                         the macOS path differs and is unverified, so Windows only. -->
                    <div class="set-block stream-after">
                    <h4 class="set-group-label">{t('settings.widget.group.audio')}</h4>
                    <section class="set-group">
                      <div class="set-row set-row-col">
                        <div class="set-row-text widget-audio-hints">
                          <p class="settings-hint">{t('settings.widget.audio.capture')}</p>
                          <p class="settings-hint">{t('settings.widget.audio.vod')}</p>
                        </div>
                      </div>
                    </section>
                    </div>
                  {/if}
                {/if}
                </div>
                {#if ws?.enabled}
                  <div class="set-col stream-preview-col">
                    <section class="set-group widget-preview-group">
                    <div class="set-row set-row-col">
                      <div class="set-row-title">{t('settings.widget.preview')}</div>
                      <div
                        class="widget-preview widget-chk"
                        bind:clientWidth={widgetPreviewW}
                        bind:clientHeight={widgetPreviewH}
                      >
                        {#if widgetPreviewUrl && widgetFrame}
                          <iframe
                            class="widget-frame"
                            title={t('settings.widget.previewTitle')}
                            src={widgetPreviewUrl}
                            sandbox="allow-scripts allow-same-origin"
                            tabindex="-1"
                            width={widgetFrame.w}
                            height={widgetFrame.h}
                            style:transform="translate(-50%, -50%) scale({widgetFrame.k})"
                          ></iframe>
                        {:else}
                          <p class="widget-preview-empty">{t('settings.widget.previewWaiting')}</p>
                        {/if}
                      </div>
                      <p class="settings-hint">
                        {ws.showMode === 'onChange'
                          ? t('settings.widget.previewOnChange', { n: ws.holdSec })
                          : t('settings.widget.previewAlways')}
                      </p>
                    </div>
                    </section>
                  </div>
                {/if}
                </div>
              {:else if settingsSection === 'account'}
                {@const av = acctView}
                {@const busyRefresh = accountRefreshing || av.busy}
                {@const refreshLocked = busyRefresh || accountBusyId != null || profileBusyId != null}
                {@const pv = profView}
                <div class="set-cols" class:solo={av.list.length === 0}>
                <div class="set-col">
                {#if pv.mode === 'line' && pv.current}
                  <p class="settings-hint prof-line">
                    {t('settings.profile.line', { browser: profBrowser, name: profileLabel(pv.current) })}
                  </p>
                {:else if pv.mode === 'block'}
                  <h4 class="set-group-label">{t('settings.profile.title', { browser: profBrowser })}</h4>
                  <section class="set-group prof-group">
                    <div class="acct-notes prof-notes">
                      {#if pv.current}
                        <p class="acct-note">{profileLabel(pv.current)}</p>
                      {:else if pv.showAuto}
                        <p class="acct-note">{t('settings.profile.auto')}</p>
                      {/if}
                      {#each pv.notes as n (n.key)}
                        <p class="acct-note" class:warn={n.key.startsWith('profile.missing')} role="status">
                          {t(n.key, n.vars)}
                        </p>
                      {/each}
                    </div>
                    {#if pv.list.length > 0}
                      <div class="prof-rows">
                        {#each pv.list as p (p.id)}
                          {@render profileRow(p, pv.selectedId)}
                        {/each}
                      </div>
                    {/if}
                  </section>
                  <h4 class="set-group-label">{t('settings.account.youtube')}</h4>
                {/if}
                <section class="set-group">
                  <div class="set-row acct-main">
                    {#if av.card === 'loading'}
                      <span class="skel acct-avatar big" aria-hidden="true"></span>
                      <div class="set-row-text" role="status" aria-busy="true">
                        <span class="sr-only">{t('common.loading')}</span>
                        <span class="skel skel-line acct-skel-name" aria-hidden="true"></span>
                        <span class="skel skel-line short acct-skel-sub" aria-hidden="true"></span>
                      </div>
                    {:else if av.card === 'account' && av.current}
                      {@const cur = av.current}
                      {@render accountAvatar(cur, true)}
                      <div class="set-row-text">
                        <div class="acct-name-line">
                          <span class="set-row-title acct-name">{cur.name}</span>
                          {@render premiumChip(cur.premium)}
                        </div>
                        {#if isBrand(cur)}
                          {@const parentName = av.currentParent?.name || cur.email}
                          {#if parentName}
                            <p class="settings-hint acct-parent">
                              {t('account.channelOf', { name: parentName })}
                            </p>
                          {/if}
                        {/if}
                        {#if cur.handle || cur.email}
                          <p class="settings-hint acct-ids">
                            {[cur.handle, cur.email].filter(Boolean).join(' · ')}
                          </p>
                        {/if}
                        <p class="settings-hint">
                          {t('settings.account.via', { browser: browserName(connectedBrowser) })}
                        </p>
                        {#if cur.premium === false}
                          <p class="settings-hint acct-no-premium">{t('settings.account.noPremiumHint')}</p>
                        {/if}
                      </div>
                    {:else}
                      <div class="set-row-text">
                        <div class="set-row-title">
                          {t('settings.account.connected', { browser: browserName(connectedBrowser) })}
                        </div>
                        {#if av.card === 'error' && accountError}
                          <p class="settings-hint upd-error">{errText(accountError)}</p>
                        {:else if av.card === 'empty'}
                          <p class="settings-hint">
                            {t('settings.account.empty', { browser: browserName(connectedBrowser) })}
                          </p>
                        {:else}
                          <p class="settings-hint">{t('settings.account.hint')}</p>
                        {/if}
                      </div>
                    {/if}
                    <div class="set-row-ctl acct-btns">
                      <button
                        class="settings-btn"
                        disabled={refreshLocked}
                        onclick={() => void refreshAccounts()}
                      >
                        {#if busyRefresh}
                          {t('settings.account.refreshing')}
                        {:else if av.failed}
                          {t('settings.account.retry')}
                        {:else}
                          {t('settings.account.refresh')}
                        {/if}
                      </button>
                      <button class="settings-btn" onclick={disconnect}>
                        {t('settings.account.disconnect')}
                      </button>
                    </div>
                  </div>
                  {#if av.notes.length > 0 || (av.failed && av.card === 'account' && accountError)}
                    <div class="acct-notes">
                      {#if av.failed && av.card === 'account' && accountError}
                        <!-- The list below is from the last good discovery. -->
                        <p class="acct-note warn" role="status">{errText(accountError)}</p>
                      {/if}
                      {#each av.notes as n (n.key)}
                        <p class="acct-note" class:warn={n.key !== 'account.needsChoice'}>
                          {t(n.key, n.vars)}
                        </p>
                      {/each}
                    </div>
                  {/if}
                </section>
                </div>
                {#if av.list.length > 0}
                  <div class="set-col">
                  <h4 class="set-group-label">{t('settings.account.others')}</h4>
                  <section class="set-group acct-list">
                    {@render accountGroups(av.groups, av.selectedId)}
                  </section>
                  </div>
                {/if}
                </div>
              {:else if settingsSection === 'about'}
                <div class="set-cols">
                <div class="set-col">
                <section class="set-group">
                  <div class="set-row upd-row">
                    <div class="set-row-text">
                      <div class="set-row-title">
                        eCoda {updateState?.currentVersion ?? appInfo?.version ?? '…'}
                      </div>
                      {#if updUi.tone === 'error'}
                        <p class="settings-hint upd-error">{updErrorText ?? t('err.lead.updater')}</p>
                      {:else if updUi.line}
                        <p class="settings-line upd-line" class:accent={updUi.tone === 'accent'}>
                          {t(updUi.line.key, updUi.line.vars)}{#if updUi.showRecommended}<span
                              class="upd-rec"> · {t('settings.update.recommended')}</span
                            >{/if}
                        </p>
                      {/if}
                      {#if updUi.recommendedReason}
                        <p class="upd-reason">{updUi.recommendedReason}</p>
                      {/if}
                      {#if updUi.progress !== null}
                        <div
                          class="upd-progress"
                          role="progressbar"
                          aria-label={t('settings.update.downloading', {
                            version: updateState?.version ?? '',
                            percent: updUi.progress
                          })}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={updUi.progress}
                        >
                          <div class="upd-progress-fill" style:width="{updUi.progress}%"></div>
                        </div>
                      {/if}
                      {#if updUi.hint}
                        <p class="settings-hint">{updHintText(updUi.hint)}</p>
                      {/if}
                    </div>
                    {#if updUi.primary || updUi.secondary}
                      <div class="set-row-ctl upd-btns">
                        {#if updUi.primary}
                          {@const p = updUi.primary}
                          <button
                            class="settings-btn primary"
                            disabled={updUi.busy}
                            onclick={() => void runUpdateAction(p.action)}
                          >
                            {t(p.labelKey, { version: updateState?.version ?? '' })}
                          </button>
                        {/if}
                        {#if updUi.secondary}
                          {@const s = updUi.secondary}
                          <button
                            class="settings-btn"
                            disabled={updUi.busy}
                            onclick={() => void runUpdateAction(s.action)}
                          >
                            {t(s.labelKey)}
                          </button>
                        {/if}
                      </div>
                    {/if}
                  </div>
                </section>

                <section class="set-group">
                  <div class="set-row">
                    <div class="set-row-text">
                      <div class="set-row-title">
                        {t('settings.ytdlp.title', {
                          version: ytdlpInfo?.active ?? t('settings.ytdlp.unknown')
                        })}
                      </div>
                      {#if ytdlpChecking}
                        <p class="settings-hint">{t('settings.ytdlp.checking')}</p>
                      {:else if ytdlpResult?.kind === 'updated'}
                        <p class="settings-hint">
                          {t('settings.ytdlp.updated', { version: ytdlpResult.version })}
                        </p>
                      {:else if ytdlpResult?.kind === 'up-to-date'}
                        <p class="settings-hint">{t('settings.ytdlp.upToDate')}</p>
                      {:else if ytdlpResult?.kind === 'error'}
                        <p class="settings-hint upd-error">
                          {ytdlpError ? errText(ytdlpError) : ytdlpResult.message}
                        </p>
                      {:else}
                        <p class="settings-hint">
                          {t('settings.ytdlp.hint')}
                          {ytdlpInfo?.checkedAt
                            ? t('settings.ytdlp.lastCheck', { when: formatCheckedAt(ytdlpInfo.checkedAt) })
                            : t('settings.ytdlp.never')}
                        </p>
                      {/if}
                    </div>
                    <div class="set-row-ctl">
                      <button class="settings-btn" onclick={checkYtdlpNow} disabled={ytdlpChecking}>
                        {ytdlpChecking ? t('settings.ytdlp.checkingBtn') : t('settings.ytdlp.check')}
                      </button>
                    </div>
                  </div>
                </section>
                </div>

                {#snippet logCtl()}
                  <button class="settings-btn" onclick={() => openInExplorer('log')}>
                    {t('settings.log.open')}
                  </button>
                {/snippet}
                {#snippet sourceCtl()}
                  {#if appInfo?.repoUrl}
                    <a class="set-link" href={appInfo.repoUrl} target="_blank" rel="noreferrer">
                      {appInfo.repoUrl.replace(/^https?:\/\//, '')}
                    </a>
                  {/if}
                {/snippet}
                {#snippet licenseCtl()}
                  <span class="set-value">AGPL-3.0-or-later</span>
                {/snippet}
                <div class="set-col">
                <section class="set-group">
                  {@render setRow(t('settings.log.title'), t('settings.log.hint'), logCtl)}
                  <details class="set-paths">
                    <summary>{t('settings.paths.title')}</summary>
                    <ul class="diag-list">
                      <li>
                        <span class="diag-label">{t('settings.diag.userData')}</span>
                        <code>{appInfo?.userData ?? '…'}</code>
                        <button class="settings-btn small" onclick={() => openInExplorer('userData')}>
                          {t('settings.diag.open')}
                        </button>
                      </li>
                      <li>
                        <span class="diag-label">{t('settings.diag.cache')}</span>
                        <code>{appInfo?.offlineDir ?? '…'}</code>
                        <button class="settings-btn small" onclick={() => openInExplorer('offline')}>
                          {t('settings.diag.open')}
                        </button>
                      </li>
                      <li>
                        <span class="diag-label">{t('settings.diag.logFile')}</span>
                        <code>{appInfo?.logPath ?? '…'}</code>
                        <button class="settings-btn small" onclick={() => openInExplorer('log')}>
                          {t('settings.diag.open')}
                        </button>
                      </li>
                    </ul>
                  </details>
                  {@render setRow(t('settings.source'), null, sourceCtl)}
                  {@render setRow(t('settings.license'), null, licenseCtl)}
                </section>

                {#snippet donateCtl()}
                  <button
                    class="settings-btn donate"
                    onclick={() => window.open('https://ko-fi.com/erneywhite', '_blank')}
                  >
                    {t('settings.donate.kofi')}
                  </button>
                {/snippet}
                <section class="set-group">
                  {@render setRow(t('settings.donate.title'), t('settings.donate.hint'), donateCtl)}
                </section>
                </div>
                </div>

                <p class="settings-sig">
                  © 2026 Erney White ·
                  <a href="https://github.com/erneywhite/eCoda" target="_blank" rel="noreferrer">
                    github.com/erneywhite/eCoda
                  </a>
                </p>
              {/if}
            </div>
          </div>
        {:else if view === 'library'}
          <!-- Phase B native: page-proxy signs InnerTube calls so we get
               the real authenticated library response, then we render the
               cards ourselves with the same grid as Home. -->
          {#if libraryLoading}
            <div class="skel-page" role="status" aria-busy="true">
              <span class="sr-only">{t('common.loading')}</span>
              <span class="skel skel-heading" aria-hidden="true"></span>
              {@render skelCards(12, false)}
            </div>
          {:else if libraryError}
            <p class="status error" role="alert">{errText(libraryError)}</p>
            <button onclick={() => void loadLibraryData({ force: true })}>{t('home.retry')}</button>
          {:else if libraryPlaylists && libraryPlaylists.items.length > 0}
            <div class="section">
              <h3>{t('library.myPlaylists')}</h3>
              <div class="grid">
                {#each libraryPlaylists.items as item, ii (ii + ':' + item.id)}
                  <button class="card-tile" onclick={() => openCard(item)}>
                    <div
                      class="tile-thumb"
                      style:background-image={item.thumbnail
                        ? `url("${item.thumbnail}")`
                        : 'none'}
                    ></div>
                    {#if !isLikedMusicId(item.id)}
                      <span
                        class="card-pin"
                        class:pinned={isPinned(item.id)}
                        role="button"
                        tabindex="0"
                        aria-label={isPinned(item.id) ? t('playlist.pinned') : t('playlist.pin')}
                        title={isPinned(item.id)
                          ? t('playlist.pinTitle.remove')
                          : t('playlist.pinTitle.add')}
                        onclick={(e) => {
                          e.stopPropagation()
                          void togglePinFromItem(item)
                        }}
                        onkeydown={(e) => {
                          if (activatesSpan(e.key, focusFromPointer)) {
                            e.preventDefault()
                            e.stopPropagation()
                            void togglePinFromItem(item)
                          }
                        }}
                      >
                        {#if isPinned(item.id)}
                          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                            <path d="M16 9V4l1-1V1H7v2l1 1v5l-2 2v2h5v7l1 1 1-1v-7h5v-2l-2-2z" />
                          </svg>
                        {:else}
                          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                            <path d="M14 4v5l2 2v2h-5v7l-1 1-1-1v-7H4v-2l2-2V4H4V2h14v2h-2zm-2 0H8v5l-2 2h10l-2-2V4z"/>
                          </svg>
                        {/if}
                      </span>
                    {/if}
                    <div class="tile-title">
                      {isLikedMusicId(item.id) ? t('liked.music') : item.title}
                    </div>
                    <div class="tile-subtitle">
                      {isLikedMusicId(item.id) ? t('liked.music.subtitle') : item.subtitle}
                    </div>
                  </button>
                {/each}
              </div>
            </div>
          {:else if libraryPlaylists}
            {@render emptyState(EMPTY_ICONS.library, t('library.empty'), t('library.emptyText'), [
              { label: t('common.refresh'), onClick: () => void loadLibraryData({ force: true }), primary: true },
              { label: t('library.openYtm'), onClick: () => window.open('https://music.youtube.com/', '_blank') }
            ])}
          {/if}
        {/if}
      </section>
      </div>

      {#if npVisible && playing}
        <aside class="np-col" aria-label={t('np.label')}>
          <div class="np-top">
            {#if !isMac}{@render windowControls()}{/if}
          </div>
          <div class="np-scroll">
          <div class="np-label" title={playing.sourceListTitle ?? ''}>
            {#if playing.cursor?.tail}
              {playing.sourceListTitle
                ? t('np.labelFromSimilar', { title: playing.sourceListTitle })
                : t('np.labelSimilar')}
            {:else}
              {playing.sourceListTitle
                ? t('np.labelFrom', { title: playing.sourceListTitle })
                : t('np.label')}
            {/if}
          </div>
          <img
            class="np-col-cover"
            src={npCoverSrc}
            alt=""
            onerror={() => (npCoverHiFailedUrl = hiResThumb(playing?.thumbnail ?? ''))}
          />
          <div class="np-col-meta">
            <h2 class="np-col-title" title={playing.title}>{playing.title}</h2>
            {#if playingRow?.artistId}
              <button
                class="np-col-artist link"
                onclick={() => openArtist(playingRow!.artistId!)}
                title={playing.artist}
              >
                <span>{playing.artist}</span>
              </button>
            {:else}
              <div class="np-col-artist" title={playing.artist}>{playing.artist}</div>
            {/if}
          </div>
          <div class="np-col-actions">
            <button
              class="np-icon-btn"
              class:liked={playingLiked}
              onclick={() => void togglePlayingLikeFromBar()}
              aria-label={playingLiked ? t('like.remove') : t('like.add')}
              title={playingLiked ? t('like.remove') : t('like.add')}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill={playingLiked ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" /></svg>
            </button>
            <button class="np-pill" onclick={startRadioFromPlaying}>
              {t('ctx.startRadio')}
            </button>
          </div>
          <div class="np-queue">
            {@render upNextList()}
          </div>
          </div>
        </aside>
      {/if}
    </div>
  {/if}
  {/if}

    <!-- Resolving feedback moved onto the playing track's thumbnail (see
         .thumb.resolving in each row). The floating bar that used to
         live here was visually disconnected from anything the user
         clicked. Error stays as a banner since there's no row state to
         overlay it on. -->
    {#if playStatus === 'error' && playFailure && !miniMode}
      <div class="resolving-bar error" role="alert">
        <span class="err-text">{failureText(playFailure)}</span>
        <button class="err-btn" onclick={retryPlaybackFailure}>{t('err.retry')}</button>
        <button class="err-btn ghost" onclick={dismissPlaybackError}>{t('err.dismiss')}</button>
      </div>
    {/if}
    {#if authExpired && !miniMode}
      <div class="resolving-bar error" role="alert">
        <span class="err-text">{t('err.authExpired')}</span>
        <button class="err-btn" onclick={() => openSettings('account')}>{t('err.reconnect')}</button>
        <button class="err-btn ghost" onclick={() => (authExpired = null)}>{t('err.dismiss')}</button>
      </div>
    {/if}

    {#if playing}
      <div class="player-bar" style:display={miniMode ? 'none' : 'flex'}>
        <!-- Thin full-width progress strip flush to the top edge of the
             player bar (visually replaces the top border). Times live
             inline with the transport buttons below, the same way YT Music
             arranges them. -->
        <!-- The wrapper has a fixed visual height; the input is absolutely
             positioned and extends 10px above + below into the wrapper's
             padding so the clickable zone is ~25px without expanding the
             layout footprint. On hover the track grows a couple of px and
             the thumb fades in — all of that happens INSIDE the absolute
             input so nothing above or below shifts.

             No bind:value — onSeekInput / onSeekCommit read input.value
             from the DOM directly. Svelte 5's bind:value plus our own
             input/change handlers had undefined interleaving, which on
             a click (not drag) was committing the pre-click value to
             audioEl.currentTime and snapping playback to 0:00. -->
        <div class="seek-wrap">
          <input
            type="range"
            class="seek"
            min="0"
            max={duration || 0}
            step="0.5"
            value={currentTime}
            oninput={onSeekInput}
            onchange={onSeekCommit}
            onpointerup={endSeek}
            onpointercancel={endSeek}
            onlostpointercapture={endSeek}
            onblur={endSeek}
            disabled={!duration}
            style:--p="{duration ? (currentTime / duration) * 100 : 0}%"
            aria-label={t('player.seek')}
            aria-valuetext={`${fmtTime(currentTime)} / ${fmtTime(duration)}`}
          />
        </div>

        <div class="bottom-row">
          <div class="now-playing">
            <!-- Cover wrapper lets the previous + next cover overlap
                 briefly while {#key playing.id} swaps them, so a track
                 change reads as a soft crossfade rather than an
                 instant pop. -->
            <div class="np-cover-wrap">
              {#key playing.id}
                <div
                  class="np-cover"
                  style:background-image={`url("${thumbnailFor(playing.id, playing.thumbnail)}")`}
                  in:fade={{ duration: motion(260), easing: quintOut }}
                  out:fade={{ duration: motion(200) }}
                ></div>
              {/key}
            </div>
            <div class="np-meta">
              <div class="np-title" title={playing.title}>{playing.title}</div>
              {#if playingRow?.artistId}
                <button
                  class="np-artist link"
                  onclick={() => openArtist(playingRow!.artistId!)}
                  title={playing.artist}
                >
                  <span>{playing.artist}</span>
                </button>
              {:else}
                <div class="np-artist" title={playing.artist || playing.format}>
                  {playing.artist || playing.format}
                </div>
              {/if}
            </div>
            {#if playing.streamUrl}
              <button
                class="ctrl small like-bar"
                class:liked={playingLiked}
                onclick={() => void togglePlayingLikeFromBar()}
                aria-label={playingLiked ? t('like.remove') : t('like.add')}
                title={playingLiked ? t('like.remove') : t('like.add')}
              >
                <svg viewBox="0 0 24 24" width="20" height="20" fill={playingLiked ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" />
                </svg>
              </button>
            {/if}
          </div>

          <div class="transport-buttons">
            <!-- Shuffle toggle: leftmost, like YT Music. Active = accent
                 tint + filled dot under the icon. Persists across launches. -->
            <button
              class="ctrl small mode"
              class:active={shuffleMode}
              onclick={toggleShuffle}
              aria-pressed={shuffleMode}
              aria-label={t('player.shuffle')}
              title={t('player.shuffle')}
            >
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M16 4h4v4M4 20 20 4M16 20h4v-4M15 15l5 5M4 4l5 5" />
              </svg>
              {#if shuffleMode}
                <span class="mode-dot"></span>
              {/if}
            </button>
            <button class="ctrl" onclick={playPrev} aria-label={t('player.prev')} title={t('player.prev')}>
              <!-- skip_previous (material): vertical bar + leftward triangle -->
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                <path d="M6 6h2v12H6z" />
                <path d="M9.5 12 18 6v12z" />
              </svg>
            </button>
            <button
              class="ctrl play"
              onclick={togglePlay}
              aria-label={isPlaying ? t('player.pause') : t('player.play')}
              title={isPlaying ? t('player.pause') : t('player.play')}
            >
              {#if isPlaying}
                <!-- pause: two bars -->
                <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                  <path d="M6 5h4v14H6z" />
                  <path d="M14 5h4v14h-4z" />
                </svg>
              {:else}
                <!-- play: rightward triangle -->
                <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
              {/if}
            </button>
            <button
              class="ctrl"
              onclick={() => playNext()}
              aria-label={t('player.next')}
              title={t('player.next')}
            >
              <!-- skip_next (material): rightward triangle + vertical bar -->
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                <path d="M6 6v12l8.5-6z" />
                <path d="M16 6h2v12h-2z" />
              </svg>
            </button>
            <!-- Repeat cycle: off → all → one → off. Icon changes per
                 state; the small dot underneath shows non-off active. -->
            <button
              class="ctrl small mode"
              class:active={repeatMode !== 'off'}
              onclick={cycleRepeat}
              aria-pressed={repeatMode !== 'off'}
              aria-label={t('player.repeat.' + repeatMode)}
              title={t('player.repeat.' + repeatMode)}
            >
              {#if repeatMode === 'one'}
                <!-- repeat_one: loop arrows + "1" inside -->
                <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                  <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/>
                  <path d="M13 15V9h-1l-2 1v1h1.5v4H13z"/>
                </svg>
              {:else}
                <!-- repeat: loop arrows -->
                <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                  <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/>
                </svg>
              {/if}
              {#if repeatMode !== 'off'}
                <span class="mode-dot"></span>
              {/if}
            </button>
            <span class="time-inline">
              {fmtTime(currentTime)} / {fmtTime(duration)}
            </span>
          </div>

          <div class="player-extras">
            {#if playing.streamUrl}
              <button
                class="ctrl small dl"
                class:done={downloadedIds.has(playing.id)}
                class:busy={downloadingIds.has(playing.id)}
                onclick={() =>
                  toggleTrackDownload({
                    id: playing!.id,
                    title: playing!.title,
                    artist: playing!.artist,
                    duration: '',
                    thumbnail: playing!.thumbnail
                  })}
                aria-label={downloadedIds.has(playing.id)
                  ? t('track.dl.done')
                  : downloadingIds.has(playing.id)
                    ? t('track.dl.cancel')
                    : t('track.dl.idle')}
                title={downloadedIds.has(playing.id)
                  ? t('track.dl.done')
                  : downloadingIds.has(playing.id)
                    ? t('track.dl.cancel')
                    : t('track.dl.idle')}
              >
                {#if downloadingIds.has(playing.id)}
                  <!-- Same filling ring as the playlist row chip uses,
                       driven by the live percent from downloads:track-progress.
                       Hover fades the ring + shows a ✕ to make the cancel
                       affordance discoverable. -->
                  <span class="busy-content">
                    <svg class="dl-ring" viewBox="0 0 36 36" width="18" height="18">
                      <circle
                        cx="18"
                        cy="18"
                        r="15.9"
                        fill="none"
                        stroke="rgba(255,255,255,0.18)"
                        stroke-width="3"
                      />
                      <circle
                        cx="18"
                        cy="18"
                        r="15.9"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="3"
                        stroke-dasharray="{downloadPercent.get(playing.id) ?? 0}, 100"
                        transform="rotate(-90 18 18)"
                        stroke-linecap="round"
                      />
                    </svg>
                  </span>
                  <span class="cancel-x" aria-hidden="true">✕</span>
                {:else if downloadedIds.has(playing.id)}
                  <!-- ✓ filled checkmark -->
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
                {:else}
                  <!-- ↓ download arrow -->
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14" /></svg>
                {/if}
              </button>
            {/if}
            {#if !npVisible}
              <button
                class="ctrl small queue-btn"
                class:active={queueOpen}
                onclick={() => (queueOpen = !queueOpen)}
                aria-label={t('player.queue')}
                aria-expanded={queueOpen}
                title={t('player.queue')}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 6h12M4 12h12M4 18h7M17 15v6l5-3z" />
                </svg>
              </button>
            {/if}
            <button
              class="ctrl small"
              onclick={() => void window.api.window.enterMini('compact')}
              aria-label={t('mini.enter')}
              title={t('mini.enter')}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <rect x="12" y="12" width="6" height="4" rx="1" />
              </svg>
            </button>
          <div class="volume" use:volumeWheel>
            <button
              class="ctrl small"
              onclick={toggleMute}
              aria-label={muted || volume === 0 ? t('player.unmute') : t('player.mute')}
              title={muted || volume === 0 ? t('player.unmute') : t('player.mute')}
            >
              {#if muted || volume === 0}
                <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"
                  ><path
                    d="M3 9v6h4l5 5V4L7 9H3zm13.59 3L20 8.41 18.59 7 15 10.59 11.41 7 10 8.41 13.59 12 10 15.59 11.41 17 15 13.41 18.59 17 20 15.59z"
                  /></svg
                >
              {:else if volume > 0.5}
                <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"
                  ><path
                    d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05A4.5 4.5 0 0 0 16.5 12zM14 3.23v2.06A7 7 0 0 1 14 18.71v2.06A9 9 0 0 0 14 3.23z"
                  /></svg
                >
              {:else}
                <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"
                  ><path d="M7 9v6h4l5 5V4l-5 5H7zm9.5 3A4.5 4.5 0 0 0 14 7.97v8.05A4.5 4.5 0 0 0 16.5 12z" /></svg
                >
              {/if}
            </button>
            <input
              type="range"
              class="vol"
              min="0"
              max="1"
              step="0.01"
              value={muted ? 0 : volume}
              oninput={onVolumeInput}
              style:--p="{(muted ? 0 : volume) * 100}%"
              aria-label={t('player.volume')}
              aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)}%`}
            />
          </div>
          </div>
        </div>

        <!-- Two audio elements so we can crossfade between tracks.
             `activeAudioKey` says which one is the logical "current"
             player; the other is silent unless a fade is in progress.
             Both are always mounted (no {#if playing.streamUrl})
             because tearing one down mid-fade would chop the audio. -->
        <!-- crossorigin is set to 'anonymous' ONLY when the equalizer is
             on. Routing an element through Web Audio (MediaElementSource)
             taints + silences the output unless the media was fetched
             with CORS — and googlevideo doesn't send Access-Control-
             Allow-Origin natively, so main injects it via onHeadersReceived
             (+ on the media:// handler). We keep crossorigin OFF by
             default so a CORS hiccup can never break plain playback for
             users who don't touch the EQ; toggling EQ on reloads the
             active track so it re-fetches WITH the CORS request.
             onstalled/onwaiting log buffering hiccups to main.log — a
             cheap breadcrumb if the "lag" report recurs. -->
        <audio
          bind:this={audioElA}
          src={audioASrc}
          crossorigin={audioCors}
          onended={() => onAudioElementEnded('a')}
          onplay={() => onAudioElementPlay('a')}
          onpause={() => onAudioElementPause('a')}
          onseeked={() => onAudioElementSeeked('a')}
          onloadedmetadata={() => onAudioElementLoaded('a')}
          ontimeupdate={() => onAudioElementTimeUpdate('a')}
          onstalled={() => onAudioStall('a', 'stalled')}
          onwaiting={() => onAudioStall('a', 'waiting')}
          onerror={() => onAudioElementError('a')}
          onplaying={() => onAudioPlaying('a')}
        ></audio>
        <audio
          bind:this={audioElB}
          src={audioBSrc}
          crossorigin={audioCors}
          onended={() => onAudioElementEnded('b')}
          onplay={() => onAudioElementPlay('b')}
          onpause={() => onAudioElementPause('b')}
          onseeked={() => onAudioElementSeeked('b')}
          onloadedmetadata={() => onAudioElementLoaded('b')}
          ontimeupdate={() => onAudioElementTimeUpdate('b')}
          onstalled={() => onAudioStall('b', 'stalled')}
          onwaiting={() => onAudioStall('b', 'waiting')}
          onerror={() => onAudioElementError('b')}
          onplaying={() => onAudioPlaying('b')}
        ></audio>
      </div>
      {#if queueOpen && !npVisible && !miniMode}
        <div class="queue-pop" role="dialog" aria-label={t('player.queue')} transition:fade={{ duration: motion(120) }}>
          {@render upNextList()}
        </div>
      {/if}
      <!-- Mini mode has no room for the error banner: a dot on the cover
           retries, its tooltip carries the text. -->
      {#snippet miniErrorDot()}
        {#if playStatus === 'error' && playFailure}
          <button
            class="mini-err-dot"
            onclick={retryPlaybackFailure}
            title={failureText(playFailure)}
            aria-label={t('err.miniDot')}
          ></button>
          <span class="sr-only" role="alert">{failureText(playFailure)}</span>
        {/if}
      {/snippet}
      <!-- Mini-player volume control: a mute button whose icon reflects the
           current volume/mute state, with a slider that slides out on hover.
           Reuses the SAME `volume`/`muted` state + handlers as the full bar
           (the $effect higher up applies them to the audio elements), so this
           is purely UI. The popup grows upward-left from the button so it
           never clips against the tiny mini-window edges. A snippet so both
           the compact and square layouts share one definition. -->
      {#snippet miniVolume(placement: 'up' | 'left')}
        <div
          class="mini-vol mini-vol-{placement}"
          class:open={miniVolOpen}
          use:volumeWheel
          role="group"
          onpointerenter={openMiniVol}
          onpointerleave={closeMiniVolSoon}
        >
          <button
            class="mini-btn"
            onclick={toggleMute}
            onfocus={openMiniVol}
            onblur={closeMiniVolSoon}
            title={muted || volume === 0 ? t('player.unmute') : t('player.mute')}
            aria-label={muted || volume === 0 ? t('player.unmute') : t('player.mute')}
          >
            {#if muted || volume === 0}
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.59 3L20 8.41 18.59 7 15 10.59 11.41 7 10 8.41 13.59 12 10 15.59 11.41 17 15 13.41 18.59 17 20 15.59z"/></svg>
            {:else if volume > 0.5}
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05A4.5 4.5 0 0 0 16.5 12zM14 3.23v2.06A7 7 0 0 1 14 18.71v2.06A9 9 0 0 0 14 3.23z"/></svg>
            {:else}
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7 9v6h4l5 5V4l-5 5H7zm9.5 3A4.5 4.5 0 0 0 14 7.97v8.05A4.5 4.5 0 0 0 16.5 12z"/></svg>
            {/if}
          </button>
          <div class="mini-vol-pop">
            <input
              type="range"
              class="vol mini-vol-slider"
              min="0"
              max="1"
              step="0.01"
              value={muted ? 0 : volume}
              oninput={onVolumeInput}
              onfocus={openMiniVol}
              onblur={closeMiniVolSoon}
              style:--p="{(muted ? 0 : volume) * 100}%"
              aria-label={t('player.volume')}
              aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)}%`}
            />
          </div>
        </div>
      {/snippet}
      {#if miniMode}
        <!-- Mini-player shell. Same `playing` state as the full UI,
             just rendered as either a horizontal pill (compact / A) or
             a cover-focused card (square / B). The whole shell is the
             drag region; interactive children (`.mini-btn`, the seek
             input) opt out via -webkit-app-region: no-drag. Audio
             element stays mounted inside the hidden player-bar above so
             playback isn't interrupted across the mode toggle.

             --seek-pct is a CSS custom property that drives the
             progress fill in the seek track's gradient — without it
             the track stayed flat-gray regardless of playback. -->
        <div
          class="mini-shell"
          class:layout-square={miniLayout === 'square'}
          style:--seek-pct={duration > 0 ? `${(currentTime / duration) * 100}%` : '0%'}
        >
          <!-- The playing cover, blurred, as the card's background — the
               same look as the main window. Painted under the content via
               the shell's isolation + z-index:-1, so no child's
               positioning changes (the volume popup relies on it). -->
          <div
            class="mini-backdrop"
            aria-hidden="true"
            style:background-image={coverUrl ? `url("${coverUrl}")` : 'none'}
          ></div>
          <!-- Thin seek strip at the very top of the shell — same role
               as the one on the full player bar. Renders as a block at
               the top so it's never clipped by overflow. -->
          <input
            type="range"
            class="mini-seek"
            min="0"
            max={Math.max(0, duration)}
            step="0.1"
            value={currentTime}
            aria-label={t('player.seek')}
            aria-valuetext={`${fmtTime(currentTime)} / ${fmtTime(duration)}`}
            oninput={onSeekInput}
            onchange={onSeekCommit}
            onpointerup={endSeek}
            onpointercancel={endSeek}
            onlostpointercapture={endSeek}
            onblur={endSeek}
          />
          {#if miniLayout === 'compact'}
            <!-- A: horizontal pill. Below the seek strip = a single row. -->
            <div class="mini-row">
              <div
                class="mini-cover-sm"
                style:background-image={`url("${thumbnailFor(playing.id, playing.thumbnail)}")`}
              >
                {@render miniErrorDot()}
              </div>
              <div class="mini-meta">
                <div class="mini-title" title={playing.title}>{playing.title}</div>
                <div class="mini-artist" title={playing.artist}>{playing.artist}</div>
              </div>
              <div class="mini-controls">
                <button class="mini-btn" onclick={() => void playPrev()} title={t('player.prev')} aria-label={t('player.prev')}>
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>
                </button>
                <button class="mini-btn mini-btn-primary" onclick={togglePlay} title={isPlaying ? t('player.pause') : t('player.play')} aria-label={isPlaying ? t('player.pause') : t('player.play')}>
                  {#if isPlaying}
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>
                  {:else}
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M9 5v14l11-7z"/></svg>
                  {/if}
                </button>
                <button class="mini-btn" onclick={() => void playNext()} title={t('player.next')} aria-label={t('player.next')}>
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 18l8.5-6L6 6zM16 6h2v12h-2z"/></svg>
                </button>
                {@render miniVolume('left')}
                <button
                  class="mini-btn mini-btn-like"
                  class:liked={playingLiked}
                  onclick={() => void togglePlayingLikeFromBar()}
                  title={playingLiked ? t('like.remove') : t('like.add')}
                  aria-label={playingLiked ? t('like.remove') : t('like.add')}
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d={playingLiked ? CTX_ICONS.like : CTX_ICONS.unlike}/></svg>
                </button>
                <button
                  class="mini-btn"
                  onclick={() => void window.api.window.setMiniLayout('square')}
                  title={t('mini.switchToSquare')}
                  aria-label={t('mini.switchToSquare')}
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z"/></svg>
                </button>
                <button
                  class="mini-btn"
                  onclick={() => void window.api.window.exitMini()}
                  title={t('mini.exit')}
                  aria-label={t('mini.exit')}
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M5 5h6V3H3v8h2zm14 0h-6V3h8v8h-2zM5 19h6v2H3v-8h2zm14 0h-6v2h8v-8h-2z"/></svg>
                </button>
              </div>
            </div>
          {:else}
            <!-- B: square cover-focused. Cover sized so the remaining
                 height comfortably fits the meta + transport row. -->
            <div class="mini-square-top">
              <button
                class="mini-btn mini-btn-bare"
                onclick={() => void window.api.window.setMiniLayout('compact')}
                title={t('mini.switchToCompact')}
                aria-label={t('mini.switchToCompact')}
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M3 5h18v6H3zm0 8h18v6H3z"/></svg>
              </button>
              <button
                class="mini-btn mini-btn-bare"
                onclick={() => void window.api.window.exitMini()}
                title={t('mini.exit')}
                aria-label={t('mini.exit')}
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M5 5h6V3H3v8h2zm14 0h-6V3h8v8h-2zM5 19h6v2H3v-8h2zm14 0h-6v2h8v-8h-2z"/></svg>
              </button>
            </div>
            <div class="mini-cover-lg-wrap">
              <button
                class="mini-cover-lg"
                onclick={togglePlay}
                style:background-image={`url("${thumbnailFor(playing.id, playing.thumbnail)}")`}
                title={isPlaying ? t('player.pause') : t('player.play')} aria-label={isPlaying ? t('player.pause') : t('player.play')}
              >
                <span class="mini-cover-overlay" aria-hidden="true">
                  {#if isPlaying}
                    <svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>
                  {:else}
                    <svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor"><path d="M9 5v14l11-7z"/></svg>
                  {/if}
                </span>
              </button>
              {@render miniErrorDot()}
            </div>
            <div class="mini-meta-square">
              <div class="mini-title" title={playing.title}>{playing.title}</div>
              <div class="mini-artist" title={playing.artist}>{playing.artist}</div>
            </div>
            <div class="mini-controls mini-controls-square">
              <button class="mini-btn" onclick={() => void playPrev()} title={t('player.prev')} aria-label={t('player.prev')}>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>
              </button>
              <button class="mini-btn mini-btn-primary" onclick={togglePlay} title={isPlaying ? t('player.pause') : t('player.play')} aria-label={isPlaying ? t('player.pause') : t('player.play')}>
                {#if isPlaying}
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>
                {:else}
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M9 5v14l11-7z"/></svg>
                {/if}
              </button>
              <button class="mini-btn" onclick={() => void playNext()} title={t('player.next')} aria-label={t('player.next')}>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M6 18l8.5-6L6 6zM16 6h2v12h-2z"/></svg>
              </button>
              <button
                class="mini-btn mini-btn-like"
                class:liked={playingLiked}
                onclick={() => void togglePlayingLikeFromBar()}
                title={playingLiked ? t('like.remove') : t('like.add')}
                aria-label={playingLiked ? t('like.remove') : t('like.add')}
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d={playingLiked ? CTX_ICONS.like : CTX_ICONS.unlike}/></svg>
              </button>
              {@render miniVolume('up')}
            </div>
          {/if}
        </div>
      {/if}
    {/if}

  <!-- Floating context menu: rendered at the document root so its
       fixed-position offset (set from MouseEvent client coords)
       isn't clipped by a parent's overflow:hidden. Outside-click
       and ESC dismissal live in onMount. -->
  {#if ctxMenu}
    <div
      class="ctx-menu"
      class:kbd={ctxKbd}
      role="menu"
      tabindex="-1"
      bind:this={ctxMenuEl}
      style:left="{ctxMenu.x}px"
      style:top="{ctxMenu.y}px"
      onkeydown={onCtxMenuKeyDown}
      transition:scale={{ duration: motion(130), start: 0.94, opacity: 0, easing: quintOut }}
    >
      {#each ctxMenu.items as item}
        <button
          class="ctx-item"
          class:danger={item.danger}
          role="menuitem"
          disabled={item.disabled}
          onpointermove={(e) => {
            // The hovered item takes focus, so hover and keyboard share one
            // highlight and Enter acts on what is highlighted.
            ctxKbd = false
            const el = e.currentTarget
            if (!el.disabled && document.activeElement !== el) el.focus({ preventScroll: true })
          }}
          onclick={() => {
            item.onSelect()
            closeCtxMenu(true)
          }}
        >
          {#if item.iconPath}
            <span class="ctx-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                <path d={item.iconPath} />
              </svg>
            </span>
          {/if}
          <span class="ctx-label">{item.label}</span>
        </button>
      {/each}
    </div>
  {/if}

  <!-- Add-to-playlist modal — opened from a track's right-click menu.
       Compact + window-size-adaptive: the tile grid uses auto-fill so it
       reflows from 2 to N columns as the window widens, a search box
       filters by name, and a "Show all" toggle keeps the initial height
       small for a windowed player. Recents float to the top when no
       search is active. -->
  {#if addModal}
    {@const visible = filteredAddPlaylists(addModal)}
    {@const collapsed = !addModal.showAll && !addModal.query.trim()}
    {@const shown = collapsed ? visible.slice(0, ADD_MODAL_COLLAPSED_COUNT) : visible}
    {@const hiddenCount = visible.length - shown.length}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="add-backdrop"
      onclick={(e) => {
        if (e.target === e.currentTarget) closeAddToPlaylist()
      }}
    >
      <div
        class="add-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-modal-title"
        tabindex="-1"
        data-dialog="add"
        bind:this={addCardEl}
        use:dialogFocus={{ initial: '.add-search, .add-tile:not(:disabled)', fallback: 'node' }}
      >
        <div class="add-head">
          <div class="add-title" id="add-modal-title">{t('addModal.title')}</div>
          <button class="add-close" onclick={closeAddToPlaylist} aria-label={t('addModal.close')}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
              <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
            </svg>
          </button>
        </div>
        <!-- Track being added — small reminder of what this affects. -->
        <div class="add-track">
          <img class="add-track-cover" src={addModal.track.thumbnail} alt="" />
          <div class="add-track-meta">
            <div class="add-track-title">{addModal.track.title}</div>
            <div class="add-track-artist">{addModal.track.artist}</div>
          </div>
        </div>

        {#if addModal.loading}
          <div class="add-loading"><div class="spinner"></div></div>
        {:else if addModal.playlists.length === 0}
          <p class="add-empty">{t('addModal.empty')}</p>
        {:else}
          <!-- Search filter — only worth showing once there are enough
               playlists that scanning the grid is slower than typing. -->
          {#if addModal.playlists.length > ADD_MODAL_COLLAPSED_COUNT}
            <input
              class="add-search"
              type="text"
              bind:value={addModal.query}
              placeholder={t('addModal.search')}
              aria-label={t('addModal.search')}
            />
          {/if}

          {#if visible.length === 0}
            <p class="add-empty">{t('addModal.noMatch')}</p>
          {:else}
            <div class="add-grid">
              {#each shown as p, pi (pi + ':' + p.id)}
                {@const busy = addModal.busyId === p.id}
                <button
                  class="add-tile"
                  disabled={addModal.busyId != null}
                  onclick={() => void addTrackToPlaylist(p)}
                  title={p.title}
                >
                  <div class="add-tile-cover">
                    {#if p.thumbnail}
                      <img src={p.thumbnail} alt="" />
                    {:else}
                      <div class="add-tile-placeholder">
                        <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                          <path d="M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 16h8v-2H3v2zM17 6v8.18c-.31-.11-.65-.18-1-.18-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3V8h3V6h-5z" />
                        </svg>
                      </div>
                    {/if}
                    <!-- Overlay: spinner while this tile's add is in flight. -->
                    {#if busy}
                      <div class="add-tile-overlay"><span class="spinner spinner-inline"></span></div>
                    {/if}
                  </div>
                  <div class="add-tile-title">{p.title}</div>
                </button>
              {/each}
            </div>

            <!-- Show all / less — only when collapsing actually hides tiles. -->
            {#if collapsed && hiddenCount > 0}
              <button class="add-more" onclick={() => (addModal!.showAll = true)}>
                {t('addModal.showAll', { count: hiddenCount })}
              </button>
            {:else if addModal.showAll && !addModal.query.trim() && visible.length > ADD_MODAL_COLLAPSED_COUNT}
              <button class="add-more" onclick={() => (addModal!.showAll = false)}>
                {t('addModal.showLess')}
              </button>
            {/if}
          {/if}
        {/if}
      </div>
    </div>
  {/if}

  <!-- Toast: bottom-centre, above the player bar (bottom of the card in mini
       mode). The live region stays mounted so screen readers announce each
       new message; only the visible pill comes and goes. -->
  <!-- Keyed on the timestamp: the same text posted twice is a new node,
       so it is announced again. In the compact mini pill (108px tall) the
       pill would cover the title line, so it is only announced there. -->
  <div class="toast-live" role="status" aria-live="polite">
    {#if toast}
      {#key toast.ts}
        <div class="toast" class:toast-sr={miniMode && miniLayout === 'compact'}>{toast.msg}</div>
      {/key}
    {/if}
  </div>

  <!-- Rendered before the confirm and access dialogs on purpose: those
       share the backdrop z-index, so one opened while a chooser is up must
       come later in the DOM to sit on top (Escape closes them first). -->
  <!-- Account chooser: opens when the browser holds several accounts and
       none is chosen yet, or (once per run) when the chosen one is gone.
       Never over the mini-player; it waits until mini mode ends. -->
  {#if profileChooser && profileState && !miniMode}
    <!-- Profile step: which browser profile to take cookies from. It goes
         first; the account step (if any) shows once this one closes. -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="confirm-backdrop"
      onclick={(e) => {
        if (e.target === e.currentTarget) closeProfileChooser()
      }}
    >
      <div
        class="confirm-card acct-chooser"
        role="dialog"
        aria-modal="true"
        aria-labelledby="prof-chooser-title"
        tabindex="-1"
        data-dialog="profile"
        bind:this={profChooserEl}
        use:dialogFocus={{ initial: ['.acct-row[aria-pressed="true"]:not(:disabled)', '.acct-row:not(:disabled)'], fallback: 'node' }}
      >
        <h3 class="access-title" id="prof-chooser-title">
          {t('profile.chooser.title', { browser: profBrowser })}
        </h3>
        <div class="confirm-message">
          {#if profileChooser === 'missing' && profileState.profiles.length === 0}
            {t('profile.chooser.missingNoneBody', { name: profileState.selectedName ?? '?', browser: profBrowser })}
          {:else if profileChooser === 'missing'}
            {t('profile.chooser.missingBody', { name: profileState.selectedName ?? '?' })}
          {:else}
            {t('profile.chooser.body', { browser: profBrowser })}
          {/if}
        </div>
        {#if profileState.profiles.length > 0}
          <div class="acct-chooser-list">
            {#each profileState.profiles as p (p.id)}
              {@render profileRow(p, profView.selectedId)}
            {/each}
          </div>
        {/if}
        <div class="confirm-actions">
          <button class="confirm-btn cancel" onclick={closeProfileChooser}>
            {t('account.chooser.later')}
          </button>
        </div>
      </div>
    </div>
  {:else if accountChooser && accountState && !miniMode}
    {@const browser = browserName(connectedBrowser)}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="confirm-backdrop"
      onclick={(e) => {
        if (e.target === e.currentTarget) closeAccountChooser()
      }}
    >
      <div
        class="confirm-card acct-chooser"
        role="dialog"
        aria-modal="true"
        aria-labelledby="acct-chooser-title"
        tabindex="-1"
        data-dialog="account"
        bind:this={acctChooserEl}
        use:dialogFocus={{ initial: ['.acct-row[aria-pressed="true"]:not(:disabled)', '.acct-row:not(:disabled)'], fallback: 'node' }}
      >
        <h3 class="access-title" id="acct-chooser-title">{t('account.chooser.title')}</h3>
        <div class="confirm-message">
          {accountChooser === 'missing'
            ? t('account.chooser.missingBody', { name: accountState.selectedName ?? '?', browser })
            : t('account.chooser.body', { browser })}
        </div>
        <div class="acct-chooser-list">
          {@render accountGroups(acctView.groups, acctView.selectedId)}
        </div>
        <div class="confirm-actions">
          <button class="confirm-btn cancel" onclick={closeAccountChooser}>
            {t('account.chooser.later')}
          </button>
        </div>
      </div>
    </div>
  {/if}

  <!-- Confirm dialog — Promise-based replacement for native confirm().
       Backdrop dims everything; centred glass card matches Settings
       look. ESC = cancel (wired in onMount alongside the ctx-menu
       handler), click on backdrop also cancels. -->
  {#if confirmDialog}
    {#key confirmDialog.id}
    <!-- Backdrop click cancels; ESC handled globally in onMount's
         onWindowKeyDown so the dialog itself only needs the visual
         shell, the buttons handle their own keyboard. -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="confirm-backdrop"
      onclick={(e) => {
        if (e.target === e.currentTarget) closeConfirm(false)
      }}
    >
      <div
        class="confirm-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-message"
        tabindex="-1"
        data-dialog="confirm"
        use:dialogFocus={{ initial: '.confirm-btn.cancel' }}
      >
        <div class="confirm-message" id="confirm-message">{confirmDialog.message}</div>
        <div class="confirm-actions">
          <button class="confirm-btn cancel" onclick={() => closeConfirm(false)}>
            {confirmDialog.cancelLabel}
          </button>
          <button
            class="confirm-btn ok"
            class:danger={confirmDialog.danger}
            onclick={() => closeConfirm(true)}
          >
            {confirmDialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
    {/key}
  {/if}

  <!-- macOS Full Disk Access prompt. macOS gives apps no way to request
       FDA with a system dialog, so this explains why it's needed and
       deep-links to the right Settings pane; the grant only reliably
       applies after a restart, hence the relaunch button. -->
  {#if accessDialog}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="confirm-backdrop"
      onclick={(e) => {
        if (e.target === e.currentTarget) accessDialog = null
      }}
    >
      <div
        class="confirm-card access-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="access-title"
        aria-describedby="access-body"
        tabindex="-1"
        data-dialog="access"
        use:dialogFocus={{ initial: '.confirm-btn.ok' }}
      >
        <h3 class="access-title" id="access-title">{t('access.title')}</h3>
        <div class="confirm-message" id="access-body">{t('access.body', { browser: accessDialog.browser })}</div>
        <div class="confirm-actions">
          <button class="confirm-btn cancel" onclick={() => (accessDialog = null)}>
            {t('access.later')}
          </button>
          <button class="confirm-btn" onclick={relaunchApp}>
            {t('access.relaunch')}
          </button>
          <button class="confirm-btn ok" onclick={openAccessSettings}>
            {t('access.openSettings')}
          </button>
        </div>
      </div>
    </div>
  {/if}

</main>

<style>
  /* Accent — applyPalette() rewrites these from the playing cover at
     runtime (cover-palette.ts). The values here are the brand violet,
     shown on first paint and whenever nothing is loaded. */
  :global(:root) {
    --accent: #c97df6;
    --accent-2: #ff6dc8;
    --accent-rgb: 201, 125, 246;
    --cover-blur: 90px;
    --cover-dim: 0.5;
  }

  /* Custom scrollbars everywhere — the default Windows ones are grey
     chunks that don't match the glass aesthetic. Thin, mostly transparent,
     lights up on hover. Firefox gets equivalent values via scrollbar-*. */
  :global(*) {
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.18) transparent;
  }
  :global(::-webkit-scrollbar) {
    width: 10px;
    height: 10px;
  }
  :global(::-webkit-scrollbar-track) {
    background: transparent;
  }
  :global(::-webkit-scrollbar-thumb) {
    background: rgba(255, 255, 255, 0.14);
    border-radius: 999px;
    border: 2px solid transparent;
    background-clip: padding-box;
  }
  :global(::-webkit-scrollbar-thumb:hover) {
    background: rgba(var(--accent-rgb), 0.45);
    background-clip: padding-box;
  }
  :global(::-webkit-scrollbar-corner) {
    background: transparent;
  }

  /* Window background. Base layer: near-black with one soft brand-violet
     glow, which is all you see while nothing is loaded. Over it, the
     .cover-backdrop: the playing cover blown up and blurred until only its
     colours remain, then shaded towards the bottom so text stays legible.
     Both pinned to the viewport. */
  :global(body) {
    position: relative;
  }
  :global(body)::before {
    content: '';
    position: fixed;
    inset: 0;
    background:
      radial-gradient(1100px 560px at 18% -12%, rgba(201, 125, 246, 0.22), transparent 70%),
      var(--surface-base);
    z-index: -2;
    pointer-events: none;
  }
  .cover-backdrop {
    position: fixed;
    inset: 0;
    z-index: -1;
    overflow: hidden;
    pointer-events: none;
  }
  /* Overhang = 3× the blur radius on every side: blur pulls transparency
     in from the image edge, and a %-based overhang left a dark vignette
     in narrower windows. */
  .cover-backdrop-img {
    position: absolute;
    left: calc(-3 * var(--cover-blur));
    top: calc(-3 * var(--cover-blur));
    width: calc(100% + 6 * var(--cover-blur));
    height: calc(100% + 6 * var(--cover-blur));
    object-fit: cover;
    filter: blur(var(--cover-blur)) saturate(1.4) brightness(var(--cover-dim));
    will-change: opacity;
  }
  .cover-backdrop-shade {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      180deg,
      rgba(12, 10, 16, 0.22) 0%,
      rgba(12, 10, 16, 0.45) 60%,
      rgba(12, 10, 16, 0.85) 100%
    );
  }

  main {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }

  /* ---- mini-player ------------------------------------------------------- */

  /* Container — also the OS-level drag region. Backdrop is intentionally
     a touch transparent (alpha 0.78) so when the user has the mini
     widget pinned in a corner, whatever they're working on still reads
     through. Heavy blur + a thin accent-tinted border keeps it legible
     against busy backgrounds anyway. */
  .mini-shell {
    /* Fills the whole window edge-to-edge — no inset, no border-radius.
       The window itself is opaque + rectangular; rounding the shell
       would just leave dark body-coloured triangles in the corners. */
    position: fixed;
    inset: 0;
    background: var(--surface-base);
    color: #ffffff;
    isolation: isolate;
    -webkit-app-region: drag;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .mini-row {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    padding: 0.5rem 0.7rem;
    flex: 1;
    min-height: 0;
  }
  /* Square (B) layout — extra padding for the cover-meta-controls
     stack. The cover is sized below; everything else fits within the
     remaining height. */
  .mini-shell.layout-square {
    padding: 0;
    gap: 0;
  }

  .mini-cover-sm {
    position: relative;
    flex: 0 0 auto;
    width: 56px;
    height: 56px;
    border-radius: 9px;
    background-color: #0e0a16;
    background-position: center;
    background-size: cover;
    background-repeat: no-repeat;
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.45);
  }
  .mini-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }
  .mini-meta-square {
    text-align: center;
    padding: 0 0.6rem;
    margin-top: 0.3rem;
    flex: 0 0 auto;
  }
  .mini-title {
    color: #ffffff;
    font-size: 0.86rem;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mini-artist {
    color: var(--ink-2);
    font-size: 0.74rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .mini-controls {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 0.15rem;
  }
  .mini-controls-square {
    justify-content: center;
    gap: 0.4rem;
    padding: 0.4rem 0;
    flex: 0 0 auto;
  }

  .mini-btn {
    -webkit-app-region: no-drag;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background 0.12s ease, color 0.12s ease, transform 0.1s ease;
  }
  .mini-btn:hover {
    background: rgba(255, 255, 255, 0.12);
    color: #ffffff;
  }
  .mini-btn:active {
    transform: scale(0.9);
  }
  .mini-btn-bare {
    width: 22px;
    height: 22px;
  }
  .mini-btn-like.liked {
    color: var(--accent);
  }
  .mini-btn-like:hover {
    color: #ffffff;
    background: rgba(255, 255, 255, 0.12);
  }
  .mini-backdrop {
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    background-size: cover;
    background-position: center;
    filter: blur(28px) saturate(1.4) brightness(0.45);
    /* blur pulls the edges in; overscale so they stay outside the card */
    transform: scale(1.3);
  }

  .mini-btn-primary {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: var(--ink-1);
    color: var(--surface-base);
  }
  .mini-btn-primary:hover {
    background: #ffffff;
    color: var(--surface-base);
  }

  /* Mini volume: a mute button with a slider that pops out on hover. The
     popup is absolutely positioned ABOVE the button (the mini window is only
     ~108px tall in compact mode, so a popup that grows upward is the only
     thing that reliably clears the window edges) and centred over it. Hidden
     by default; revealed on hover of the wrapper or keyboard focus within, so
     it's reachable without a mouse too. */
  .mini-vol {
    position: relative;
    display: inline-flex;
    -webkit-app-region: no-drag;
  }
  .mini-vol-pop {
    /* no-drag: without it the popup sits over the shell's drag region and
       eats its own pointer events (slider becomes undraggable). */
    -webkit-app-region: no-drag;
    position: absolute;
    opacity: 0;
    pointer-events: none;
    padding: 0.5rem 0.55rem;
    background: rgba(22, 19, 28, 0.98);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 10px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    transition: opacity 0.13s ease, transform 0.13s ease;
    z-index: 20;
  }
  /* "up" placement (square / B layout — tall window, room above the button):
     popup floats centred above the button. The padding-bottom bridge closes
     the gap to the button so the cursor never crosses bare drag-region
     between them (which would drop the pointerenter chain). */
  .mini-vol-up .mini-vol-pop {
    bottom: 100%;
    padding-bottom: 8px;
    left: 50%;
    transform: translateX(-50%) scaleY(0.6);
    transform-origin: bottom center;
  }
  .mini-vol-up.open .mini-vol-pop {
    transform: translateX(-50%) scaleY(1);
  }
  /* "left"/compact (A layout — short 108px window). The popup drops BELOW the
     volume button, anchored to its right edge and extending left, into the
     empty lower strip of the pill — so it no longer overlaps the play /
     prev / next buttons (which sit in the centre row, above it). padding-top
     bridges the gap to the button (drag-region: the cursor must never cross
     bare drag surface between button and popup or the pointerenter chain
     drops). */
  .mini-vol-left .mini-vol-pop {
    top: 100%;
    right: 0;
    /* Tight padding: the compact pill is only 108px tall, so the popup must
       fit in the ~33px strip below the button without clipping. padding-top
       doubles as the no-gap bridge to the button. */
    padding: 4px 8px;
    padding-top: 7px;
    transform: scaleY(0.6);
    transform-origin: top right;
  }
  .mini-vol-left.open .mini-vol-pop {
    transform: scaleY(1);
  }
  .mini-vol.open .mini-vol-pop {
    opacity: 1;
    pointer-events: auto;
  }
  /* Horizontal slider inside the popup — reuses the full-bar `.vol` track +
     thumb styling (3px gradient track, --p fill). Fixed 100px so the popup
     stays narrow enough to clear the mini window edges.
     NOTE: the selector is `.mini-vol-pop .mini-vol-slider`, NOT just
     `.mini-vol-slider` — paid for in blood. `.vol` (also a single class)
     sets `width: 100%` and is defined LATER in this file, so a bare
     `.mini-vol-slider { width: 100px }` lost the cascade tie-break and the
     slider collapsed to 0 width inside the auto-width popup (100% of nothing).
     The descendant selector bumps specificity so the fixed width wins. */
  .mini-vol-pop .mini-vol-slider {
    -webkit-app-region: no-drag;
    width: 100px;
    max-width: 100px;
  }
  /* The full-bar .vol hides its thumb until hover; in the popup the slider IS
     the point, so keep the thumb always visible for an obvious drag target. */
  .mini-vol-pop .mini-vol-slider::-webkit-slider-thumb {
    opacity: 1;
  }

  /* Top-of-shell seek strip. The element is 14px tall to give the
     mouse a comfortable click target; the VISIBLE track inside is
     only 4px (centred via the negative thumb margin). Progress fill
     is a gradient with stops anchored to --seek-pct, which the
     renderer updates via inline style on each timeupdate. */
  .mini-seek {
    -webkit-app-region: no-drag;
    appearance: none;
    width: 100%;
    height: 14px;
    margin: 0;
    background: transparent;
    cursor: pointer;
    border: none;
    outline: none;
    padding: 0;
    flex: 0 0 auto;
    /* Sits on top of any sibling so the click target isn't covered
       by the row's hit-test area. */
    position: relative;
    z-index: 2;
  }
  .mini-seek::-webkit-slider-runnable-track {
    height: 4px;
    background: linear-gradient(
      to right,
      var(--accent) 0%,
      var(--accent) var(--seek-pct, 0%),
      rgba(255, 255, 255, 0.14) var(--seek-pct, 0%),
      rgba(255, 255, 255, 0.14) 100%
    );
    border: none;
  }
  .mini-seek::-webkit-slider-thumb {
    appearance: none;
    width: 12px;
    height: 12px;
    /* Centre the thumb vertically on the 4px track. (12-4)/2 = 4px
       above + 4px below; negative margin-top pulls the thumb up. */
    margin-top: -4px;
    border-radius: 50%;
    background: var(--accent);
    border: none;
    cursor: pointer;
    box-shadow: 0 0 6px rgba(var(--accent-rgb), 0.7);
  }

  /* Square layout-specific extras. The drag-bar strip up top holds
     the toggle/exit buttons; cover is intentionally sized in px (not
     100% width / aspect-ratio) so the remaining height comfortably
     fits the meta + transport — when those were `aspect-ratio: 1/1`
     they consumed the full window height and pushed the rest off. */
  .mini-square-top {
    -webkit-app-region: drag;
    display: flex;
    justify-content: flex-end;
    gap: 0.2rem;
    padding: 0.25rem 0.4rem 0.2rem;
    flex: 0 0 auto;
  }
  /* Positioning parent for the error dot (the cover itself is a button). */
  .mini-cover-lg-wrap {
    position: relative;
    flex: 0 0 auto;
    align-self: center;
  }
  .mini-cover-lg {
    color: #ffffff;
    -webkit-app-region: no-drag;
    flex: 0 0 auto;
    align-self: center;
    width: 180px;
    height: 180px;
    border-radius: 12px;
    background-color: #0e0a16;
    background-position: center;
    background-size: cover;
    background-repeat: no-repeat;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.5);
    cursor: pointer;
    border: none;
    padding: 0;
    position: relative;
    overflow: hidden;
    transition: transform 0.2s ease;
  }
  .mini-cover-lg:hover {
    transform: scale(1.02);
  }
  .mini-cover-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.4);
    color: #ffffff;
    opacity: 0;
    transition: opacity 0.18s ease;
  }
  .mini-cover-lg:hover .mini-cover-overlay {
    opacity: 1;
  }

  header {
    display: flex;
    align-items: center;
    gap: 1rem;
    /* Whole header is the OS drag region for the frameless window — grab
       anywhere in the empty space to move the window, double-click to
       toggle maximize. Interactive children (.wordmark, .hist, .win-ctrl)
       opt out via -webkit-app-region: no-drag below. This MUST live on the
       base rule, not only the macOS override — otherwise the window can't
       be dragged at all on Windows. */
    -webkit-app-region: drag;
    /* Asymmetric padding: match .layout — header should sit above the
       sidebar with the same 1rem left gutter. Right side has zero
       padding because the window controls (.window-controls) hug the
       window's actual right edge; the right gutter is built into the
       controls' own internal padding. */
    padding: 1rem 0 0.7rem 1rem;
    flex-shrink: 0;
  }
  /* macOS draws its three traffic-light circles inside our drag region
     at the top-left (positioned via trafficLightPosition in main).
     Pad the header left so the wordmark + back/forward chips don't
     collide with them. ~78px clears the 70px-wide cluster.
     padding-top is bumped so the wordmark sits BELOW the traffic-
     lights vertically (otherwise they overlap on the same baseline,
     which reads as a collision); padding-bottom is trimmed so the
     total header height stays close to the Windows side.
     padding-right gives the back/forward + mini-player cluster a bit
     of breathing room from the window edge — on Windows our own
     close/min/max buttons provided that gutter; on macOS the traffic
     lights live on the left, so there's nothing on the right edge
     otherwise. */
  main.platform-mac header {
    /* Wordmark slot is exactly the sidebar width (200px). The 1rem
       padding-left matches `.layout`'s own padding so the wordmark
       slot lines up perfectly with the sidebar slot below — same
       left edge, same width, same centre line. */
    padding-left: 1rem;
    padding-top: 2.2rem;
    padding-bottom: 0.6rem;
    /* Right cluster (back / forward / mini-player) lines up with the
       right edge of the floating .player-bar below (`margin: 0 2rem
       1.2rem 1rem`). 2rem on both keeps a clean vertical line down
       the right side of the window. */
    padding-right: 2rem;
  }
  /* All interactive header elements must opt out of the drag region —
     otherwise clicks land as drag attempts and the buttons feel dead. */
  .wordmark,
  .hist,
  .win-ctrl,
  .top-search {
    -webkit-app-region: no-drag;
  }

  /* Wordmark image is the eCoda lettering — no need for a separate
     text "eCoda" alongside it.
     The slot is exactly the sidebar width (200px, see .layout's
     grid-template-columns) so the lettering's visual centre lines up
     with the sidebar's centre below — one vertical axis down the
     left side of the window. `object-fit: contain` centres the
     raccoon+lettering inside that box without distorting the aspect
     ratio. The current artwork is 3.05:1 (600×197), so at width 200
     the rendered image is 200×65.6 and naturally fills the sidebar's
     full visual width below. drop-shadow gives the neon halo. */
  .wordmark {
    width: 200px;
    height: 70px;
    object-fit: contain;
    object-position: center;
    display: block;
    filter: drop-shadow(0 0 18px rgba(180, 60, 240, 0.35));
  }

  .ghost {
    padding: 0.5rem 1rem;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 9px;
    background: transparent;
    color: var(--ink-2);
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
  }

  /* History (back / forward) controls — sit next to the disconnect button
     in the right side of the header. Disabled state reads dimmer. */
  .history-nav {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: none;
  }

  .hist {
    width: 34px;
    height: 34px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--scrim);
    color: var(--ink-1);
    display: inline-grid;
    place-items: center;
    cursor: pointer;
    transition: background var(--dur-base) var(--ease-out), color var(--dur-base) var(--ease-out);
  }

  .hist:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.14);
    color: #ffffff;
  }

  .hist:disabled {
    color: var(--ink-3);
    opacity: 0.6;
    cursor: default;
  }

  /* Custom window controls (minimize / maximize / close). Sized to
     match the back/forward .hist chips so the right cluster reads as
     a single row of equally-weighted controls rather than two
     full-height bars overpowering a pair of small circles next to them.
     Rounded squares (not circles) keep them visually distinct from the
     navigation pair while staying in the same family. Close keeps a
     pink-red hover — matches the app's existing danger palette
     (rgba(255, 60, 120, X)) rather than the louder Windows red. */
  .window-controls {
    display: flex;
    align-self: center;
    gap: 2px;
    margin-left: auto;
  }
  .win-ctrl {
    width: 36px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: var(--radius-xs);
    background: transparent;
    color: var(--ink-2);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }
  .win-ctrl:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
  }
  .win-ctrl:active {
    background: rgba(255, 255, 255, 0.14);
  }
  .win-ctrl.close:hover {
    background: rgba(232, 17, 35, 0.9);
    color: #ffffff;
  }
  .win-ctrl.close:active {
    background: #e63b56;
  }

  .ghost:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .card {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    max-width: 820px;
    margin: 0 2rem;
    padding: 1.5rem;
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 16px;
    background: rgba(255, 255, 255, 0.04);
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
  }

  h2 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.15rem;
    font-weight: 600;
    color: #ffffff;
  }

  h3 {
    margin: 0 0 0.7rem 0;
    font-family: var(--font-display);
    font-size: 1.1rem;
    color: #ffffff;
    font-weight: 600;
  }

  .hint {
    margin: 0;
    color: var(--ink-2);
    font-size: 0.92rem;
    line-height: 1.5;
  }

  .browsers {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
  }

  /* ---- layout ------------------------------------------------------------- */

  /* ---- shell (1.6.0) ---------------------------------------------------
     Three columns over the blurred cover: sidebar · centre (top bar +
     view) · "Now playing" (only while a track is loaded and the window
     is ≥ NP_COLUMN_MIN_WIDTH wide). No glass cards — the panels sit
     straight on the background, the column gets a light scrim. */
  .layout {
    display: grid;
    grid-template-columns: 232px minmax(0, 1fr);
    flex: 1;
    min-height: 0;
  }
  .layout:has(> .np-col) {
    grid-template-columns: 232px minmax(0, 1fr) clamp(300px, 24vw, 360px);
  }
  .sidebar {
    display: flex;
    flex-direction: column;
    /* Tighter in short windows so the pinned list doesn't get squeezed
       into a scroll box at the 560px minimum height. */
    gap: clamp(14px, 3.5vh, 28px);
    padding: 0 12px 16px 16px;
    min-height: 0;
  }
  /* The top padding lives on the brand block (a drag region), so the
     strip above the wordmark still moves the window. */
  .sidebar-brand {
    flex: none;
    padding-top: 18px;
    -webkit-app-region: drag;
  }
  /* macOS: the traffic lights sit top-left (trafficLightPosition in main);
     drop the wordmark below them — the strip around them stays draggable. */
  main.platform-mac .sidebar-brand {
    padding-top: 46px;
  }
  .sidebar-brand .wordmark {
    width: 150px;
    height: 49px;
    object-position: left center;
    -webkit-app-region: drag;
  }
  .side-nav {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .side-group {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-height: 0;
  }
  .side-label {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--ink-3);
    padding: 0 12px 6px;
  }

  .center {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  /* Top bar = drag region of the frameless window (buttons and the search
     field opt out via the no-drag list above). */
  .topbar {
    height: 64px;
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: 0 20px 0 32px;
    -webkit-app-region: drag;
  }
  /* Connect screen: keep the controls off the window's very edge. */
  header .window-controls {
    padding-right: 12px;
  }
  .top-search {
    flex: 0 1 460px;
    min-width: 0;
    height: 40px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    border-radius: 20px;
    background: rgba(0, 0, 0, 0.32);
    color: var(--ink-2);
    cursor: text;
    transition: box-shadow var(--dur-base) var(--ease-out);
  }
  .top-search:focus-within {
    box-shadow: 0 0 0 2px rgba(var(--accent-rgb), 0.7);
  }
  .top-search input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--ink-1);
    font-size: var(--text-md);
  }
  .top-search input::placeholder {
    color: var(--ink-3);
  }

  /* ---- "Now playing" column ---- */
  .np-col {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: rgba(0, 0, 0, 0.22);
    border-left: 1px solid var(--hairline);
  }
  /* Everything below the window controls scrolls; the controls (and the
     drag strip around them) stay put. */
  .np-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 0 24px 20px;
  }
  /* Without this the flex children shrink instead of the area scrolling
     (the label collapsed to 0px). */
  .np-scroll > * {
    flex-shrink: 0;
  }
  .np-top {
    height: 64px;
    flex: none;
    display: flex;
    align-items: center;
    padding: 0 20px 0 24px;
    -webkit-app-region: drag;
  }
  .np-label {
    font-size: var(--text-md);
    font-weight: 600;
    color: var(--accent);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Capped by window height too: in a short window (≈720px) a full-width
     cover pushed the queue out of sight. */
  .np-col-cover {
    width: min(100%, 32vh);
    aspect-ratio: 1 / 1;
    flex: none;
    object-fit: cover;
    border-radius: var(--radius-lg);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
  }
  .np-col-meta {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    min-width: 0;
  }
  .np-col-title {
    margin: 0;
    font-family: var(--font-display);
    font-weight: 600;
    font-size: 26px;
    line-height: 1.1;
    letter-spacing: -0.01em;
    color: var(--ink-1);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .np-col-artist {
    max-width: 100%;
    font-size: var(--text-lg);
    font-weight: 400;
    color: #e3d9e6;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: left;
  }
  button.np-col-artist {
    padding: 0;
    border: 0;
    background: none;
    font-family: inherit;
    cursor: pointer;
  }
  button.np-col-artist > span,
  button.np-artist > span {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button.np-col-artist:hover {
    color: #ffffff;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .np-col-actions {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .np-icon-btn {
    width: 44px;
    height: 44px;
    flex: none;
    padding: 0;
    border-radius: 50%;
    border: 0;
    background: transparent;
    color: #e3d9e6;
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }
  .np-icon-btn:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
  }
  .np-icon-btn.liked {
    color: var(--accent);
  }
  .np-pill {
    height: 40px;
    padding: 0 18px;
    border-radius: 20px;
    border: 1px solid var(--outline);
    background: transparent;
    color: var(--ink-1);
    font-size: var(--text-md);
    font-weight: 500;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out);
  }
  .np-pill:hover {
    background: rgba(255, 255, 255, 0.08);
  }

  .nav {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 40px;
    flex: none;
    text-align: left;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--ink-nav);
    font-size: var(--text-base);
    font-weight: 500;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }

  .nav svg {
    flex: 0 0 auto;
    opacity: 0.85;
  }

  .nav.active svg {
    opacity: 1;
  }

  .nav:hover:not(:disabled) {
    background: var(--surface-hover);
    color: #ffffff;
  }

  .nav.active {
    background: var(--surface-2);
    color: #ffffff;
    font-weight: 600;
  }

  .nav:disabled {
    opacity: 0.4;
    cursor: default;
  }

  /* Pushes whatever follows it to the bottom of the sidebar (Settings). */
  .nav-spacer {
    flex: 1;
    min-height: 0;
  }

  /* ---- Sidebar pinned playlists ----
     Sit under "Библиотека" with a small indent so the visual hierarchy
     reads as "sub-items of Library". Each row is a tiny cover (or a
     heart for Liked Music) + truncated title. */
  .pin-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow-y: auto;
    min-height: 0;
    flex-shrink: 1;
  }

  .pin-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 12px;
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    color: #e6dfea;
    font-size: var(--text-md);
    font-weight: 500;
    cursor: pointer;
    text-align: left;
    transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }

  .pin-row:hover {
    background: var(--surface-hover);
    color: #ffffff;
  }

  .pin-row.active {
    background: var(--surface-2);
    color: #ffffff;
    font-weight: 600;
  }

  .pin-thumb {
    flex: 0 0 auto;
    width: 36px;
    height: 36px;
    border-radius: var(--radius-sm);
    background-color: rgba(255, 255, 255, 0.06);
    background-position: center;
    background-size: cover;
    background-repeat: no-repeat;
    display: flex;
    align-items: center;
    justify-content: center;
    color: rgba(255, 255, 255, 0.7);
  }
  .pin-thumb.liked-thumb {
    background-image: linear-gradient(135deg, #8e5cf6, #ff6f91) !important;
    color: #ffffff;
  }

  .pin-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Hover-Play chip at the right edge of a pinned playlist row. Stays
     hidden until the user hovers the row, then fades in. Clicking it
     navigates to the playlist AND starts playing it from track 0
     without an extra step (matches YT Music's sidebar UX).
     The hidden state collapses to width: 0 (not opacity: 0) so the
     title can use the full row width — otherwise the truncation
     happens even when the chip isn't visible, which looks wrong. */
  .pin-play {
    flex: 0 0 auto;
    width: 0;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
    color: #ffffff;
    cursor: pointer;
    opacity: 0;
    overflow: hidden;
    padding: 0;
    margin-left: 0;
    border: none;
    box-shadow: 0 4px 12px rgba(var(--accent-rgb), 0.4);
    transition:
      width 0.12s ease,
      opacity 0.12s ease,
      margin-left 0.12s ease,
      transform 0.12s ease,
      filter 0.12s ease;
  }
  .pin-row:hover .pin-play,
  .pin-play:focus-visible {
    width: 22px;
    margin-left: 0.3rem;
    opacity: 1;
  }
  .pin-play:hover {
    filter: brightness(1.1);
    transform: scale(1.08);
  }

  /* Playlist header action row — big Play, compact download chip,
     pin/unpin. Sits below the count + duration line, left-aligned,
     wraps on narrow viewports. */
  .playlist-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 10px;
    flex-wrap: wrap;
  }

  /* Big circular Play CTA — same gradient as the player bar's play
     button so the visual language is consistent. padding:0 overrides the
     global `button { padding: ... }` that would otherwise inflate the
     real box past the 52px we ask for and leave the SVG floating in a
     huge transparent margin. */
  .play-big {
    width: 56px;
    height: 56px;
    padding: 0;
    border-radius: 50%;
    border: none;
    background: var(--accent);
    color: #150b18;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4);
    transition: transform var(--dur-fast) var(--ease-out), filter var(--dur-fast) var(--ease-out);
  }
  .play-big:hover {
    filter: brightness(1.08);
    transform: scale(1.04);
  }
  .play-big:active {
    transform: scale(0.97);
  }

  /* Compact icon button: download arrow + small count badge, OR a check
     mark when all tracks are saved (disabled). */
  .dl-icon-btn {
    position: relative;
    height: 40px;
    min-width: 40px;
    padding: 0 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: 1px solid var(--outline);
    border-radius: 20px;
    background: transparent;
    color: var(--ink-1);
    font-weight: 500;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }
  .dl-icon-btn:hover:not(:disabled):not(.busy) {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
  }
  .dl-icon-btn.done {
    color: var(--accent);
  }
  .dl-icon-btn:disabled {
    cursor: default;
    opacity: 0.85;
  }
  .dl-icon-btn.busy {
    cursor: default;
    color: var(--ink-2);
  }
  .dl-count {
    font-size: 0.78rem;
    font-weight: 600;
    min-width: 1.2em;
    text-align: center;
  }

  /* Pin/unpin toggle button in the playlist header — sits alongside the
     other action buttons. Reads softer than the gradient play button. */
  .pin-toggle {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 40px;
    padding: 0 16px;
    border: 1px solid var(--outline);
    border-radius: 20px;
    background: rgba(255, 255, 255, 0.08);
    color: var(--ink-1);
    font-size: var(--text-md);
    font-weight: 500;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out);
  }

  .pin-toggle:hover {
    background: rgba(255, 255, 255, 0.14);
    color: #ffffff;
  }

  .pin-toggle.pinned {
    background: rgba(var(--accent-rgb), 0.18);
    border-color: rgba(var(--accent-rgb), 0.5);
    color: #ffffff;
  }

  /* ---- settings ---------------------------------------------------------- */

  /* Section nav on the left, the open section on the right. .view-wrap is
     the scroll container, so the nav sticks while the section scrolls. */
  .settings-page {
    display: grid;
    grid-template-columns: 190px minmax(0, 1fr);
    gap: 28px;
    align-items: start;
  }
  .set-nav {
    position: sticky;
    top: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .set-title {
    margin: 4px 0 0 12px;
    color: var(--ink-1);
    font-family: var(--font-display);
    font-size: var(--text-lg);
    font-weight: 600;
  }
  .set-tabs {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  /* Overrides the generic button pill on purpose, property by property. */
  .set-tab {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 8px;
    width: 100%;
    padding: 9px 12px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--text-md);
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }
  .set-tab:hover:not(.active) {
    background: rgba(255, 255, 255, 0.06);
    color: #ffffff;
  }
  .set-tab.active {
    background: rgba(255, 255, 255, 0.1);
    color: #ffffff;
  }
  .upd-dot {
    flex: 0 0 auto;
    margin-left: auto;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
  }
  .set-body {
    display: flex;
    flex-direction: column;
    gap: 14px;
    max-width: 760px;
    min-width: 0;
  }
  /* Two-column settings. A section's groups are split into two .set-col
     stacks (reading order: left stack, then right). Below 1100px of view
     width the stacks dissolve (display: contents), so the groups are plain
     flex items of .set-cols — exactly the old single column. */
  .set-cols {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  .set-col {
    display: contents;
  }
  .set-block {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  /* «Для стрима», one column: the preview card comes right after the «Вид»
     card and joins it (one card with a hairline, as before); the groups
     after it are pushed below by order. */
  .stream-cols .stream-after {
    order: 1;
  }
  .stream-cols .widget-views-group {
    padding-bottom: 0;
    border-bottom-left-radius: 0;
    border-bottom-right-radius: 0;
  }
  .stream-cols .widget-preview-group {
    /* Cancel the 14px gap exactly and drop the top border: the «Вид» card's
       bottom border is the only line, so the seam matches the other
       hairlines (no stacked borders or backgrounds). */
    margin-top: -14px;
    border-top: 0;
    padding-top: 0;
    border-top-left-radius: 0;
    border-top-right-radius: 0;
  }
  @container view (min-width: 1100px) {
    .set-body {
      max-width: 1280px;
    }
    .set-cols {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      column-gap: 20px;
      align-items: start;
    }
    /* One group only (e.g. no other accounts): keep the old width. */
    .set-cols.solo {
      grid-template-columns: minmax(0, 1fr);
      max-width: 760px;
    }
    .set-col {
      display: flex;
      flex-direction: column;
      gap: 14px;
      min-width: 0;
      /* Rows inside a half-width column wrap by the column width. */
      container: setcol / inline-size;
    }
    /* A column that opens with a label: no extra top margin, so the
       label lines up with the first card of the other column. */
    .set-col > .set-group-label:first-child {
      margin-top: 0;
    }
    .stream-cols .stream-after {
      order: 0;
    }
    .stream-cols .widget-views-group {
      padding-bottom: 6px;
      border-radius: var(--radius-lg);
    }
    .stream-cols .widget-preview-group {
      margin-top: 0;
      border-top: 1px solid var(--hairline);
      padding-top: 6px;
      border-radius: var(--radius-lg);
    }
    /* The preview stays in view while the options on the left scroll. */
    .stream-preview-col {
      position: sticky;
      top: 16px;
    }
    .stream-preview-col .widget-preview {
      max-width: none;
      height: auto;
      aspect-ratio: 16 / 10;
      min-height: 260px;
      max-height: 420px;
    }
  }
  @container setcol (max-width: 460px) {
    .set-row {
      flex-wrap: wrap;
    }
    .set-row-ctl {
      flex-basis: 100%;
      justify-content: flex-start;
    }
  }
  .set-h {
    margin: 4px 0 2px;
    color: #ffffff;
    font-family: var(--font-display);
    font-size: var(--text-xl);
    font-weight: 600;
  }
  .set-group-label {
    margin: 8px 0 -4px;
    color: var(--ink-1);
    font-family: var(--font-display);
    font-size: var(--text-base);
    font-weight: 600;
  }
  .set-group {
    display: flex;
    flex-direction: column;
    padding: 6px 20px;
    border: 1px solid var(--hairline);
    border-radius: var(--radius-lg);
    background: rgba(12, 10, 16, 0.45);
  }
  .set-group > * + * {
    border-top: 1px solid var(--hairline);
  }
  .set-row {
    display: flex;
    align-items: center;
    gap: 20px;
    padding: 14px 0;
  }
  .set-row-col {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }
  .set-row-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .set-row-title {
    color: #ffffff;
    font-size: var(--text-md);
    font-weight: 600;
  }
  .set-row-ctl {
    /* Never shrinks: a long hint wraps instead of squeezing the controls
       (narrow views move the control under the text, see max-width 520px). */
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    min-width: 0;
  }
  /* Higher specificity than .settings-btn on purpose. */
  .set-row-ctl .settings-btn,
  .set-row-ctl button {
    align-self: center;
    margin-top: 0;
    white-space: nowrap;
  }
  .set-wide {
    padding: 4px 0 14px;
  }
  .set-value {
    color: var(--ink-1);
    font-size: var(--text-md);
  }
  .set-link {
    color: var(--ink-1);
    font-size: var(--text-md);
    text-decoration: none;
    border-bottom: 1px dotted rgba(255, 255, 255, 0.25);
  }
  .set-link:hover {
    color: #ffffff;
    border-bottom-color: rgba(255, 255, 255, 0.5);
  }
  .set-paths {
    padding: 12px 0;
  }
  .set-paths summary {
    color: var(--ink-1);
    font-size: var(--text-md);
    font-weight: 600;
    cursor: pointer;
  }
  .set-paths .diag-list {
    margin-bottom: 0;
  }
  .upd-line {
    color: var(--ink-1);
  }
  .upd-line.accent {
    color: #ffffff;
  }
  .upd-rec {
    color: var(--accent);
    font-weight: 600;
  }
  .upd-reason {
    margin: 0;
    color: var(--ink-1);
    font-size: var(--text-sm);
    white-space: pre-line;
  }
  .upd-error {
    color: #ff8db5;
  }
  .upd-row .upd-progress {
    max-width: 360px;
  }
  .upd-btns {
    flex-wrap: wrap;
  }
  .settings-btn.primary {
    border: none;
    background: var(--accent);
    color: #150b18;
    font-weight: 600;
  }
  .settings-btn.primary:hover:not(:disabled) {
    background: var(--accent);
    color: #150b18;
    filter: brightness(1.08);
  }
  @container view (max-width: 720px) {
    .settings-page {
      grid-template-columns: minmax(0, 1fr);
      gap: 12px;
    }
    .set-nav {
      position: static;
    }
    .set-title {
      margin-left: 0;
    }
    /* Tabs wrap onto a second line instead of scrolling sideways: a
       hidden-scrollbar strip cut the last tab off in small windows. */
    .set-tabs {
      flex-direction: row;
      flex-wrap: wrap;
      gap: 4px;
    }
    .set-tab {
      flex: 0 0 auto;
      width: auto;
      white-space: nowrap;
    }
  }
  @container view (max-width: 520px) {
    .set-row {
      flex-wrap: wrap;
    }
    .set-row-ctl {
      flex-basis: 100%;
      justify-content: flex-start;
    }
  }

  .settings-line {
    margin: 0;
    color: #e6dfea;
    font-size: var(--text-md);
  }

  .keys-list {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 8px 16px;
    margin: 0;
    font-size: var(--text-md);
  }
  .keys-list dt {
    color: var(--ink-1);
    white-space: nowrap;
  }
  .keys-list dd {
    margin: 0;
    color: var(--ink-2);
  }
  .keys-list kbd {
    display: inline-block;
    min-width: 1.8em;
    padding: 1px 6px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.06);
    font-family: inherit;
    font-size: var(--text-sm);
    text-align: center;
  }

  .settings-hint {
    margin: 0;
    color: var(--ink-2);
    font-size: var(--text-sm);
    line-height: 1.5;
  }

  .settings-btn {
    align-self: flex-start;
    margin-top: 4px;
    padding: 8px 16px;
    border: 1px solid var(--outline);
    border-radius: 999px;
    background: transparent;
    color: var(--ink-1);
    font-size: var(--text-md);
    font-weight: 500;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }

  .settings-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
  }

  .settings-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .settings-btn.danger {
    border-color: rgba(255, 107, 157, 0.4);
    color: #ff8db5;
  }

  .settings-btn.danger:hover:not(:disabled) {
    background: rgba(255, 60, 120, 0.12);
    border-color: rgba(255, 107, 157, 0.8);
    color: #ffffff;
  }

  .settings-btn.small {
    padding: 0.3rem 0.65rem;
    font-size: 0.75rem;
    margin-top: 0;
    align-self: center;
  }

  /* Diagnostics list — labelled rows with the path as a monospace block
     and an "Open" chip on the right. Lets the user copy/paste the path
     OR jump straight to it in Explorer. */
  .diag-list {
    margin: 0.5rem 0 0.8rem;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .diag-list li {
    display: grid;
    grid-template-columns: 140px 1fr auto;
    align-items: center;
    gap: 0.6rem;
    padding: 0.5rem 0.6rem;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.025);
    border: 1px solid rgba(255, 255, 255, 0.06);
  }
  .diag-label {
    color: #a4a0b8;
    font-size: 0.78rem;
  }
  .diag-list code {
    font-family: var(--font-mono);
    font-size: 0.72rem;
    color: #e6dfea;
    overflow-wrap: anywhere;
    word-break: break-all;
    background: rgba(0, 0, 0, 0.3);
    border-radius: 5px;
    padding: 0.25rem 0.4rem;
  }

  /* Settings page footer signature — copyright + repo link, centered,
     low-contrast so it doesn't compete with the cards above. */
  .settings-sig {
    margin: 1.5rem 0 0.5rem;
    text-align: center;
    color: var(--ink-3);
    font-size: 0.78rem;
  }

  .settings-sig a {
    color: var(--ink-2);
    text-decoration: none;
    border-bottom: 1px dotted rgba(255, 255, 255, 0.18);
    transition: color 0.15s ease, border-color 0.15s ease;
  }

  .settings-sig a:hover {
    color: #ffffff;
    border-bottom-color: rgba(255, 255, 255, 0.45);
  }

  /* Update download progress in Settings → About. */
  .upd-progress {
    height: 6px;
    background: rgba(255, 255, 255, 0.08);
    border-radius: 999px;
    overflow: hidden;
    margin-top: 0.3rem;
  }
  .upd-progress-fill {
    height: 100%;
    background: linear-gradient(90deg, var(--accent), var(--accent-2));
    transition: width 0.2s ease;
  }

  /* Segmented control for "default tab" pref — three pill buttons that
     read as one connected group. Active state borrows the same purple
     glow we use for the active sidebar item. */
  .seg {
    display: flex;
    gap: 0.3rem;
    flex-wrap: wrap;
  }

  .seg-btn {
    padding: 7px 14px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 999px;
    background: transparent;
    color: var(--ink-2);
    font-size: var(--text-sm);
    font-weight: 500;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }

  .seg-btn:hover:not(.active) {
    background: rgba(255, 255, 255, 0.06);
    color: #ffffff;
  }

  .seg-btn.active {
    background: var(--surface-2);
    border-color: rgba(255, 255, 255, 0.3);
    color: #ffffff;
    font-weight: 600;
  }

  /* Quality picker — three tiles with a bold label + a faint
     "kbps · MB/track" subline so the user sees both the name and the
     real impact before clicking. Layout collapses to a single column on
     narrow Settings panes. */
  .quality-row {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin: 0.3rem 0 0.5rem;
  }

  /* Output-device picker row — select stretches, Save button keeps its
     natural width. The select gets the same glass-input look as .add-search. */
  .output-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    max-width: 520px;
  }
  .output-select {
    /* Zero basis: the select's intrinsic width is its longest option. */
    flex: 1 1 0;
    min-width: 0;
    padding: 0.55rem 0.8rem;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 9px;
    color: #ffffff;
    font-size: 0.85rem;
    outline: none;
    cursor: pointer;
  }
  .output-select:focus {
    border-color: rgba(var(--accent-rgb), 0.55);
  }
  /* Chromium styles the dropdown list itself from the select's colors;
     dark background keeps the option list readable on Windows. */
  .output-select option {
    background: #1a122c;
    color: #ffffff;
  }
  .output-save {
    flex: 0 0 auto;
    padding: 0.55rem 1.2rem;
    border: none;
    border-radius: 9px;
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
    color: #ffffff;
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 4px 14px rgba(var(--accent-rgb), 0.4);
  }
  .output-save:hover {
    filter: brightness(1.08);
  }

  /* Crossfade slider row — slider stretches, value label sits to the
     right with tabular-nums so "0s / 4s / 12s" don't shift width. */
  .crossfade-row {
    display: flex;
    align-items: center;
    gap: 0.9rem;
    /* Fixed width so the hint text beside it never reflows while dragging. */
    width: 240px;
    max-width: 100%;
  }
  .crossfade-slider {
    flex: 1;
    appearance: none;
    height: 6px;
    border-radius: 4px;
    background: linear-gradient(
      to right,
      var(--accent) 0%,
      var(--accent) var(--p, 0%),
      rgba(255, 255, 255, 0.12) var(--p, 0%),
      rgba(255, 255, 255, 0.12) 100%
    );
    cursor: pointer;
    outline: none;
  }
  .crossfade-slider::-webkit-slider-thumb {
    appearance: none;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--accent);
    border: 2px solid #ffffff;
    cursor: pointer;
    box-shadow: 0 0 6px rgba(var(--accent-rgb), 0.6);
  }
  .crossfade-value {
    min-width: 70px;
    text-align: right;
    color: #e6dfea;
    font-size: 0.88rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  /* ---- OBS widget (Settings → Для стрима) ------------------------------- */
  .widget-status {
    gap: 10px;
    padding: 12px 0;
  }
  .widget-dot {
    flex: 0 0 auto;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ink-3);
  }
  .widget-dot.tone-ok {
    background: #5fd49a;
    box-shadow: 0 0 6px rgba(95, 212, 154, 0.6);
  }
  .widget-dot.tone-error {
    background: #ff6b9d;
  }
  .widget-status-text {
    flex: 1 1 auto;
    min-width: 0;
  }
  .widget-status-text.error {
    color: #ff8db5;
  }
  /* Transparent areas of the widget show as a checkerboard, like in OBS. */
  .widget-chk {
    background-color: #1c1d22;
    background-image: linear-gradient(45deg, #24252b 25%, transparent 25%, transparent 75%, #24252b 75%),
      linear-gradient(45deg, #24252b 25%, transparent 25%, transparent 75%, #24252b 75%);
    background-size: 16px 16px;
    background-position:
      0 0,
      8px 8px;
  }
  .widget-views-wrap {
    padding-top: 14px;
  }
  .widget-views {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
    gap: 10px;
  }
  /* Overrides the generic button pill, property by property. Stretch so
     the label can ellipsize. */
  .widget-tile {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
    min-width: 0;
    padding: 6px;
    border: 2px solid transparent;
    border-radius: 12px;
    background: var(--surface-1);
    color: var(--ink-1);
    font-size: var(--text-sm);
    font-weight: 500;
    cursor: pointer;
    transition: border-color var(--dur-fast) var(--ease-out), background var(--dur-fast) var(--ease-out);
  }
  .widget-tile:hover:not(.active) {
    background: var(--surface-2);
  }
  .widget-tile.active {
    border-color: var(--accent);
    color: #ffffff;
  }
  .widget-tile-art {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 60px;
    border-radius: 8px;
    overflow: hidden;
  }
  .widget-tile-label {
    overflow: hidden;
    text-align: center;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* Mini schematics of the four views. */
  .wt-cover {
    flex: 0 0 auto;
    display: block;
    border-radius: 4px;
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
  }
  .wt-l1,
  .wt-l2,
  .wt-prog {
    display: block;
    border-radius: 2px;
  }
  .wt-l1 {
    background: #ffffff;
  }
  .wt-l2 {
    background: rgba(255, 255, 255, 0.6);
  }
  .wt-prog {
    background: var(--accent);
  }
  .wt-card {
    display: flex;
    align-items: center;
    gap: 5px;
    width: 84px;
    height: 28px;
    padding: 0 5px;
    box-sizing: border-box;
    border-radius: 7px;
    background: rgba(28, 30, 38, 0.92);
  }
  .wt-card .wt-cover {
    width: 20px;
    height: 20px;
  }
  .wt-lines {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .wt-card .wt-l1 {
    width: 40px;
    height: 4px;
  }
  .wt-card .wt-l2 {
    width: 28px;
    height: 3px;
  }
  .wt-card .wt-prog {
    width: 46px;
    height: 2px;
  }
  .wt-strip {
    align-self: flex-end;
    display: flex;
    align-items: center;
    gap: 5px;
    width: 96px;
    height: 14px;
    margin-bottom: 9px;
    padding: 0 3px;
    box-sizing: border-box;
    border-radius: 4px;
    background: #0e0f13;
  }
  .wt-strip .wt-cover {
    width: 10px;
    height: 10px;
    border-radius: 2px;
  }
  .wt-strip .wt-l1 {
    width: 52px;
    height: 3px;
  }
  .wt-square {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
  }
  .wt-square .wt-cover {
    width: 34px;
    height: 34px;
    border-radius: 5px;
  }
  .wt-square .wt-l1 {
    width: 28px;
    height: 4px;
  }
  .wt-text {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .wt-text .wt-l1 {
    width: 44px;
    height: 5px;
  }
  .wt-text .wt-l2 {
    width: 32px;
    height: 3px;
  }
  .widget-preview {
    position: relative;
    width: 100%;
    max-width: 480px;
    height: 260px;
    border-radius: 12px;
    overflow: hidden;
  }
  .widget-frame {
    position: absolute;
    top: 50%;
    left: 50%;
    border: 0;
    background: transparent;
    /* The app runs color-scheme: dark; an iframe whose page doesn't declare
       the same scheme gets an opaque canvas. 'normal' matches the page. */
    color-scheme: normal;
    pointer-events: none;
    transform-origin: center;
  }
  .widget-preview-empty {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 0;
    padding: 0 24px;
    color: var(--ink-2);
    font-size: var(--text-sm);
    text-align: center;
  }
  /* «Когда показывать»: two radio cards with a line of explanation each. */
  .widget-modes {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: var(--space-2);
    margin-top: var(--space-2);
  }
  .widget-modes .widget-mode {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    padding: var(--space-3);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-md);
    background: var(--surface-1);
    color: var(--ink-1);
    font-weight: 400;
    text-align: left;
  }
  .widget-modes .widget-mode:hover {
    background: var(--surface-2);
  }
  .widget-modes .widget-mode.active {
    border-color: var(--accent);
    background: rgba(var(--accent-rgb), 0.12);
  }
  .widget-mode-radio {
    flex: none;
    width: 14px;
    height: 14px;
    margin-top: 2px;
    border-radius: 50%;
    border: 2px solid var(--ink-3);
    box-sizing: border-box;
  }
  .widget-mode.active .widget-mode-radio {
    border-color: var(--accent);
    background: radial-gradient(circle, var(--accent) 0 3px, transparent 3.5px);
  }
  .widget-mode-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .widget-mode-title {
    font-size: var(--text-md);
    font-weight: 600;
  }
  .widget-mode-hint {
    font-size: var(--text-sm);
    color: var(--ink-2);
    line-height: 1.45;
  }
  .widget-hold {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    flex-wrap: wrap;
    margin-top: var(--space-3);
  }
  .widget-hold-label {
    font-size: var(--text-md);
  }
  /* 3x3 position picker: one cell per corner/edge of the OBS source. */
  .widget-anchor {
    display: grid;
    grid-template-columns: repeat(3, 22px);
    grid-auto-rows: 16px;
    gap: 3px;
    padding: 4px;
    border: 1px solid var(--hairline);
    border-radius: var(--radius-sm);
    background: rgba(0, 0, 0, 0.25);
  }
  .widget-anchor .widget-anchor-cell {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: var(--surface-1);
    color: inherit;
    min-width: 0;
  }
  .widget-anchor .widget-anchor-cell:hover {
    background: var(--surface-2);
  }
  .widget-anchor .widget-anchor-cell.active {
    background: rgba(var(--accent-rgb), 0.35);
  }
  .widget-anchor-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ink-3);
  }
  .widget-anchor-cell.active .widget-anchor-dot {
    background: var(--accent);
  }
  .widget-audio-hints {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .widget-url-row {
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: 520px;
  }
  .widget-url {
    flex: 1 1 0;
    min-width: 0;
    padding: 0.55rem 0.8rem;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 9px;
    background: rgba(255, 255, 255, 0.06);
    color: #ffffff;
    font-family: var(--font-mono);
    font-size: var(--text-sm);
    outline: none;
  }
  .widget-url:focus {
    border-color: rgba(var(--accent-rgb), 0.55);
  }
  .widget-url-row .widget-copy {
    flex: 0 0 auto;
    align-self: center;
    margin-top: 0;
    white-space: nowrap;
  }
  /* Colour pickers: a rounded swatch, no native frame. */
  .widget-colors {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 10px;
  }
  .widget-colors .widget-color {
    flex: 0 0 auto;
    width: 40px;
    height: 28px;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 8px;
    background: none;
    cursor: pointer;
  }
  .widget-colors .widget-color:hover {
    border-color: rgba(255, 255, 255, 0.4);
  }
  .widget-color::-webkit-color-swatch-wrapper {
    padding: 2px;
  }
  .widget-color::-webkit-color-swatch {
    border: none;
    border-radius: 6px;
  }
  .widget-color-arrow {
    color: var(--ink-3);
    font-size: 0.85rem;
  }
  .widget-grad {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin-left: 6px;
  }
  .widget-grad-label {
    color: var(--ink-2);
    font-size: var(--text-sm);
  }
  /* Direction: a small swatch with the gradient and an arrow pointing the
     same way as the CSS angle (0° = up), then the slider. */
  .crossfade-row.widget-angle-row {
    width: 300px;
    gap: 0.7rem;
  }
  .widget-angle-swatch {
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 7px;
    border: 1px solid rgba(255, 255, 255, 0.18);
  }
  .widget-angle-arrow {
    display: block;
    color: #ffffff;
    font-size: 14px;
    line-height: 1;
    text-shadow: 0 0 3px rgba(0, 0, 0, 0.8);
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .crossfade-value.widget-angle-value {
    min-width: 44px;
  }
  /* Saved looks: one compact row per preset (swatch + name = apply, then
     update / rename / delete), the «save current» button under them. */
  .preset-wrap {
    gap: 10px;
  }
  .preset-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .preset-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 40px;
    padding: 0 4px 0 0;
    border-radius: 10px;
    transition: background var(--dur-fast) var(--ease-out);
  }
  .preset-row:hover,
  .preset-row.active {
    background: rgba(255, 255, 255, 0.05);
  }
  .preset-row .preset-apply {
    flex: 1 1 auto;
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    padding: 6px 8px;
    border-radius: 10px;
    background: transparent;
    color: var(--ink-1);
    font-size: var(--text-md);
    font-weight: 500;
    text-align: left;
  }
  .preset-row .preset-apply:hover:not(:disabled) {
    color: #ffffff;
  }
  .preset-row.active .preset-apply {
    color: #ffffff;
  }
  .preset-name {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .preset-check {
    flex: 0 0 auto;
    color: var(--accent);
  }
  /* Plate colour as the box, the accent as a line along its bottom. */
  .preset-swatch {
    position: relative;
    flex: 0 0 auto;
    width: 34px;
    height: 24px;
    margin-left: 8px;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    overflow: hidden;
  }
  .preset-apply .preset-swatch {
    margin-left: 0;
  }
  .preset-swatch-accent {
    position: absolute;
    left: 4px;
    right: 4px;
    bottom: 4px;
    height: 3px;
    border-radius: 2px;
  }
  .preset-row .preset-update {
    flex: 0 0 auto;
    white-space: nowrap;
  }
  .preset-row .preset-icon {
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
  }
  .preset-row .preset-icon:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
  }
  .preset-row .preset-icon.danger:hover:not(:disabled) {
    background: rgba(255, 60, 120, 0.12);
    color: #ff8db5;
  }
  .preset-row .preset-name-input {
    flex: 1 1 auto;
    font-family: inherit;
    font-size: var(--text-md);
    padding: 0.4rem 0.7rem;
  }
  .preset-new {
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: 520px;
  }
  .preset-new .preset-name-input {
    font-family: inherit;
    font-size: var(--text-md);
  }

  /* ---- equalizer ---------------------------------------------------------- */
  /* On/off switch (EQ, auto-update). Overrides the generic button pill. */
  .switch {
    color: #ffffff;
    position: relative;
    width: 44px;
    height: 24px;
    border-radius: 12px;
    border: none;
    background: rgba(255, 255, 255, 0.14);
    cursor: pointer;
    padding: 0;
    transition: background 0.18s ease;
    flex: 0 0 auto;
  }
  .switch.on {
    background: var(--accent);
  }
  .switch:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .switch-knob {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #fff;
    transition: transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .switch.on .switch-knob {
    transform: translateX(20px);
  }

  .eq-presets {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    margin: 0.6rem 0 0.9rem;
    transition: opacity 0.18s ease;
  }
  .eq-presets.disabled {
    opacity: 0.4;
    pointer-events: none;
  }
  .eq-preset {
    padding: 0.32rem 0.7rem;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }
  .eq-preset:hover:not(:disabled) {
    border-color: rgba(var(--accent-rgb), 0.5);
    color: #fff;
  }
  .eq-preset.active {
    background: rgba(var(--accent-rgb), 0.22);
    border-color: rgba(var(--accent-rgb), 0.6);
    color: #fff;
  }
  .eq-preset-custom {
    cursor: default;
    border-style: dashed;
  }

  /* The 10 vertical band sliders. Each <input type=range> is rotated
     -90° so it stands up; the wrapper gives it a fixed footprint. */
  .eq-bands {
    display: flex;
    justify-content: space-between;
    gap: 0.2rem;
    margin: 0.3rem 0 0.6rem;
    transition: opacity 0.18s ease;
  }
  .eq-bands.disabled {
    opacity: 0.4;
    pointer-events: none;
  }
  .eq-band {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.35rem;
    flex: 1 1 0;
    min-width: 0;
  }
  .eq-band-db {
    font-size: 0.68rem;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    min-height: 0.9rem;
  }
  .eq-band-label {
    font-size: 0.68rem;
    color: var(--ink-3);
  }
  .eq-slider {
    appearance: none;
    writing-mode: vertical-lr;
    direction: rtl;
    width: 6px;
    height: 96px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.12);
    cursor: pointer;
    outline: none;
  }
  .eq-slider::-webkit-slider-thumb {
    appearance: none;
    width: 16px;
    height: 12px;
    border-radius: 3px;
    background: var(--accent);
    border: 2px solid #fff;
    cursor: pointer;
    box-shadow: 0 0 5px rgba(var(--accent-rgb), 0.55);
  }
  .eq-slider:disabled::-webkit-slider-thumb {
    background: #6b6280;
    border-color: var(--ink-2);
  }
  .quality-btn {
    flex: 1 1 130px;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    padding: 0.7rem 0.85rem;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 10px;
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    text-align: left;
  }
  .quality-btn:hover:not(.active) {
    background: rgba(var(--accent-rgb), 0.08);
    color: #ffffff;
  }
  .quality-btn.active {
    background: rgba(var(--accent-rgb), 0.18);
    border-color: rgba(var(--accent-rgb), 0.55);
    color: #ffffff;
  }
  .quality-label {
    font-size: 0.92rem;
    font-weight: 700;
  }
  .quality-sub {
    font-size: 0.74rem;
    color: var(--ink-3);
    /* One line: in a narrow view the cards wrap onto a second row
       instead of breaking "4 min" off the bitrate line. */
    white-space: nowrap;
  }
  .quality-btn.active .quality-sub {
    color: var(--ink-2);
  }

  /* Ko-fi: warm-yellow gradient so it reads as a thank-you, not an action. */
  .settings-btn.donate {
    border: none;
    background: linear-gradient(135deg, #ffb347, #ffd33d);
    color: #1a1208;
    font-weight: 700;
  }

  .settings-btn.donate:hover:not(:disabled) {
    background: linear-gradient(135deg, #ffc366, #ffdc55);
    color: #1a1208;
  }

  .view-wrap {
    container: view / inline-size;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 8px 32px 24px 32px;
    display: flex;
    flex-direction: column;
    gap: 1.6rem;
  }
  /* Focus lands on the view itself only as a fallback (the row a menu or
     dialog came from is gone); a ring around the whole view would be noise. */
  .view-wrap:focus {
    outline: none;
  }
  /* Placed after the shell rules they override (sidebar, top bar, view). */
  /* Small windows (down to the 800×520 minimum: 1080p screens at 150%
     scaling, 1366×768 laptops). Only the shell reacts to the window size
     here; everything inside the view follows the `view` container. The
     "Now playing" column is already gone below 1180px. */
  @media (max-width: 960px) {
    .layout {
      grid-template-columns: 200px minmax(0, 1fr);
    }
    .sidebar {
      padding: 0 8px 12px 12px;
    }
    .sidebar-brand .wordmark {
      width: 136px;
      height: 45px;
    }
    .topbar {
      gap: var(--space-2);
      padding: 0 12px 0 20px;
    }
    .view-wrap {
      padding: 8px 20px 20px 20px;
    }
  }
  /* Short windows: the brand block, top bar and player bar give height
     back to the view and the pinned list. */
  @media (max-height: 640px) {
    .sidebar {
      gap: 12px;
    }
    main:not(.platform-mac) .sidebar-brand {
      padding-top: 10px;
    }
    .sidebar-brand .wordmark {
      width: 120px;
      height: 40px;
    }
    .topbar {
      height: 54px;
    }
  }


  /* ---- search ------------------------------------------------------------- */

  /* Base button = primary action: solid accent pill (the accent follows
     the cover). Every specialised button overrides what it needs. */
  button {
    padding: 0.6rem 1.2rem;
    border: none;
    border-radius: 999px;
    background: var(--accent);
    color: #150b18;
    font-size: var(--text-md);
    font-weight: 600;
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .status {
    margin: 0;
    color: var(--ink-2);
    font-size: var(--text-md);
  }

  /* Generic spinner — replaces "Загружаю..." text. Spins one accent-coloured
     arc over a faint white track. Big block for inside-view loaders,
     inline mini-variant for the player resolving bar. */
  .spinner {
    width: 36px;
    height: 36px;
    border: 3px solid rgba(255, 255, 255, 0.08);
    border-top-color: var(--accent);
    border-radius: 50%;
    margin: 1.5rem auto 0;
    animation: spin 0.8s linear infinite;
  }
  .spinner-inline {
    width: 16px;
    height: 16px;
    border-width: 2px;
    margin: 0;
    display: inline-block;
    vertical-align: middle;
  }
  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  .status.error {
    color: #ff6b9d;
  }
  .status-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }

  /* ---- empty states (emptyState snippet) --------------------------------- */
  /* Grows into whatever height the view has left below its header and
     centres itself there (.view-wrap is a flex column). */
  .empty-state {
    flex: 1 0 auto;
    align-self: center;
    width: 100%;
    max-width: 440px;
    min-height: 260px;
    padding: var(--space-8) var(--space-4);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-3);
    text-align: center;
  }
  .empty-icon {
    width: 64px;
    height: 64px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.08);
    color: var(--accent);
    display: flex;
    align-items: center;
    justify-content: center;
    flex: none;
  }
  .empty-title {
    margin: var(--space-1) 0 0;
    font-family: var(--font-display);
    font-size: var(--text-xl);
    font-weight: 600;
    line-height: 1.3;
    color: var(--ink-1);
  }
  .empty-text {
    margin: 0;
    font-size: var(--text-base);
    line-height: 1.5;
    color: var(--ink-2);
  }
  .empty-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 10px;
    margin-top: var(--space-2);
  }
  /* Overrides the generic accent `button` pill: primary = light pill,
     secondary = outline pill. */
  .empty-btn {
    height: 40px;
    padding: 0 20px;
    border: 1px solid var(--outline);
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--ink-1);
    font-size: var(--text-md);
    font-weight: 500;
    transition: background var(--dur-fast) var(--ease-out);
  }
  .empty-btn:hover {
    background: var(--surface-hover);
  }
  .empty-btn.primary {
    border-color: transparent;
    background: var(--ink-1);
    color: #150b18;
    font-weight: 600;
  }
  .empty-btn.primary:hover {
    background: #ffffff;
  }

  /* ---- home grid ---------------------------------------------------------- */

  .section {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .section > h3 {
    margin: 0;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 24px 20px;
  }

  /* ---- home shelves ---------------------------------------------------
     One row per section, as many columns as the width allows (container
     queries on the shelf), the rest reachable with the ‹ › buttons or a
     horizontal scroll. Cards always fill the row exactly. */
  .shelf {
    container-type: inline-size;
    --shelf-n: 8;
  }
  @container (max-width: 1240px) { .shelf-row { --shelf-n: 7; } }
  @container (max-width: 1080px) { .shelf-row { --shelf-n: 6; } }
  @container (max-width: 920px) { .shelf-row { --shelf-n: 5; } }
  @container (max-width: 760px) { .shelf-row { --shelf-n: 4; } }
  @container (max-width: 560px) { .shelf-row { --shelf-n: 3; } }
  .shelf-head {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
  .shelf-head h3 {
    margin: 0;
    flex: 1;
    min-width: 0;
  }
  .shelf-nav {
    display: none;
    gap: var(--space-1);
  }
  .shelf:global([data-overflow='1']) .shelf-nav {
    display: flex;
  }
  .shelf-arrow {
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--scrim);
    color: var(--ink-1);
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out), opacity var(--dur-fast) var(--ease-out);
  }
  .shelf-arrow:hover {
    background: rgba(255, 255, 255, 0.14);
  }
  .shelf:global([data-at-start='1']) .shelf-arrow.prev,
  .shelf:global([data-at-end='1']) .shelf-arrow.next {
    opacity: 0.35;
    pointer-events: none;
  }
  .shelf-row {
    --shelf-gap: 20px;
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: calc((100% - (var(--shelf-n) - 1) * var(--shelf-gap)) / var(--shelf-n));
    gap: var(--shelf-gap);
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scroll-snap-type: x mandatory;
    scrollbar-width: none;
    /* room for the cover's hover lift so it isn't clipped */
    padding-top: 4px;
    margin-top: -4px;
  }
  .shelf-row::-webkit-scrollbar {
    display: none;
  }
  .shelf-row > .card-tile {
    scroll-snap-align: start;
  }

  /* ---- pinned tiles (home) ---- */
  .pin-tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: 12px;
  }
  .pin-tile {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
    padding: 10px;
    border: 0;
    border-radius: 12px;
    background: var(--surface-1);
    color: var(--ink-1);
    font-weight: 400;
    text-align: left;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out);
  }
  .pin-tile:hover {
    background: rgba(255, 255, 255, 0.12);
  }
  .pin-tile-cover {
    flex: none;
    width: 56px;
    height: 56px;
    border-radius: var(--radius-sm);
    background-color: rgba(255, 255, 255, 0.08);
    background-size: cover;
    background-position: center;
    display: grid;
    place-items: center;
    color: #e3d9e6;
  }
  .pin-tile-cover.liked-thumb {
    background-image: linear-gradient(135deg, #8e5cf6, #ff6f91) !important;
    color: #ffffff;
  }
  .pin-tile-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .pin-tile-title {
    font-size: var(--text-base);
    font-weight: 600;
    min-width: 0;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .pin-tile-sub {
    font-size: var(--text-sm);
    color: var(--ink-2);
  }

  /* Cover-first cards (home shelves, library, artist pages): no frame, the
     cover carries the card; hover lifts it a little. */
  .card-tile {
    position: relative;
    display: flex;
    flex-direction: column;
    /* <button> defaults to align-items:flex-start in Chromium, which
       sizes the text lines to their content and kills the ellipsis. */
    align-items: stretch;
    gap: 8px;
    padding: 0;
    /* min-width:0 lets the grid/shelf item shrink to its column. */
    min-width: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--ink-1);
    font-weight: 400;
    text-align: left;
    cursor: pointer;
  }

  /* Pin/unpin overlay shown in the top-right of a Library card. Hidden
     until hover (or while pinned so the user can tell at a glance which
     tiles are in their sidebar already). stopPropagation on the click
     keeps the outer card-tile from also opening the playlist. */
  .card-pin {
    position: absolute;
    top: 8px;
    right: 8px;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: rgba(14, 10, 22, 0.75);
    color: #ffffff;
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0;
    transform: translateY(-4px);
    transition: opacity 0.15s ease, transform 0.15s ease, background 0.15s ease,
      color 0.15s ease;
    cursor: pointer;
    z-index: 2;
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
  }

  .card-tile:hover .card-pin,
  .card-pin.pinned {
    opacity: 1;
    transform: translateY(0);
  }

  .card-pin:hover {
    background: rgba(var(--accent-rgb), 0.55);
  }

  .card-pin.pinned {
    background: rgba(var(--accent-rgb), 0.45);
    color: #ffffff;
  }

  .card-tile:hover .tile-title {
    color: #ffffff;
  }

  .tile-thumb {
    width: 100%;
    aspect-ratio: 1 / 1;
    border-radius: var(--radius-md);
    background-color: rgba(255, 255, 255, 0.06);
    background-position: center;
    background-size: cover;
    background-repeat: no-repeat;
    transition:
      transform var(--dur-base) var(--ease-out),
      box-shadow var(--dur-base) var(--ease-out);
  }
  /* Subtle Spotify-style zoom on the cover when hovering the tile —
     gives the static grid some life without making any one tile shout.
     overflow:hidden on .card-tile keeps the scaled cover inside its
     rounded corners. */
  .card-tile:hover .tile-thumb {
    transform: translateY(-3px);
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.35);
  }

  .tile-title {
    font-size: var(--text-md);
    font-weight: 600;
    line-height: 1.3;
    color: var(--ink-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tile-subtitle {
    margin-top: -6px;
    font-size: var(--text-sm);
    line-height: 1.3;
    color: var(--ink-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* ---- playlist header ---------------------------------------------------- */

  .playlist-header {
    display: flex;
    gap: 28px;
    align-items: flex-end;
  }

  .playlist-cover {
    flex: 0 0 auto;
    width: clamp(140px, 24cqi, 210px);
    aspect-ratio: 1 / 1;
    height: auto;
    border-radius: var(--radius-lg);
    background-color: var(--surface-base);
    background-position: center;
    background-size: cover;
    background-repeat: no-repeat;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
  }

  .playlist-info {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .playlist-title {
    color: var(--ink-1);
    font-family: var(--font-display);
    /* sized by the view's width (container units), not the window's */
    font-size: clamp(24px, 4.4cqi, 44px);
    font-weight: 600;
    line-height: 1.08;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
  }

  /* Short windows: a smaller cover and title, so the first track rows
     are visible without scrolling. */
  @media (max-height: 640px) {
    .playlist-header {
      gap: 20px;
    }
    .playlist-cover {
      width: clamp(110px, 18cqi, 160px);
    }
    .playlist-title {
      font-size: clamp(20px, 3.6cqi, 34px);
    }
  }

  .playlist-subtitle {
    color: #e6dcea;
    font-size: var(--text-md);
    font-weight: 600;
  }

  .playlist-count {
    color: var(--ink-2);
    font-size: var(--text-base);
  }

  /* (.library-frame removed — Phase B replaced the embedded webview with
     a native page-proxied playlist grid. The class wasn't referenced by
     any HTML for a few releases.) */

  /* ---- offline download buttons (playlist view only) --------------------- */

  .track-li {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    position: relative;
    /* Drag pickup needs to smoothly fade in the shadow + grow the
       scale; same eased values back when the row is dropped. background
       is included so the .dragging tint also fades. */
    transition: opacity 0.14s ease, box-shadow 0.18s ease,
      transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1),
      background 0.18s ease;
  }
  .track-li .track-row {
    flex: 1;
    /* Without min-width:0, the row's intrinsic min-content width
       (driven by the title's longest unbroken run) keeps it from
       shrinking — long titles then push the heart / duration / dl-btn
       columns past the viewport instead of letting the title ellipsise. */
    min-width: 0;
  }
  /* Inline like toggle — borrowed visual language from the dl-btn so
     the three trailing controls (heart / duration / download) read as
     a small cluster. Filled red when liked. */
  .like-btn {
    flex: 0 0 auto;
    width: 32px;
    height: 32px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--ink-3);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out),
      transform var(--dur-fast) var(--ease-out);
  }
  .like-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
  }
  .like-btn.liked {
    color: var(--accent);
  }
  .like-btn.liked:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
    color: var(--accent);
  }
  .like-btn:active:not(:disabled) {
    transform: scale(0.88);
  }
  .like-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
  /* Drag-and-drop reorder visuals:
     .dragging  — the row currently being dragged. Instead of fading
                  it (which looks "broken"), keep it vibrant but lift
                  it slightly with a soft accent-tinted shadow — reads
                  like a card you've literally picked up off the page.
     .drag-over — the row currently under the cursor; a 2px accent line
                  on top serves as the drop indicator. Drop lands the
                  row ABOVE the indicator, matching the visual cue. */
  .track-li.dragging {
    transform: scale(1.012);
    box-shadow: 0 8px 22px rgba(var(--accent-rgb), 0.28),
      0 2px 6px rgba(0, 0, 0, 0.35);
    background: rgba(var(--accent-rgb), 0.06);
    border-radius: 10px;
    z-index: 2;
  }
  .track-li.drag-over::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: -1px;
    height: 2px;
    background: linear-gradient(
      90deg,
      transparent 0%,
      var(--accent) 20%,
      var(--accent-2) 80%,
      transparent 100%
    );
    border-radius: 2px;
    box-shadow: 0 0 10px rgba(var(--accent-rgb), 0.7);
    pointer-events: none;
    animation: drop-indicator-in 0.18s ease-out both;
  }
  @keyframes drop-indicator-in {
    from {
      transform: scaleX(0.55);
      opacity: 0;
    }
    to {
      transform: scaleX(1);
      opacity: 1;
    }
  }
  /* Pinned-row indicator: a small accent-tinted pin between the artist
     meta and the duration column. The whole row stays clickable; only
     the pin glyph turns accent so it doesn't bleed into the row hover
     colour. */
  /* Badge on the cover's top-right corner — kept out of the row's flex
     flow so pinned rows line up with the column header. Cover sits at
     10px padding + 28px number + 12px gap = 50px, 40px wide. */
  .pin-mark {
    position: absolute;
    left: 78px;
    top: 4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: rgba(12, 10, 16, 0.85);
    color: var(--accent);
    opacity: 0.95;
  }
  .track-li.pinned .pin-mark {
    opacity: 1;
  }

  .dl-btn {
    flex: 0 0 auto;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--ink-3);
    font-size: 1rem;
    font-weight: 700;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }

  .dl-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
  }

  .dl-btn.done {
    color: var(--accent);
  }

  .dl-btn.busy {
    position: relative;
    cursor: pointer;
    color: var(--accent);
    opacity: 1;
  }

  /* Filling progress ring shown inside the download chip while bytes are
     in flight. `stroke-dasharray="N, 100"` with circumference ≈ 100 maps
     the percentage directly into the dash length; the transition softens
     the jumps yt-dlp emits (it prints whole percent ticks). */
  .dl-ring {
    display: block;
  }
  .dl-ring circle:nth-child(2) {
    transition: stroke-dasharray 0.2s ease-out;
  }

  /* Cancel affordance: the ring (or whatever .busy-content holds) fades
     out on parent :hover and a centred ✕ fades in. Reuses the .busy
     state on .dl-btn (track row), .ctrl.small.dl (player bar) and the
     wider .dl-icon-btn.busy (playlist bulk chip). */
  .busy-content {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    transition: opacity 0.12s ease;
  }
  .cancel-x {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #ff8db5;
    font-size: 0.95rem;
    font-weight: 700;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.12s ease;
  }
  .dl-btn.busy:hover .busy-content,
  .ctrl.small.dl.busy:hover .busy-content,
  .dl-icon-btn.busy.cancelable:hover .busy-content {
    opacity: 0;
  }
  .dl-btn.busy:hover .cancel-x,
  .ctrl.small.dl.busy:hover .cancel-x,
  .dl-icon-btn.busy.cancelable:hover .cancel-x {
    opacity: 1;
  }
  .dl-icon-btn.busy.cancelable {
    cursor: pointer;
    position: relative;
  }
  .dl-icon-btn.busy.cancelable:hover {
    background: rgba(255, 60, 120, 0.18);
    border-color: rgba(255, 107, 157, 0.5);
    color: #ff8db5;
  }
  /* Bigger ✕ for the wider playlist-header bulk chip */
  .dl-icon-btn.busy .cancel-x {
    font-size: 1.1rem;
  }

  .dl-bulk {
    align-self: flex-start;
    margin-top: 0.4rem;
    padding: 0.55rem 1.1rem;
    border: none;
    border-radius: 9px;
    background: linear-gradient(135deg, #a22ff0, #e24dff);
    color: #ffffff;
    font-size: 0.85rem;
    font-weight: 700;
    cursor: pointer;
  }

  /* Post-bulk summary panel: "Downloaded X of Y · N failed" + Retry/OK. */
  .bulk-result {
    margin-top: 0.5rem;
    padding: 0.5rem 0.7rem;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 9px;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .bulk-result.has-fail {
    border-color: rgba(255, 107, 157, 0.45);
    background: rgba(255, 60, 120, 0.07);
  }
  .bulk-result-line {
    color: #e6dfea;
    font-size: 0.85rem;
  }
  .bulk-result-actions {
    display: flex;
    gap: 0.4rem;
  }
  .dl-bulk.retry {
    background: rgba(255, 60, 120, 0.18);
    border: 1px solid rgba(255, 107, 157, 0.5);
    color: #ffb5cb;
  }
  .dl-bulk.retry:hover {
    background: rgba(255, 60, 120, 0.3);
    color: #ffffff;
  }
  .dl-bulk.dismiss {
    background: transparent;
    color: #a4a0b8;
  }

  /* ---- track list (shared between search + playlist) ---------------------- */

  /* Track tables (playlist / album / Downloaded / search / artist top
     songs). The view is a size container: from 760px of width the artist
     gets its own column (A layout), below that it sits under the title
     so a quarter-screen window keeps readable titles. */
  .track-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .row-num {
    flex: 0 0 28px;
    text-align: right;
    color: var(--ink-3);
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
    display: inline-flex;
    justify-content: flex-end;
    align-items: center;
  }
  .track-row.current .row-num {
    color: var(--accent);
  }
  .track-head {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 0 0 8px;
    margin-bottom: 4px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    color: var(--ink-3);
    font-size: var(--text-sm);
  }
  .track-head .row-num {
    margin-left: 10px;
  }
  /* .view-wrap spaces its children 1.6rem apart; the header belongs to
     the table, so pull the list back up under it. */
  .results-title + .track-list {
    margin-top: calc(14px - 1.6rem);
  }
  .track-head + .track-list {
    margin-top: calc(4px - 1.6rem);
  }
  .th-thumb {
    flex: 0 0 40px;
    margin-left: 4px;
  }
  /* Header cells line up with the row: the row button adds 10px padding
     and 12px gaps where the header row has 8px gaps. */
  .th-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 16px;
    margin: 0 10px 0 4px;
  }
  .th-meta > span {
    flex: 1.5;
  }
  .th-meta > .th-artist {
    flex: 1;
    display: none;
  }
  .th-like,
  .th-dl {
    flex: 0 0 32px;
  }

  .track-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 52px;
    padding: 6px 10px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-1);
    font-size: var(--text-base);
    font-weight: normal;
    cursor: pointer;
    text-align: left;
  }

  .track-row:hover:not(:disabled):not([aria-disabled='true']) {
    background: var(--surface-hover);
  }

  .track-row.current {
    background: rgba(255, 255, 255, 0.1);
  }
  .track-row.current .title {
    color: var(--accent);
  }

  .track-row:disabled {
    opacity: 0.55;
    cursor: default;
  }

  /* Playlist row that YT returned without a playable videoId — track is
     deleted / region-blocked / Premium-only after the user added it.
     We keep the row visible so the count matches the library card AND
     the user can see what's "missing" and clean it up in YT proper, but
     we dim it and italicise the metadata so it's obviously inert. */
  .track-li.unavailable .track-row,
  .track-li.unavailable .dl-btn,
  .track-li.unavailable .like-btn {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .track-li.unavailable .title,
  .track-li.unavailable .artist {
    font-style: italic;
  }
  .track-li.unavailable .thumb {
    filter: grayscale(1);
  }

  .thumb {
    flex: 0 0 auto;
    width: 40px;
    height: 40px;
    border-radius: var(--radius-xs);
    background-color: rgba(255, 255, 255, 0.06);
    background-position: center;
    background-size: cover;
    background-repeat: no-repeat;
    position: relative;
  }

  /* The cover is dimmed while we're resolving its stream URL so the
     centred spinner stays legible against any thumbnail colour. */
  .thumb.resolving::before {
    content: '';
    position: absolute;
    inset: 0;
    background: rgba(0, 0, 0, 0.55);
    border-radius: 6px;
  }
  .thumb-spinner {
    position: absolute;
    inset: 0;
    margin: auto;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 2px solid rgba(255, 255, 255, 0.2);
    border-top-color: var(--accent);
    animation: thumb-spin 0.9s linear infinite;
  }
  @keyframes thumb-spin {
    to {
      transform: rotate(360deg);
    }
  }

  .meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .title {
    color: var(--ink-1);
    font-size: var(--text-base);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .artist {
    color: var(--ink-2);
    font-size: var(--text-sm);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @container view (min-width: 760px) {
    .meta {
      display: grid;
      grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
      align-items: center;
      column-gap: 16px;
    }
    .artist {
      font-size: var(--text-md);
    }
    .th-meta > .th-artist {
      display: block;
    }
  }

  /* Clickable artist name inside a track row's artist line. Hover
     reveals the underline + lightens the colour, signalling it's
     navigable. Lives inside a button (.track-row) so the click handler
     stopPropagations to avoid triggering playback on the parent. */
  .artist-link {
    color: inherit;
    cursor: pointer;
    transition: color 0.15s ease;
  }
  .artist-link:hover,
  .artist-link:focus {
    color: #ffffff;
    text-decoration: underline;
    text-underline-offset: 2px;
    outline: none;
  }

  /* ---- artist view ------------------------------------------------------- */

  .artist-header {
    display: flex;
    gap: 1.4rem;
    align-items: flex-end;
    padding: 1.5rem 0 1.2rem;
    margin-bottom: 0.4rem;
  }
  .artist-photo {
    flex: 0 0 auto;
    width: 168px;
    height: 168px;
    border-radius: 50%;
    background-color: #0e0a16;
    background-position: center;
    background-size: cover;
    background-repeat: no-repeat;
    box-shadow: 0 18px 44px rgba(0, 0, 0, 0.55),
      0 0 0 1px rgba(var(--accent-rgb), 0.22);
  }
  .artist-photo-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    background-color: rgba(255, 255, 255, 0.06);
    color: var(--ink-3);
  }
  .artist-info {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-width: 0;
  }
  .artist-name {
    color: #ffffff;
    font-family: var(--font-display);
    /* Same container sizing as .playlist-title: a long name in a narrow
       view wraps instead of pushing the view sideways. */
    font-size: clamp(24px, 5cqi, 2.4rem);
    font-weight: 600;
    line-height: 1.05;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
  }
  @container view (max-width: 600px) {
    .artist-photo {
      width: 128px;
      height: 128px;
    }
  }
  @media (max-height: 640px) {
    .artist-header {
      padding: 0.6rem 0 0.8rem;
    }
    .artist-photo {
      width: 112px;
      height: 112px;
    }
  }
  .artist-sub {
    color: var(--ink-2);
    font-size: 0.92rem;
  }
  .artist-actions {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    margin-top: 0.6rem;
  }
  /* Round tile-thumbs (used for the "related artists" carousel items
     so artist faces read as faces, not as album squares). */
  .tile-thumb.circle {
    border-radius: 50%;
  }

  .duration {
    flex: 0 0 44px;
    text-align: right;
    color: var(--ink-2);
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
  }

  /* ---- player bar (YT Music style) -------------------------------------- */

  /* Bottom player (1.6.0): full width under all three columns, glass over
     the cover background, progress line along its top edge. */
  .player-bar {
    display: flex;
    flex-direction: column;
    position: relative;
    background: rgba(12, 10, 16, 0.72);
    backdrop-filter: blur(28px);
    -webkit-backdrop-filter: blur(28px);
    border-top: 1px solid var(--hairline);
    flex-shrink: 0;
  }

  /* The seek bar sits at the top of the floating player card. Player has
     border-radius + overflow:hidden, so a fully-flush input would have
     its left/right ends clipped by the rounded corners — the wrapper
     gives it a horizontal inset so the visible track lives inside the
     curve.

     The wrapper has a stable layout height (5px); the input is absolutely
     positioned and extends 10px above + below for a 25px hit area. Hover
     effects (track thickening, thumb fade-in) happen entirely inside the
     absolute input, so they never push anything in the .player-bar
     column up or down. */
  /* The progress line hugs the bar's top edge, full width. The input
     itself is taller (25px hit area) and hangs above the line; hover
     thickens the visible track inside it, so nothing shifts. */
  .seek-wrap {
    position: relative;
    height: 3px;
    margin: 0;
  }
  .seek {
    -webkit-appearance: none;
    appearance: none;
    display: block;
    position: absolute;
    left: 0;
    right: 0;
    /* 13px hit area centred on the 3px line at the bar's top edge (the
       track draws in the input's vertical middle): 5px above the bar —
       it used to hang 11px over the rows above and steal their clicks */
    top: -5px;
    height: 13px;
    padding: 0;
    margin: 0;
    background: transparent;
    cursor: pointer;
    /* No focus halo around the slider — the only visual the user
       should see is the track + thumb. The 25px hit-area input would
       otherwise pick up Chrome's default purple focus ring on click. */
    outline: none;
  }
  .seek:focus,
  .seek:focus-visible {
    outline: none;
  }
  /* Keyboard focus: no ring around the 25px hit area — show the thumb
     and thicken the track instead, same as hover. */
  .seek:focus-visible::-webkit-slider-thumb {
    opacity: 1;
    margin-top: -3px;
  }
  .seek:focus-visible::-webkit-slider-runnable-track {
    height: 5px;
  }
  .seek-wrap,
  .seek-wrap:focus-within {
    outline: none;
  }

  .bottom-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    gap: var(--space-6);
    align-items: center;
    min-height: 84px;
    padding: 0 var(--space-6);
  }

  .now-playing {
    display: flex;
    gap: 14px;
    align-items: center;
    min-width: 0;
  }

  /* Wrapper sized to the cover so absolute children can overlap during
     the crossfade without disturbing the layout of the meta column. */
  .np-cover-wrap {
    flex: 0 0 auto;
    position: relative;
    width: 54px;
    height: 54px;
  }
  .np-cover {
    position: absolute;
    inset: 0;
    border-radius: var(--radius-sm);
    background-color: var(--surface-base);
    background-position: center;
    background-size: cover;
    background-repeat: no-repeat;
  }

  .np-meta {
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
  }

  .np-title {
    max-width: 100%;
    color: var(--ink-1);
    font-size: var(--text-base);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .np-artist {
    max-width: 100%;
    color: var(--ink-2);
    font-size: var(--text-sm);
    font-weight: 400;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button.np-artist {
    padding: 0;
    border: 0;
    border-radius: 0;
    background: none;
    text-align: left;
    cursor: pointer;
  }
  button.np-artist:hover {
    color: var(--ink-1);
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  /* ---- transport (center column) ---- */

  .transport-buttons {
    display: flex;
    gap: 10px;
    align-items: center;
    justify-content: center;
  }

  /* Override the global purple-gradient button rule for control buttons —
     they're icon buttons, not full-width CTAs. */
  .ctrl {
    width: 44px;
    height: 44px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: #e9e3ee;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition:
      background var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out),
      transform var(--dur-fast) var(--ease-out);
  }

  .ctrl:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
  }

  .ctrl.small {
    width: 36px;
    height: 36px;
  }

  /* Shuffle / repeat mode buttons in the player bar. Plain icon when
     off; accent-tinted with a small dot underneath when active. The dot
     is the only thing that visually differentiates "on" from "hovered"
     so the user can see state at a glance even without colour-vision
     contrast. */
  .ctrl.mode {
    position: relative;
  }
  .ctrl.mode.active {
    color: var(--accent);
  }
  .ctrl.mode .mode-dot {
    position: absolute;
    bottom: 3px;
    left: 50%;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--accent);
    transform: translateX(-50%);
    box-shadow: 0 0 6px rgba(var(--accent-rgb), 0.6);
  }

  /* Download chip in the player bar — uses .ctrl.small as the base
     (compact round icon button) and only overrides what's distinctive:
     a softer hover and the green "✓ already downloaded" state so the
     user can tell at a glance whether the current track is on disk.
     position:relative so the .cancel-x overlay can inset against it
     when downloading. */
  .ctrl.small.like-bar {
    flex: none;
    color: var(--ink-2);
  }
  .ctrl.small.like-bar:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
  }
  .ctrl.small.like-bar.liked {
    color: var(--accent);
  }
  .ctrl.small.like-bar.liked:hover {
    background: rgba(255, 255, 255, 0.08);
    color: var(--accent);
  }
  .ctrl.small.like-bar:active {
    transform: scale(0.88);
  }

  .ctrl.small.dl {
    position: relative;
    color: var(--ink-2);
  }
  .ctrl.small.dl.busy:hover {
    color: #ff8db5;
    background: rgba(255, 60, 120, 0.18);
  }
  .ctrl.small.dl.done {
    color: var(--accent);
  }
  .ctrl.small.dl.done:hover {
    background: rgba(255, 60, 120, 0.18);
    color: #ff8db5;
  }
  .ctrl.small.dl:disabled {
    cursor: default;
    opacity: 0.6;
  }

  .ctrl.play {
    width: 48px;
    height: 48px;
    background: var(--ink-1);
    color: var(--surface-base);
  }

  .ctrl.play:hover {
    background: #ffffff;
    color: var(--surface-base);
    transform: scale(1.05);
  }

  /* Inline time readout next to the transport buttons, YT-Music style:
     "0:50 / 2:44". One element, no fixed width, just sits right of next. */
  .time-inline {
    color: var(--ink-2);
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
    margin-left: var(--space-2);
    white-space: nowrap;
  }

  /* Right side of the player: download · queue · mini-player · volume. */
  .player-extras {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-1);
    min-width: 0;
  }
  .ctrl.small.queue-btn.active {
    color: var(--accent);
    background: rgba(255, 255, 255, 0.08);
  }
  /* Player bar in small windows: tighter gaps so the title column keeps
     some width next to the transport and the extras. */
  @media (max-width: 960px) {
    .bottom-row {
      gap: var(--space-4);
      padding: 0 var(--space-4);
    }
    .transport-buttons {
      gap: 4px;
    }
    .now-playing {
      gap: 10px;
    }
    /* Narrow windows: icon buttons keep their size, the volume slider
       gives up the width instead. */
    .player-extras .ctrl.small {
      flex-shrink: 0;
    }
    .player-extras .vol {
      flex: 1 1 110px;
      min-width: 56px;
    }
  }
  @media (max-height: 640px) {
    .bottom-row {
      min-height: 72px;
    }
    .np-cover-wrap {
      width: 48px;
      height: 48px;
    }
  }

  /* ---- up next (Now-playing column + queue popover) ---- */
  .np-queue {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 4px -10px 0;
  }
  .q-label {
    padding: 10px 10px 6px;
    font-size: var(--text-md);
    font-weight: 600;
    color: var(--ink-2);
  }
  .q-note {
    margin: 0;
    padding: 0 10px 6px;
    font-size: var(--text-sm);
    color: var(--ink-3);
  }
  .q-label-similar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 14px;
  }
  .q-chip {
    padding: 2px 8px;
    border-radius: var(--radius-pill);
    background: rgba(var(--accent-rgb), 0.16);
    color: var(--accent);
    font-size: var(--text-xs);
    font-weight: 500;
    white-space: nowrap;
  }
  .q-note-similar {
    padding-top: 8px;
    line-height: 1.45;
  }
  .q-row {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 7px 10px;
    border: 0;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--ink-1);
    font-weight: 400;
    text-align: left;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out);
  }
  .q-row:hover {
    background: var(--surface-hover);
  }
  .q-thumb {
    flex: none;
    width: 42px;
    height: 42px;
    border-radius: var(--radius-xs);
    background-color: rgba(255, 255, 255, 0.06);
    background-size: cover;
    background-position: center;
  }
  .q-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .q-title,
  .q-artist {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .q-title {
    font-size: var(--text-md);
    font-weight: 600;
  }
  .q-artist {
    font-size: var(--text-sm);
    color: var(--ink-2);
  }
  .q-time {
    flex: none;
    font-size: var(--text-sm);
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .queue-pop {
    position: fixed;
    right: var(--space-4);
    bottom: 100px;
    z-index: 40;
    width: 360px;
    max-height: min(60vh, 520px);
    overflow-y: auto;
    padding: var(--space-2);
    border-radius: var(--radius-lg);
    background: rgba(20, 16, 26, 0.94);
    backdrop-filter: blur(28px);
    -webkit-backdrop-filter: blur(28px);
    border: 1px solid rgba(255, 255, 255, 0.08);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
  }
  /* Follows the shorter player bar (see .bottom-row in short windows). */
  @media (max-height: 640px) {
    .queue-pop {
      bottom: 86px;
      max-height: calc(100vh - 86px - 64px);
    }
  }

  /* ---- floating context menu (right-click on tracks) ----
     Fixed-positioned at the user's cursor; dismissed on outside-click
     or ESC (wired in onMount). Renders at the document root so it can
     punch out of any overflow:hidden ancestor. */
  /* Focused itself after a mouse open (see the ctx-menu focus effect): no
     ring on the whole menu, the items show theirs. */
  .ctx-menu:focus {
    outline: none;
  }
  .ctx-menu {
    position: fixed;
    z-index: 1000;
    min-width: 200px;
    padding: 0.3rem;
    background: rgba(22, 19, 28, 0.96);
    backdrop-filter: blur(18px);
    -webkit-backdrop-filter: blur(18px);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 10px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    /* Safety net for a menu taller than a short window (e.g. mini-player):
       cap height to the viewport and scroll. The clampCtxMenu action keeps
       the box inside the window horizontally + vertically; this stops a very
       tall menu from overflowing when there's simply not enough height. */
    max-height: calc(100vh - 16px);
    overflow-y: auto;
    /* Scale-in transition uses the top-left corner as the origin so
       the menu appears to grow OUT of the click point (where its
       absolute-positioned top-left was placed), rather than ballooning
       from its centre and looking detached from the cursor. */
    transform-origin: top left;
  }
  .ctx-item {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    width: 100%;
    padding: 0.5rem 0.7rem;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: #e6dfea;
    font-size: 0.85rem;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
  }
  /* One highlight at a time: hover counts only while the pointer drives the
     menu (it also moves focus there); after an arrow key the focused item
     alone is lit until the pointer moves again. */
  .ctx-menu:not(.kbd) .ctx-item:hover:not(:disabled),
  .ctx-item:focus-visible {
    background: rgba(var(--accent-rgb), 0.18);
    color: #ffffff;
  }
  .ctx-item:focus-visible {
    outline-offset: -2px;
  }
  .ctx-item:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .ctx-item.danger {
    color: #ff8db5;
  }
  .ctx-menu:not(.kbd) .ctx-item.danger:hover:not(:disabled),
  .ctx-item.danger:focus-visible {
    background: rgba(255, 60, 120, 0.18);
    color: #ffffff;
  }
  .ctx-icon {
    flex: 0 0 auto;
    width: 18px;
    height: 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-2);
  }
  .ctx-menu:not(.kbd) .ctx-item:hover:not(:disabled) .ctx-icon,
  .ctx-item:focus-visible .ctx-icon {
    color: #ffffff;
  }
  .ctx-label {
    flex: 1;
  }

  /* ---- toast (transient notification) ----
     Single live message floats above the player bar. Faded purple
     background; auto-dismiss timer lives in the script. Non-clickable
     and pointer-events:none so it never blocks underlying controls. */

  /* ---- in-app confirm dialog ----
     Backdrop dims the underlying app; card matches Settings cards in
     style (glass + accent button), with a danger variant for the
     destructive actions (reset playlist order, clear cache). */
  .confirm-backdrop {
    position: fixed;
    inset: 0;
    z-index: 1100;
    background: rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(2px);
    -webkit-backdrop-filter: blur(2px);
    display: flex;
    align-items: center;
    justify-content: center;
    animation: confirm-bg-in 0.12s ease-out;
  }
  .confirm-card {
    min-width: min(340px, calc(100vw - 32px));
    max-width: min(460px, calc(100vw - 32px));
    /* Small windows: the card scrolls inside instead of running off the
       top and bottom of the window. */
    max-height: calc(100vh - 32px);
    overflow-y: auto;
    padding: 1.4rem 1.5rem 1.2rem;
    background: rgba(22, 19, 28, 0.97);
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 14px;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.6);
    color: #ffffff;
    animation: confirm-card-in 0.16s ease-out;
  }
  .confirm-message {
    font-size: 0.95rem;
    line-height: 1.5;
    color: #e6dcfa;
    margin-bottom: 1.2rem;
  }
  .confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }
  .confirm-btn {
    padding: 0.55rem 1.2rem;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 9px;
    background: transparent;
    color: #e6dfea;
    font-size: 0.88rem;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
  }
  .confirm-btn:hover {
    background: rgba(255, 255, 255, 0.07);
    color: #ffffff;
  }
  .confirm-btn.ok {
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
    border-color: transparent;
    color: #ffffff;
    box-shadow: 0 4px 14px rgba(var(--accent-rgb), 0.4);
  }
  .confirm-btn.ok:hover {
    filter: brightness(1.08);
  }
  .confirm-btn.ok.danger {
    background: linear-gradient(135deg, #ff5c8a, #d92e6f);
    box-shadow: 0 4px 14px rgba(255, 60, 120, 0.45);
  }
  .access-card {
    max-width: min(500px, calc(100vw - 32px));
  }
  .access-title {
    margin: 0 0 0.6rem;
    font-size: 1.05rem;
  }

  /* ---- YouTube account: card, switcher rows, chooser ---- */
  .acct-avatar {
    flex: 0 0 auto;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    overflow: hidden;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--accent);
  }
  .acct-avatar.big {
    width: 56px;
    height: 56px;
  }
  /* .skel is defined later with the same specificity and would make the
     placeholder a rounded square. */
  .skel.acct-avatar {
    border-radius: 50%;
  }
  .acct-avatar img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .acct-initial {
    color: #150b18;
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 700;
    line-height: 1;
  }
  .acct-avatar.big .acct-initial {
    font-size: 1.5rem;
  }
  .acct-skel-name {
    width: min(220px, 70%);
    height: 14px;
  }
  .acct-skel-sub {
    width: min(160px, 50%);
  }
  .acct-name-line {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    min-width: 0;
  }
  .acct-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .acct-ids {
    overflow-wrap: anywhere;
  }
  .acct-chip {
    flex: 0 0 auto;
    padding: 2px 8px;
    border: 1px solid var(--outline);
    border-radius: 999px;
    color: var(--ink-2);
    font-size: var(--text-xs);
    font-weight: 600;
    line-height: 1.4;
    white-space: nowrap;
  }
  .acct-no-premium {
    color: var(--ink-1);
  }
  .acct-chip.premium {
    border-color: transparent;
    background: rgba(var(--accent-rgb), 0.18);
    color: var(--accent);
  }
  /* The account card puts its buttons under the text: beside it, the
     no-shrink .set-row-ctl pair left the name and email ~110-180px in mid
     widths. Two classes beat .set-row-ctl and its 520px container rule. */
  .set-row.acct-main {
    flex-wrap: wrap;
    row-gap: 12px;
  }
  .acct-main .acct-btns {
    flex: 1 1 100%;
    flex-wrap: wrap;
    justify-content: flex-start;
  }
  /* Avatar (56px) + row gap (20px): lines up with the text column. Cards
     without an avatar (empty/error) keep the buttons at the left edge. */
  .acct-main:has(> .acct-avatar) .acct-btns {
    padding-left: 76px;
  }
  @container view (max-width: 520px) {
    .acct-main:has(> .acct-avatar) .acct-btns {
      padding-left: 0;
    }
  }
  .acct-notes {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 0 14px;
  }
  .acct-note {
    margin: 0;
    color: var(--ink-1);
    font-size: var(--text-sm);
    line-height: 1.5;
  }
  .acct-note.warn {
    color: #ffc58a;
  }
  .acct-list {
    padding: 4px 8px;
  }
  /* Profiles get a neutral initial circle: the accent one means an account. */
  .acct-avatar.prof-avatar {
    background: rgba(255, 255, 255, 0.1);
  }
  .prof-avatar .acct-initial {
    color: var(--ink-1);
  }
  .prof-line {
    margin: 0 0 10px;
    overflow-wrap: anywhere;
  }
  .prof-notes {
    padding-bottom: 8px;
  }
  .prof-rows {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0 -8px 8px;
  }
  /* Overrides the scoped generic `button {}` accent pill. */
  .acct-row {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-width: 0;
    padding: 10px 12px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-1);
    font-size: var(--text-md);
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease-out);
  }
  .acct-row:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.06);
    color: #ffffff;
  }
  .acct-row.selected {
    color: #ffffff;
  }
  .acct-row:disabled {
    opacity: 1;
    cursor: default;
  }
  .acct-row:disabled:not([aria-busy='true']) {
    opacity: 0.6;
  }
  .acct-row-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .acct-row-name,
  .acct-row-sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .acct-row-name {
    font-weight: 600;
  }
  .acct-row-sub {
    color: var(--ink-2);
    font-size: var(--text-sm);
  }
  .acct-row-mark {
    flex: 0 0 18px;
    display: inline-flex;
    justify-content: center;
    color: var(--accent);
  }
  /* Brand channels under their Google account, like .prof-rows. */
  .acct-sub-rows {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-left: 28px;
    /* Inside .set-group the `> * + *` separator would draw a line above the
       brand block only; account rows have no separators, so neither does this. */
    border-top: none;
  }
  .acct-row-kind {
    color: var(--accent);
    font-weight: 600;
  }
  .acct-parent {
    overflow-wrap: anywhere;
  }
  .acct-chooser {
    width: min(460px, 92vw);
    min-width: 0;
    max-height: 86vh;
    display: flex;
    flex-direction: column;
    -webkit-app-region: no-drag;
  }
  .acct-chooser .confirm-message {
    margin-bottom: 0.8rem;
  }
  .acct-chooser-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    margin: 0 -0.6rem 1rem;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  @keyframes confirm-bg-in {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @keyframes confirm-card-in {
    from { opacity: 0; transform: translateY(8px) scale(0.97); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }

  /* ---- add-to-playlist modal ----
     Same glass-card language as the confirm dialog, but laid out for a
     compact, window-adaptive playlist picker. The card caps its size to
     a fraction of the viewport (min() against vw/vh) so it stays usable
     when the player is a small floating window, and the tile grid uses
     auto-fill so column count tracks the available width. */
  .add-backdrop {
    position: fixed;
    inset: 0;
    z-index: 1100;
    background: rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(2px);
    -webkit-backdrop-filter: blur(2px);
    display: flex;
    align-items: center;
    justify-content: center;
    animation: confirm-bg-in 0.12s ease-out;
  }
  .add-card {
    display: flex;
    flex-direction: column;
    width: min(440px, 92vw);
    max-height: min(560px, 82vh);
    padding: 1.1rem 1.2rem 1.2rem;
    background: rgba(22, 19, 28, 0.97);
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 14px;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.6);
    color: #ffffff;
    animation: confirm-card-in 0.16s ease-out;
  }
  .add-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 0.7rem;
  }
  .add-title {
    font-size: 1.05rem;
    font-weight: 700;
  }
  .add-close {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }
  .add-close:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
  }
  .add-track {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    padding: 0.5rem 0.6rem;
    margin-bottom: 0.8rem;
    background: rgba(255, 255, 255, 0.04);
    border-radius: 10px;
  }
  .add-track-cover {
    flex: 0 0 auto;
    width: 40px;
    height: 40px;
    border-radius: 6px;
    object-fit: cover;
    background: rgba(255, 255, 255, 0.06);
  }
  .add-track-meta {
    min-width: 0;
  }
  .add-track-title {
    font-size: 0.88rem;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .add-track-artist {
    font-size: 0.78rem;
    color: var(--ink-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .add-loading {
    display: flex;
    justify-content: center;
    padding: 1.5rem 0 2rem;
  }
  .add-empty {
    padding: 1.2rem 0.2rem;
    text-align: center;
    color: var(--ink-2);
    font-size: 0.88rem;
  }
  .add-search {
    width: 100%;
    margin-bottom: 0.8rem;
    padding: 0.55rem 0.8rem;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 9px;
    color: #ffffff;
    font-size: 0.85rem;
    outline: none;
  }
  .add-search:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .add-search::placeholder {
    color: var(--ink-3);
  }
  .add-search:focus {
    border-color: rgba(var(--accent-rgb), 0.55);
  }
  .add-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
    gap: 0.7rem;
    overflow-y: auto;
    /* Let the grid scroll inside the capped card instead of growing it. */
    padding: 0.1rem 0.2rem 0.2rem 0.1rem;
    margin: 0 -0.2rem;
  }
  .add-tile {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    padding: 0;
    border: none;
    background: transparent;
    color: #e6dfea;
    cursor: pointer;
    text-align: left;
  }
  .add-tile:disabled {
    cursor: default;
  }
  .add-tile-cover {
    position: relative;
    width: 100%;
    aspect-ratio: 1 / 1;
    border-radius: 8px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.06);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
    transition: transform 0.14s ease, box-shadow 0.14s ease;
  }
  .add-tile:hover:not(:disabled) .add-tile-cover {
    transform: translateY(-2px);
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.5);
  }
  .add-tile-cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .add-tile-placeholder {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
  }
  .add-tile-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(15, 10, 28, 0.55);
  }
  .add-tile-title {
    font-size: 0.78rem;
    font-weight: 500;
    line-height: 1.25;
    /* Two-line clamp so long playlist names don't blow out tile height. */
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .add-more {
    margin-top: 0.8rem;
    padding: 0.5rem;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 9px;
    background: transparent;
    color: #e6dfea;
    font-size: 0.83rem;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }
  .add-more:hover {
    background: rgba(255, 255, 255, 0.07);
    color: #ffffff;
  }

  /* Always-mounted live region; takes no space in the layout. The pill
     inside is position: fixed, so it still lands relative to the window. */
  .toast-live {
    position: fixed;
    /* A fixed box is its own stacking context: carry the toast's layer. */
    z-index: 999;
    width: 0;
    height: 0;
    overflow: visible;
  }
  .toast {
    position: fixed;
    left: 50%;
    bottom: 110px;
    transform: translateX(-50%);
    z-index: 999;
    padding: 0.6rem 1.1rem;
    background: rgba(28, 24, 34, 0.94);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(var(--accent-rgb), 0.35);
    border-radius: 20px;
    color: #ffffff;
    font-size: 0.85rem;
    font-weight: 500;
    /* A long message wraps inside the window instead of at half its width
       (left: 50% leaves the shrink-to-fit box only the right half). */
    width: max-content;
    max-width: min(560px, calc(100vw - 32px));
    text-align: center;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    pointer-events: none;
    animation: toast-in 0.18s ease-out;
  }
  /* The mini window is ~108-320px tall: sit at the bottom edge of the card
     instead of 110px up (off-screen in the compact pill). */
  main.mini .toast {
    bottom: 8px;
    max-width: calc(100vw - 16px);
    padding: 0.35rem 0.8rem;
    font-size: 0.75rem;
    border-radius: 14px;
  }
  /* Compact mini pill: read out, not drawn (it would hide the title). */
  main .toast.toast-sr {
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
    animation: none;
  }
  @keyframes toast-in {
    from { opacity: 0; transform: translateX(-50%) translateY(8px); }
    to { opacity: 1; transform: translateX(-50%) translateY(0); }
  }

  /* ---- range sliders (seek + volume) ----
     YT-Music-style: very thin grey track that grows a filled purple bar
     under the played portion. Fill width is driven by an inline `--p` CSS
     var so the rule stays declarative.

     For the SEEK bar we anchor the track to the TOP of the input (not the
     centre) — that's what makes the strip read as a top border instead of
     a floating control. We do this by using a transparent top border on
     the runnable-track plus a normal background for the visible track
     below it. Hover thickens the visible track. */
  .seek:disabled {
    cursor: default;
    opacity: 0.5;
    pointer-events: none;
  }

  .seek::-webkit-slider-runnable-track {
    height: 3px;
    border-radius: 999px;
    background: linear-gradient(
      to right,
      var(--accent) 0%,
      var(--accent-2) var(--p, 0%),
      rgba(255, 255, 255, 0.1) var(--p, 0%),
      rgba(255, 255, 255, 0.1) 100%
    );
    transition: height 0.12s ease;
  }

  .seek:hover::-webkit-slider-runnable-track {
    height: 5px;
  }

  .seek::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    margin-top: -4px;
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: var(--accent);
    border: none;
    opacity: 0;
    transition: opacity 0.15s ease;
  }

  .seek:hover::-webkit-slider-thumb {
    opacity: 1;
    margin-top: -3px;
  }

  /* Volume — same look but anchored centred (it lives inline with controls,
     not as a top edge). No focus halo either; just the track + thumb. */
  .vol {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    max-width: 110px;
    height: 14px;
    margin: 0;
    padding: 0;
    background: transparent;
    cursor: pointer;
    outline: none;
  }
  .vol:focus,
  .vol:focus-visible {
    outline: none;
  }
  .vol:focus-visible::-webkit-slider-thumb {
    opacity: 1;
  }

  .vol::-webkit-slider-runnable-track {
    height: 3px;
    border-radius: 999px;
    background: linear-gradient(
      to right,
      var(--accent) 0%,
      var(--accent-2) var(--p, 0%),
      rgba(255, 255, 255, 0.1) var(--p, 0%),
      rgba(255, 255, 255, 0.1) 100%
    );
  }

  .vol:hover::-webkit-slider-runnable-track {
    height: 4px;
  }

  .vol::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    margin-top: -5px;
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: #ffffff;
    border: none;
    opacity: 0;
    transition: opacity 0.15s ease;
  }

  .vol:hover::-webkit-slider-thumb {
    opacity: 1;
  }

  /* ---- volume column ---- */

  .volume {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    justify-content: flex-end;
  }

  .vol {
    max-width: 110px;
  }

  audio {
    display: none;
  }

  .resolving-bar {
    padding: 0.4rem 2rem;
    color: var(--ink-2);
    font-size: 0.84rem;
    background: rgba(var(--accent-rgb), 0.08);
    border-top: 1px solid #241a38;
    flex-shrink: 0;
  }

  .resolving-bar.error {
    color: #ff6b9d;
    background: rgba(255, 60, 120, 0.1);
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }
  .err-text {
    flex: 1;
    min-width: 0;
  }
  /* Overrides the generic accent-pill button rule. */
  .resolving-bar .err-btn {
    flex: 0 0 auto;
    background: transparent;
    border: 1px solid currentColor;
    border-radius: 6px;
    color: inherit;
    padding: 0.15rem 0.6rem;
    font-size: 0.8rem;
    font-weight: 600;
    white-space: nowrap;
  }
  .resolving-bar .err-btn.ghost {
    border-color: transparent;
  }
  @media (max-width: 960px) {
    .resolving-bar {
      padding: 0.4rem 1rem;
    }
  }
  .mini-err-dot {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 10px;
    height: 10px;
    min-width: 0;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: #ff6b9d;
    box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.5);
    cursor: pointer;
    -webkit-app-region: no-drag;
    z-index: 2;
  }
  /* ---- loading skeletons ------------------------------------------------
     Defined last so .skel's background wins over the shapes it borrows
     (.tile-thumb, .pin-tile-cover, .artist-photo). */
  .skel {
    display: block;
    position: relative;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.07) !important;
    border-radius: var(--radius-sm);
    box-shadow: none !important;
  }
  .skel::after {
    content: '';
    position: absolute;
    inset: 0;
    transform: translateX(-100%);
    background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.07), transparent);
    animation: skel-shimmer 1.6s var(--ease-in-out) infinite;
  }
  @keyframes skel-shimmer {
    to {
      transform: translateX(100%);
    }
  }
  .skel-page {
    display: flex;
    flex-direction: column;
    gap: 1.6rem;
  }
  .skel-heading {
    width: 180px;
    height: 20px;
    border-radius: 6px;
  }
  .skel-title {
    width: min(360px, 60%);
    height: 34px;
    border-radius: 8px;
  }
  .skel-line {
    height: 12px;
    border-radius: 6px;
  }
  .skel-line.short {
    height: 10px;
  }
  .skel-rows {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .skel-row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 52px;
    padding: 6px 10px;
  }
  .skel-num {
    flex: 0 0 14px;
    height: 10px;
    margin-left: 14px;
    border-radius: 4px;
  }
  .skel-thumb {
    flex: 0 0 40px;
    height: 40px;
    border-radius: var(--radius-xs);
  }
  .skel-lines {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .skel-time {
    flex: 0 0 34px;
    height: 10px;
    margin-right: 6px;
    border-radius: 4px;
  }
  .skel-card {
    cursor: default;
  }
  .skel-card:hover .tile-thumb {
    transform: none;
  }
  .skel-card .skel-line {
    margin-top: 2px;
  }
  .skel-artist-info {
    flex: 1;
    gap: 12px;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
