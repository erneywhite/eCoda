import { contextBridge, ipcRenderer } from 'electron'

const api = {
  resolveAudio: (input: string, opts?: { fresh?: boolean; skipOffline?: boolean }) =>
    ipcRenderer.invoke('audio:resolve', input, opts),
  prefetchAudio: (ids: string[]) => ipcRenderer.invoke('audio:prefetch', ids),
  auth: {
    browsers: () => ipcRenderer.invoke('auth:browsers'),
    status: () => ipcRenderer.invoke('auth:status'),
    connect: (browser: string) => ipcRenderer.invoke('auth:connect', browser),
    disconnect: () => ipcRenderer.invoke('auth:disconnect'),
    openYouTube: () => ipcRenderer.invoke('auth:open-youtube'),
    // macOS Full Disk Access flow: the startup reconnect found the
    // browser's data unreadable. Pull (status) + push (onNeedsAccess).
    needsAccessStatus: () => ipcRenderer.invoke('auth:needs-access-status'),
    onNeedsAccess: (cb: (browser: string) => void) => {
      const wrapped = (_e: unknown, browser: string): void => cb(browser)
      ipcRenderer.on('auth:needs-access', wrapped)
      return () => ipcRenderer.removeListener('auth:needs-access', wrapped)
    },
    openAccessSettings: () => ipcRenderer.invoke('auth:open-access-settings'),
    relaunch: () => ipcRenderer.invoke('app:relaunch'),
    // Fires after the main process refreshed cookies: on launch
    // ('startup') or after an auth error ('auth-error'), and when the
    // active YouTube account changed ('account'). The renderer should drop
    // any auth-bound caches and re-fetch what it needs.
    onRefreshed: (cb: (info: { reason: 'startup' | 'auth-error' | 'account' }) => void) => {
      const wrapped = (
        _e: unknown,
        info?: { reason: 'startup' | 'auth-error' | 'account' }
      ): void => cb(info ?? { reason: 'startup' })
      ipcRenderer.on('auth:refreshed', wrapped)
      return () => ipcRenderer.removeListener('auth:refreshed', wrapped)
    },
    // The session is gone: the browser is logged out, or the server keeps
    // rejecting fresh cookies. Sent once per transition.
    onExpired: (cb: (info: { reason: 'logged-out' | 'rejected' }) => void) => {
      const wrapped = (_e: unknown, info: { reason: 'logged-out' | 'rejected' }): void => cb(info)
      ipcRenderer.on('auth:expired', wrapped)
      return () => ipcRenderer.removeListener('auth:expired', wrapped)
    }
  },
  // YouTube account picker. State pushes come as 'account:state'.
  account: {
    getState: () => ipcRenderer.invoke('account:getState'),
    select: (channelId: string) => ipcRenderer.invoke('account:select', channelId),
    refresh: () => ipcRenderer.invoke('account:refresh'),
    onState: (cb: (s: unknown) => void) => {
      const wrapped = (_e: unknown, s: unknown): void => cb(s)
      ipcRenderer.on('account:state', wrapped)
      return () => ipcRenderer.removeListener('account:state', wrapped)
    }
  },
  // Browser profile picker. State pushes come as 'profile:state'.
  profile: {
    getState: () => ipcRenderer.invoke('profile:getState'),
    select: (id: string) => ipcRenderer.invoke('profile:select', id),
    refresh: () => ipcRenderer.invoke('profile:refresh'),
    onState: (cb: (s: unknown) => void) => {
      const wrapped = (_e: unknown, s: unknown): void => cb(s)
      ipcRenderer.on('profile:state', wrapped)
      return () => ipcRenderer.removeListener('profile:state', wrapped)
    }
  },
  metadata: {
    search: (query: string) => ipcRenderer.invoke('metadata:search', query),
    home: () => ipcRenderer.invoke('metadata:home'),
    playlist: (id: string) => ipcRenderer.invoke('metadata:playlist', id),
    libraryPlaylists: () => ipcRenderer.invoke('metadata:library-playlists'),
    like: (videoId: string, like: boolean) =>
      ipcRenderer.invoke('metadata:like', videoId, like),
    radio: (videoId: string) => ipcRenderer.invoke('metadata:radio', videoId),
    artist: (channelId: string) => ipcRenderer.invoke('metadata:artist', channelId)
  },
  // Add-to-playlist (right-click → "Add to playlist" modal). `addable`
  // lists editable target playlists; `recent` is the recently-used subset
  // surfaced at the top of the modal; `addTrack` performs the edit and
  // records recency. The playlist arg to addTrack carries a title/cover
  // snapshot so the backend can persist a "Recent" tile without re-fetching.
  playlist: {
    addable: () => ipcRenderer.invoke('playlist:addable'),
    recent: () => ipcRenderer.invoke('playlist:recent'),
    addTrack: (
      playlist: { id: string; title: string; thumbnail: string },
      videoId: string
    ) => ipcRenderer.invoke('playlist:addTrack', playlist, videoId),
    removeTrack: (playlistId: string, videoId: string, setVideoId: string) =>
      ipcRenderer.invoke('playlist:removeTrack', playlistId, videoId, setVideoId)
  },
  library: {
    prepare: () => ipcRenderer.invoke('library:prepare')
  },
  downloads: {
    status: (ids: string[]) => ipcRenderer.invoke('downloads:status', ids),
    list: () => ipcRenderer.invoke('downloads:list'),
    stats: () => ipcRenderer.invoke('downloads:stats'),
    track: (info: { videoId: string; title: string; artist: string; thumbnail: string }) =>
      ipcRenderer.invoke('downloads:track', info),
    playlist: (tracks: Array<{ videoId: string; title: string; artist: string; thumbnail: string }>) =>
      ipcRenderer.invoke('downloads:playlist', tracks),
    delete: (videoId: string) => ipcRenderer.invoke('downloads:delete', videoId),
    clearAll: () => ipcRenderer.invoke('downloads:clearAll'),
    verify: () => ipcRenderer.invoke('downloads:verify'),
    asPlaylist: () => ipcRenderer.invoke('downloads:asPlaylist'),
    cancel: (videoId: string) => ipcRenderer.invoke('downloads:cancel', videoId),
    cancelAll: () => ipcRenderer.invoke('downloads:cancelAll'),
    // The renderer subscribes once at mount; the unsubscribe function is
    // returned so $effect-style teardown can remove the listener cleanly.
    onProgress: (
      cb: (p: {
        done: number
        total: number
        videoId: string
        title: string
        errored: boolean
        errorReason?: string
      }) => void
    ) => {
      const wrapped = (_event: unknown, payload: unknown) =>
        cb(
          payload as {
            done: number
            total: number
            videoId: string
            title: string
            errored: boolean
            errorReason?: string
          }
        )
      ipcRenderer.on('downloads:progress', wrapped)
      return () => ipcRenderer.removeListener('downloads:progress', wrapped)
    },
    // Live per-track progress (0–100) emitted as yt-dlp prints each
    // percentage tick. UI uses it to render a filling ring on the
    // track's download chip.
    onTrackProgress: (cb: (p: { videoId: string; percent: number }) => void) => {
      const wrapped = (_event: unknown, payload: unknown) =>
        cb(payload as { videoId: string; percent: number })
      ipcRenderer.on('downloads:track-progress', wrapped)
      return () => ipcRenderer.removeListener('downloads:track-progress', wrapped)
    }
  },
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    openLocation: (which: 'userData' | 'offline' | 'log') => ipcRenderer.invoke('app:openLocation', which),
    copyText: (text: string) => ipcRenderer.invoke('app:copyText', text),
    naturalScroll: () => ipcRenderer.invoke('app:naturalScroll')
  },
  // Frameless-window controls. The native chrome is hidden in main,
  // so the renderer's custom titlebar buttons drive these.
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    // Push from main on maximize/unmaximize (including OS-driven
    // changes like Aero snap or double-click on the drag region) so
    // the maximize/restore button can swap its icon.
    onMaximizeChanged: (cb: (isMax: boolean) => void) => {
      const wrapped = (_e: unknown, isMax: unknown): void => cb(!!isMax)
      ipcRenderer.on('window:maximize-changed', wrapped)
      return () => ipcRenderer.removeListener('window:maximize-changed', wrapped)
    },
    // Mini-player mode — same window, resized + always-on-top + the
    // renderer swaps to the mini-shell layout (A compact / B square).
    enterMini: (layout: 'compact' | 'square') =>
      ipcRenderer.invoke('window:enterMini', layout),
    setMiniLayout: (layout: 'compact' | 'square') =>
      ipcRenderer.invoke('window:setMiniLayout', layout),
    exitMini: () => ipcRenderer.invoke('window:exitMini'),
    onMiniChanged: (
      cb: (state: { active: boolean; layout: 'compact' | 'square' }) => void
    ) => {
      const wrapped = (_e: unknown, payload: unknown): void =>
        cb(payload as { active: boolean; layout: 'compact' | 'square' })
      ipcRenderer.on('window:mini-changed', wrapped)
      return () => ipcRenderer.removeListener('window:mini-changed', wrapped)
    }
  },
  ytdlp: {
    info: () => ipcRenderer.invoke('ytdlp:info'),
    check: () => ipcRenderer.invoke('ytdlp:check')
  },
  // App updates. 'update:state' carries the full UpdateState on every
  // change; 'update:reveal' asks the UI to show the update in «О программе».
  updater: {
    getState: () => ipcRenderer.invoke('update:getState'),
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.invoke('update:install'),
    setAutoUpdate: (on: boolean) => ipcRenderer.invoke('update:setAutoUpdate', on),
    onState: (cb: (s: unknown) => void) => {
      const wrapped = (_e: unknown, payload: unknown): void => cb(payload)
      ipcRenderer.on('update:state', wrapped)
      return () => ipcRenderer.removeListener('update:state', wrapped)
    },
    onReveal: (cb: () => void) => {
      const wrapped = (): void => cb()
      ipcRenderer.on('update:reveal', wrapped)
      return () => ipcRenderer.removeListener('update:reveal', wrapped)
    }
  },
  settings: {
    getDefaultTab: () => ipcRenderer.invoke('settings:getDefaultTab'),
    setDefaultTab: (tab: 'home' | 'library' | 'downloaded') =>
      ipcRenderer.invoke('settings:setDefaultTab', tab),
    getAutoContinue: () => ipcRenderer.invoke('settings:getAutoContinue'),
    setAutoContinue: (on: boolean) => ipcRenderer.invoke('settings:setAutoContinue', on),
    getReportHistory: () => ipcRenderer.invoke('settings:getReportHistory'),
    setReportHistory: (on: boolean) => ipcRenderer.invoke('settings:setReportHistory', on),
    getPinned: () => ipcRenderer.invoke('settings:getPinned'),
    togglePin: (item: { id: string; title: string; thumbnail: string }) =>
      ipcRenderer.invoke('settings:togglePin', item),
    updatePinSnapshot: (item: { id: string; title: string; thumbnail: string }) =>
      ipcRenderer.invoke('settings:updatePinSnapshot', item),
    getLang: () => ipcRenderer.invoke('settings:getLang'),
    setLang: (lang: 'ru' | 'en') => ipcRenderer.invoke('settings:setLang', lang),
    getAudioQuality: () => ipcRenderer.invoke('settings:getAudioQuality'),
    setAudioQuality: (q: 'best' | 'medium' | 'low') =>
      ipcRenderer.invoke('settings:setAudioQuality', q),
    getShuffleMode: () => ipcRenderer.invoke('settings:getShuffleMode'),
    setShuffleMode: (on: boolean) => ipcRenderer.invoke('settings:setShuffleMode', on),
    getRepeatMode: () => ipcRenderer.invoke('settings:getRepeatMode'),
    setRepeatMode: (m: 'off' | 'one' | 'all') =>
      ipcRenderer.invoke('settings:setRepeatMode', m),
    getPlaylistOverride: (id: string) =>
      ipcRenderer.invoke('settings:getPlaylistOverride', id),
    setPlaylistOverride: (id: string, override: unknown) =>
      ipcRenderer.invoke('settings:setPlaylistOverride', id, override),
    getCloseAction: () => ipcRenderer.invoke('settings:getCloseAction'),
    setCloseAction: (action: 'tray' | 'quit') =>
      ipcRenderer.invoke('settings:setCloseAction', action),
    getMediaKeyMode: () => ipcRenderer.invoke('settings:getMediaKeyMode'),
    setMediaKeyMode: (mode: 'system' | 'global') =>
      ipcRenderer.invoke('settings:setMediaKeyMode', mode),
    getMediaKeyStatus: () => ipcRenderer.invoke('settings:getMediaKeyStatus'),
    getAudioOutputDevice: () => ipcRenderer.invoke('settings:getAudioOutputDevice'),
    setAudioOutputDevice: (dev: { id: string; label: string } | null) =>
      ipcRenderer.invoke('settings:setAudioOutputDevice', dev),
    getCrossfadeDuration: () => ipcRenderer.invoke('settings:getCrossfadeDuration'),
    setCrossfadeDuration: (seconds: number) =>
      ipcRenderer.invoke('settings:setCrossfadeDuration', seconds),
    getVolume: () => ipcRenderer.invoke('settings:getVolume'),
    setVolume: (value: number) => ipcRenderer.invoke('settings:setVolume', value),
    getEqualizer: () => ipcRenderer.invoke('settings:getEqualizer'),
    setEqualizer: (state: { enabled: boolean; preset: string; gains: number[] }) =>
      ipcRenderer.invoke('settings:setEqualizer', state)
  },
  // Tray menu commands flow from main → renderer. The renderer
  // subscribes once at mount and dispatches the command string ('play-
  // pause' / 'next' / 'prev') to the appropriate playback handler.
  tray: {
    onCommand: (cb: (cmd: 'play-pause' | 'next' | 'prev') => void) => {
      const wrapped = (_e: unknown, cmd: unknown): void =>
        cb(cmd as 'play-pause' | 'next' | 'prev')
      ipcRenderer.on('tray:command', wrapped)
      return () => ipcRenderer.removeListener('tray:command', wrapped)
    }
  },
  // Last-playing track + queue + position. Resume-on-launch is wired
  // around these three IPCs.
  session: {
    get: () => ipcRenderer.invoke('session:get'),
    set: (s: unknown) => ipcRenderer.invoke('session:set', s),
    setPosition: (trackId: string, time: number) =>
      ipcRenderer.invoke('session:setPosition', trackId, time),
    clear: () => ipcRenderer.invoke('session:clear')
  },
  // YouTube Music history: a counted play, and a flush of the plays that
  // waited for the network.
  history: {
    report: (videoId: string, playId: string) => ipcRenderer.invoke('history:report', videoId, playId),
    flush: () => ipcRenderer.invoke('history:flush')
  },
  // OBS widget: settings, server status ('widget:status' pushes) and the
  // fire-and-forget now-playing / spectrum feed.
  widget: {
    getSettings: () => ipcRenderer.invoke('widget:getSettings'),
    setSettings: (patch: unknown) => ipcRenderer.invoke('widget:setSettings', patch),
    getStatus: () => ipcRenderer.invoke('widget:getStatus'),
    retry: () => ipcRenderer.invoke('widget:retry'),
    getPresets: () => ipcRenderer.invoke('widget:getPresets'),
    savePreset: (name: string, id?: string) => ipcRenderer.invoke('widget:savePreset', name, id),
    applyPreset: (id: string) => ipcRenderer.invoke('widget:applyPreset', id),
    renamePreset: (id: string, name: string) => ipcRenderer.invoke('widget:renamePreset', id, name),
    deletePreset: (id: string) => ipcRenderer.invoke('widget:deletePreset', id),
    onStatus: (cb: (s: unknown) => void) => {
      const wrapped = (_e: unknown, s: unknown): void => cb(s)
      ipcRenderer.on('widget:status', wrapped)
      return () => ipcRenderer.removeListener('widget:status', wrapped)
    },
    pushState: (s: unknown) => ipcRenderer.send('widget:state', s),
    pushSpectrum: (bands: number[]) => ipcRenderer.send('widget:spectrum', bands)
  },
  // Handlers exist only in dev builds (main registers debug:* when
  // !app.isPackaged); in the packaged app these calls reject.
  debug: {
    harvestTokens: () => ipcRenderer.invoke('debug:harvest-tokens'),
    historyTop: () => ipcRenderer.invoke('debug:historyTop'),
    browseViaPage: (browseId: string) => ipcRenderer.invoke('debug:browse-via-page', browseId),
    saveBrowse: (browseId: string) => ipcRenderer.invoke('debug:save-browse', browseId)
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore — fallback path when context isolation is disabled
  window.api = api
}
