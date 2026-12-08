// fresh: never return a cached URL (the last one failed to play).
// skipOffline: bypass the downloaded media:// file (it failed to play).
export interface ResolveOptions {
  fresh?: boolean
  skipOffline?: boolean
}

export interface ResolvedAudio {
  title: string
  format: string
  streamUrl: string
  source: 'offline' | 'cache' | 'network'
  // ms epoch from googlevideo's expire=, null for media:// or unknown.
  expiresAt: number | null
}

// Rejections from audio:resolve and metadata:* carry
// `ECODA_ERR:<code>: <detail>` somewhere in the message (Electron prefixes
// its own text), so match it with /ECODA_ERR:([a-z-]+):/.
// audio:resolve codes: auth | not-connected | rate-limited | network |
// unavailable | timeout | resolve | invalid.
// metadata codes: auth | rate-limited | timeout | network | http | unknown.

export interface DetectedBrowser {
  id: string
  name: string
}

// One Google account signed in to the connected browser.
export interface AccountInfo {
  index: number            // X-Goog-AuthUser index at discovery time
  // Stable key: the UC… channel id, or 'em:' + 16 hex chars (sha256 of the
  // email) for a Google account without a channel, 'pg:' + pageId for a
  // brand channel without a usable channel id; '' when not selectable.
  channelId: string
  name: string
  handle: string | null    // '@…'
  photo: string | null     // https URL, upsized to ~176px when the suffix allows
  email: string | null
  premium: boolean | null  // null = unknown
  selectable?: boolean     // false: signed in, but no channel and no email to key it by
  // Brand channel of a Google account: its pageId (digits); it shares the
  // parent's index, email and premium. The Google account itself: null.
  // A brand's key is its UC… channel id, or 'pg:' + pageId when none.
  pageId: string | null
  parentKey: string | null // brand: the parent Google account's channelId key; Google account: null
}
// 'empty' = the browser has no signed-in YouTube account.
export type AccountStatus =
  | 'loading'
  | 'ok'
  | 'needs-choice'
  | 'missing'
  | 'empty'
  | 'error'
  | 'not-connected'
export interface AccountState {
  status: AccountStatus
  accounts: AccountInfo[]
  selectedChannelId: string | null
  selectedName: string | null      // from config, so 'missing' can name it
  activeIndex: number              // index currently used for all requests
  activePageId: string | null      // brand channel acted for; null = the Google account itself
  audioFollowsAccount: boolean | null // false = yt-dlp patch failed to apply; null = unknown yet
  error: string | null             // ECODA_ERR-coded message on 'error'
}

// One profile of the connected browser (the cookies eCoda reads).
export interface BrowserProfile {
  id: string                // firefox-family: absolute dir path; chromium: dir name
  name: string              // display label
  email: string | null      // chromium Google account, if any
  lastUsed: number | null   // ms epoch (cookie db mtime)
  isDefault: boolean
}
export type ProfileStatus = 'loading' | 'single' | 'chosen' | 'needs-choice' | 'missing' | 'unsupported' | 'not-connected'
export interface ProfileState {
  status: ProfileStatus
  browser: string | null      // browser id (e.g. 'firefox')
  profiles: BrowserProfile[]
  selectedId: string | null   // saved choice
  selectedName: string | null
  activeId: string | null     // profile yt-dlp currently uses; null = browser default (most recent)
}

export interface SearchResult {
  id: string
  title: string
  artist: string
  duration: string
  thumbnail: string
  // True when this is a playlist row YT returned without a playable
  // videoId (deleted / region-blocked / Premium-only after the user
  // added it). UI renders it dimmed + non-clickable; player skips it.
  unavailable?: boolean
  // YT's unique per-playlist row id. Two rows of the same videoId in
  // the same playlist have different setVideoIds — used as the key for
  // pin / reshuffle / drag-reorder persistence so duplicate rows can
  // be pinned independently. Absent on non-playlist surfaces (search,
  // Home, Downloaded) where the rendering falls back to videoId.
  setVideoId?: string
  // Whether the user has liked this track. Sourced from the row's
  // `likeStatus` in the page-proxy response (most playlist rows carry
  // it); forced to true for Liked Music. Drives the inline heart
  // toggle in the renderer.
  liked?: boolean
  // ChannelId ("UC…") of the primary artist on the row. Lets the
  // renderer make the artist line a clickable link into the artist
  // view. Absent on rows where YT didn't return a navigation endpoint.
  artistId?: string
}

export type HomeItemType = 'playlist' | 'album' | 'song' | 'video' | 'artist'

export interface HomeItem {
  id: string
  type: HomeItemType
  title: string
  subtitle: string
  thumbnail: string
}

export interface HomeSection {
  title: string
  items: HomeItem[]
}

export interface PlaylistView {
  title: string
  subtitle: string
  thumbnail: string
  tracks: SearchResult[]
  // Album-specific extras — present when the browseId resolved to an
  // album (MPRE… / OLAK…). The renderer uses these for header polish
  // (Album label, year line, clickable artist link).
  isAlbum?: boolean
  year?: string
  artistName?: string
  artistId?: string
  // True when a continuation page failed (after one retry) or the page cap
  // was hit: `tracks` is only the beginning of the list.
  partial?: boolean
}

export interface ArtistView {
  title: string
  subtitle: string
  thumbnail: string
  songs: SearchResult[]
  sections: HomeSection[]
}

export interface PinnedPlaylist {
  id: string
  title: string
  thumbnail: string
}

export interface RecentPlaylist {
  id: string
  title: string
  thumbnail: string
}

export type UpdatePhase =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'

export interface UpdateState {
  // app.getVersion()
  currentVersion: string
  phase: UpdatePhase
  // Set only when phase === 'disabled'.
  disabledReason: 'dev' | 'unsupported' | null
  // Newest version found; always null when phase is idle / up-to-date / disabled.
  version: string | null
  // === (version !== null); drives the sidebar and «О программе» dot.
  hasUpdate: boolean
  // 0..100 float while downloading, else null.
  percent: number | null
  // Bytes, while downloading.
  transferred: number | null
  total: number | null
  recommended: boolean
  // Text after `recommended:`; null if none. Plain text, max 200 chars.
  recommendedReason: string | null
  // This version failed to install before, so it is never automatic.
  failed: boolean
  // «Обновляться автоматически», default true.
  autoUpdate: boolean
  // Downloaded (or staged on macOS) and WILL install on quit.
  installOnQuit: boolean
  // The user asked to install; the app restarts when the download ends.
  installAfterDownload: boolean
  // ms epoch of the last successful check.
  checkedAt: number | null
  // Raw message; the renderer shows it via presentError(error, 'updater').
  error: string | null
  errorStage: 'check' | 'download' | 'install' | null
  justInstalled: string | null
}

export type DefaultTab = 'home' | 'library' | 'downloaded'

export interface YtdlpVersionInfo {
  active: string | null
  source: 'bundled' | 'downloaded'
  bundled: string | null
  downloaded: string | null
  checkedAt: number | null
}

export type YtdlpCheckResult =
  | { kind: 'updated'; version: string }
  | { kind: 'up-to-date' }
  | { kind: 'error'; message: string }

export type Lang = 'ru' | 'en'

export type AudioQuality = 'best' | 'medium' | 'low'

export type RepeatMode = 'off' | 'one' | 'all'

export type CloseAction = 'tray' | 'quit'

export type MediaKeyMode = 'system' | 'global'

export interface AudioOutputDevice {
  id: string
  label: string
}

export interface EqualizerState {
  enabled: boolean
  preset: string
  gains: number[]
}

// OBS widget (main: src/main/widget-logic.ts / widget.ts).
export type WidgetView = 'card' | 'strip' | 'cover' | 'text'
export type WidgetAnchor =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'center'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right'

export interface WidgetSettings {
  enabled: boolean // default false
  view: WidgetView // default 'card'
  showMode: 'always' | 'onChange' // default 'always'
  holdSec: number // 5..30 integer, default 12
  showNext: boolean // default true
  visualizer: boolean // default true
  hideOnPause: boolean // default true
  scale: number // 50..150, multiple of 5, default 100
  plate: number // 0..100, multiple of 5, default 85
  accent: 'cover' | 'brand' | 'custom' // default 'cover'
  accentColor: string // '#rrggbb', default '#c97df6'; used when accent === 'custom'
  accentGradient: boolean // default false; custom accent goes accentColor → accentColor2
  accentColor2: string // '#rrggbb', default '#ff6dc8'
  plateMode: 'cover' | 'dark' | 'light' | 'custom' // default 'cover' (blurred cover backdrop / dark plates)
  plateColor: string // '#rrggbb', default '#16141c'; used when plateMode === 'custom'
  plateGradient: boolean // default false; custom plate goes plateColor → plateColor2
  plateColor2: string // '#rrggbb', default '#2a1838'
  plateAngle: number // 0..345, multiple of 15, default 135 (CSS linear-gradient angle)
  anchor: WidgetAnchor // where the widget sits inside the OBS source, default 'bottom-left'
}

// A saved look: only how the widget looks, not when it shows.
export type WidgetLook = Pick<
  WidgetSettings,
  | 'view'
  | 'scale'
  | 'plate'
  | 'showNext'
  | 'visualizer'
  | 'accent'
  | 'accentColor'
  | 'accentGradient'
  | 'accentColor2'
  | 'plateMode'
  | 'plateColor'
  | 'plateGradient'
  | 'plateColor2'
  | 'plateAngle'
>

export interface WidgetPreset {
  id: string // short random string
  name: string // trimmed, 1..40 characters
  look: WidgetLook
}

export interface WidgetStatus {
  running: boolean
  port: number | null
  url: string | null // 'http://127.0.0.1:<port>/' when running, else null
  clients: number // open SSE connections (the Settings preview iframe counts)
  error: 'port-busy' | 'failed' | null
  baseSizes: Record<WidgetView, { w: number; h: number }> // widget box + margins per view at scale 100
  canvas: { w: number; h: number } // the one OBS source size for every view and scale
}

export interface WidgetNowPlaying {
  id: string // videoId
  title: string
  artist: string
  cover: string // https URL, or 'media://thumb/<videoId>' for downloaded tracks, or ''
  duration: number // seconds, 0 if unknown
  position: number // seconds at the moment of sending
  paused: boolean
  accent: string // '#rrggbb' current cover accent (brand violet fallback)
  next: { title: string; artist: string } | null
}

export type TrayCommand = 'play-pause' | 'next' | 'prev'

export type MiniLayout = 'compact' | 'square'

export interface PlaylistOverride {
  order: string[]
  pinned: string[]
  prependOnAdd?: boolean
}

export interface DownloadInfo {
  videoId: string
  title: string
  artist: string
  thumbnail: string
}

export interface DownloadedTrack {
  videoId: string
  title: string
  artist: string
  thumbnail: string
  ext: string
  sizeBytes: number
  downloadedAt: number
}

export interface DownloadProgress {
  done: number
  total: number
  videoId: string
  title: string
  errored: boolean
  errorReason?: string
}

export interface SessionTrack {
  id: string
  title: string
  artist: string
  thumbnail: string
  duration?: string
}

export interface LastSession {
  track: SessionTrack
  sourceList: SessionTrack[]
  sourceListId?: string
  sourceListTitle?: string
  currentTime: number
  // Index of the playing row in sourceList (stored verbatim; absent in
  // sessions saved by older versions).
  cursorIndex?: number
  // The track came from the autoplay tail, not from sourceList.
  afterList?: boolean
}

export interface CacheVerifyResult {
  manifestEntries: number
  filesOnDisk: number
  removedDeadEntries: number
  recoveredOrphans: number
  totalAfter: number
}

export interface DownloadManySummary {
  ok: number
  failed: Array<{ videoId: string; title: string; reason: string }>
}

export interface DownloadsPlaylistView {
  title: string
  subtitle: string
  thumbnail: string
  totalBytes: number
  tracks: Array<{
    id: string
    title: string
    artist: string
    duration: string
    thumbnail: string
    sizeBytes: number
  }>
}

export interface EcodaApi {
  resolveAudio: (input: string, opts?: ResolveOptions) => Promise<ResolvedAudio>
  prefetchAudio: (ids: string[]) => Promise<boolean>
  auth: {
    browsers: () => Promise<DetectedBrowser[]>
    status: () => Promise<string | null>
    // 'needs-access' (macOS only): the browser's data dir isn't readable
    // without Full Disk Access — prompt instead of "no login found".
    connect: (browser: string) => Promise<boolean | 'needs-access'>
    disconnect: () => Promise<boolean>
    openYouTube: () => Promise<boolean>
    needsAccessStatus: () => Promise<string | null>
    onNeedsAccess: (cb: (browser: string) => void) => () => void
    openAccessSettings: () => Promise<boolean>
    relaunch: () => Promise<boolean>
    // 'account': the active YouTube account changed (picked in Settings, or
    // its browser index moved).
    onRefreshed: (cb: (info: { reason: 'startup' | 'auth-error' | 'account' }) => void) => () => void
    onExpired: (cb: (info: { reason: 'logged-out' | 'rejected' }) => void) => () => void
  }
  account: {
    getState: () => Promise<AccountState>
    select: (channelId: string) => Promise<{ ok: boolean; error?: string }>
    refresh: () => Promise<AccountState>          // re-discover
    onState: (cb: (s: AccountState) => void) => () => void   // 'account:state' event
  }
  profile: {
    getState: () => Promise<ProfileState>
    select: (id: string) => Promise<{ ok: boolean; error?: string }>
    refresh: () => Promise<ProfileState>
    onState: (cb: (s: ProfileState) => void) => () => void   // 'profile:state' event
  }
  metadata: {
    search: (query: string) => Promise<SearchResult[]>
    home: () => Promise<HomeSection[]>
    playlist: (id: string) => Promise<PlaylistView>
    libraryPlaylists: () => Promise<HomeSection>
    like: (videoId: string, like: boolean) => Promise<boolean>
    radio: (videoId: string) => Promise<SearchResult[]>
    artist: (channelId: string) => Promise<ArtistView>
  }
  playlist: {
    addable: () => Promise<HomeItem[]>
    recent: () => Promise<RecentPlaylist[]>
    addTrack: (playlist: RecentPlaylist, videoId: string) => Promise<boolean>
    removeTrack: (playlistId: string, videoId: string, setVideoId: string) => Promise<boolean>
  }
  library: {
    prepare: () => Promise<{ ok: true; cookies: number } | { ok: false; error: string }>
  }
  downloads: {
    status: (ids: string[]) => Promise<string[]>
    list: () => Promise<DownloadedTrack[]>
    stats: () => Promise<{ tracks: number; bytes: number }>
    track: (info: DownloadInfo) => Promise<DownloadedTrack>
    playlist: (tracks: DownloadInfo[]) => Promise<DownloadManySummary>
    delete: (videoId: string) => Promise<boolean>
    clearAll: () => Promise<number>
    verify: () => Promise<CacheVerifyResult>
    asPlaylist: () => Promise<DownloadsPlaylistView>
    cancel: (videoId: string) => Promise<boolean>
    cancelAll: () => Promise<void>
    onProgress: (cb: (p: DownloadProgress) => void) => () => void
    onTrackProgress: (cb: (p: { videoId: string; percent: number }) => void) => () => void
  }
  app: {
    info: () => Promise<{
      name: string
      version: string
      userData: string
      logPath: string
      offlineDir: string
      repoUrl: string
    }>
    // Opens one of eCoda's own locations in Explorer / Finder.
    openLocation: (which: 'userData' | 'offline' | 'log') => Promise<boolean>
    copyText: (text: string) => Promise<boolean>
    // macOS natural scrolling on (wheel deltaY sign flipped); false elsewhere.
    naturalScroll: () => Promise<boolean>
  }
  window: {
    minimize: () => Promise<void>
    toggleMaximize: () => Promise<boolean>
    close: () => Promise<void>
    isMaximized: () => Promise<boolean>
    onMaximizeChanged: (cb: (isMax: boolean) => void) => () => void
    enterMini: (layout: MiniLayout) => Promise<void>
    setMiniLayout: (layout: MiniLayout) => Promise<void>
    exitMini: () => Promise<void>
    onMiniChanged: (
      cb: (state: { active: boolean; layout: MiniLayout }) => void
    ) => () => void
  }
  ytdlp: {
    info: () => Promise<YtdlpVersionInfo>
    check: () => Promise<{ result: YtdlpCheckResult; info: YtdlpVersionInfo }>
  }
  updater: {
    getState: () => Promise<UpdateState>
    // Manual check. Never rejects; a no-op while downloading / installing / busy.
    check: () => Promise<UpdateState>
    // downloaded: restart and install now. available, or error with a
    // version: download, then restart. downloading: restart when it ends.
    install: () => Promise<{ ok: boolean }>
    setAutoUpdate: (on: boolean) => Promise<UpdateState>
    // Full snapshot on every change (progress at most once per integer % or 500 ms).
    onState: (cb: (s: UpdateState) => void) => () => void
    onReveal: (cb: () => void) => () => void
  }
  settings: {
    // A stored 'search' or unknown value reads as 'home'.
    getDefaultTab: () => Promise<DefaultTab>
    setDefaultTab: (tab: DefaultTab) => Promise<void>
    getAutoContinue: () => Promise<boolean>
    setAutoContinue: (on: boolean) => Promise<void>
    // «Записывать прослушивания в историю YouTube». Missing = on. Turning it
    // off also drops the plays waiting to be sent.
    getReportHistory: () => Promise<boolean>
    setReportHistory: (on: boolean) => Promise<void>
    getPinned: () => Promise<PinnedPlaylist[]>
    togglePin: (item: PinnedPlaylist) => Promise<boolean>
    updatePinSnapshot: (item: PinnedPlaylist) => Promise<void>
    getLang: () => Promise<Lang>
    setLang: (lang: Lang) => Promise<void>
    getAudioQuality: () => Promise<AudioQuality>
    setAudioQuality: (q: AudioQuality) => Promise<void>
    getShuffleMode: () => Promise<boolean>
    setShuffleMode: (on: boolean) => Promise<void>
    getRepeatMode: () => Promise<RepeatMode>
    setRepeatMode: (m: RepeatMode) => Promise<void>
    getPlaylistOverride: (id: string) => Promise<PlaylistOverride | null>
    setPlaylistOverride: (id: string, override: PlaylistOverride | null) => Promise<void>
    getCloseAction: () => Promise<CloseAction>
    setCloseAction: (action: CloseAction) => Promise<void>
    getMediaKeyMode: () => Promise<MediaKeyMode>
    setMediaKeyMode: (mode: MediaKeyMode) => Promise<void>
    getMediaKeyStatus: () => Promise<{
      bootMode: MediaKeyMode
      active: boolean
      fellBack: boolean
    }>
    getAudioOutputDevice: () => Promise<AudioOutputDevice | null>
    setAudioOutputDevice: (dev: AudioOutputDevice | null) => Promise<void>
    getCrossfadeDuration: () => Promise<number>
    setCrossfadeDuration: (seconds: number) => Promise<void>
    getVolume: () => Promise<number>
    setVolume: (value: number) => Promise<void>
    getEqualizer: () => Promise<EqualizerState>
    setEqualizer: (state: EqualizerState) => Promise<void>
  }
  tray: {
    onCommand: (cb: (cmd: TrayCommand) => void) => () => void
  }
  session: {
    get: () => Promise<LastSession | null>
    set: (s: LastSession) => Promise<void>
    // Cheap position update for the saved session's track; ignored for any
    // other track id. Main writes it to disk at most every ~10 s.
    setPosition: (trackId: string, time: number) => Promise<void>
    clear: () => Promise<void>
  }
  history: {
    // A counted play. Main checks the setting and the connection, sends it
    // or queues it; resolves either way (rejects only for a bad id).
    // `playId` identifies this play (lib/play-count): the same play sent
    // twice is queued once, two plays of one track are two entries.
    report: (videoId: string, playId: string) => Promise<void>
    flush: () => Promise<void>
  }
  widget: {
    getSettings: () => Promise<WidgetSettings>
    // Normalized full settings back; starts/stops the server when `enabled`
    // flips; broadcasts to SSE clients.
    setSettings: (patch: Partial<WidgetSettings>) => Promise<WidgetSettings>
    getStatus: () => Promise<WidgetStatus>
    // Try to start again after an error (no-op if not enabled).
    retry: () => Promise<WidgetStatus>
    // Saved looks. Every change returns the whole (normalized) list.
    getPresets: () => Promise<WidgetPreset[]>
    // Snapshot of the current settings' look. With `id`: overwrites that
    // preset (keeps its name unless a non-empty one is given). Without: a
    // new preset (ignored when 20 exist or the name is empty).
    savePreset: (name: string, id?: string) => Promise<WidgetPreset[]>
    // Merges the look into the settings, saves, broadcasts to SSE; unknown
    // id → current settings unchanged.
    applyPreset: (id: string) => Promise<WidgetSettings>
    renamePreset: (id: string, name: string) => Promise<WidgetPreset[]>
    deletePreset: (id: string) => Promise<WidgetPreset[]>
    onStatus: (cb: (s: WidgetStatus) => void) => () => void // 'widget:status' event
    pushState: (s: WidgetNowPlaying | null) => void // fire-and-forget
    pushSpectrum: (bands: number[]) => void // exactly 32 ints 0..255
  }
  // Dev builds only: the handlers are not registered in the packaged app.
  debug: {
    harvestTokens: () => Promise<unknown>
    historyTop: () => Promise<{ ok: true; ids: string[] } | { ok: false; error: string }>
    browseViaPage: (browseId: string) => Promise<unknown>
    saveBrowse: (browseId: string) => Promise<{ ok: true; file: string } | { ok: false; error: string }>
  }
}

declare global {
  interface Window {
    api: EcodaApi
  }
}
