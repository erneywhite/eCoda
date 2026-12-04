// View model for the app update block in Settings → About and the update dot.
// Pure: no imports. UpdateState is a structural copy of the preload type, so
// scripts/test-settings-ui.mjs can load this file in Node.

type UpdatePhase =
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
  currentVersion: string
  phase: UpdatePhase
  disabledReason: 'dev' | 'unsupported' | null
  version: string | null
  hasUpdate: boolean
  percent: number | null
  transferred: number | null
  total: number | null
  recommended: boolean
  recommendedReason: string | null
  failed: boolean
  autoUpdate: boolean
  installOnQuit: boolean
  installAfterDownload: boolean
  checkedAt: number | null
  error: string | null
  errorStage: 'check' | 'download' | 'install' | null
  justInstalled?: string | null
}

export type UpdateAction = 'check' | 'install' | null

export interface UpdateText {
  key: string
  vars?: Record<string, string | number>
}

export interface UpdateButton {
  action: UpdateAction
  labelKey: string
}

export interface UpdateViewModel {
  // null on error (the markup shows the humanized error) and in states that only have a hint.
  line: UpdateText | null
  // For 'settings.update.checkedAt' vars.at carries the raw ms; the markup formats it as {when}.
  hint: UpdateText | null
  tone: 'muted' | 'accent' | 'error'
  showRecommended: boolean
  recommendedReason: string | null
  progress: number | null
  primary: UpdateButton | null
  secondary: UpdateButton | null
  busy: boolean
}

const K = 'settings.update.'

const CHECK: UpdateButton = { action: 'check', labelKey: K + 'check' }

export function clampPercent(p: number | null): number {
  if (p === null || !Number.isFinite(p)) return 0
  return Math.max(0, Math.min(100, Math.round(p)))
}

function base(): UpdateViewModel {
  return {
    line: null,
    hint: null,
    tone: 'muted',
    showRecommended: false,
    recommendedReason: null,
    progress: null,
    primary: null,
    secondary: null,
    busy: false
  }
}

export function updateView(s: UpdateState | null): UpdateViewModel {
  const vm = base()
  if (!s) {
    vm.line = { key: K + 'current' }
    vm.busy = true
    return vm
  }
  const version = s.version ?? ''
  switch (s.phase) {
    case 'disabled':
      vm.hint = { key: K + (s.disabledReason === 'unsupported' ? 'unsupported' : 'dev') }
      break
    case 'idle':
      vm.hint = { key: K + 'idle' }
      vm.secondary = CHECK
      break
    case 'checking':
      vm.line = { key: K + 'checking' }
      vm.secondary = CHECK
      vm.busy = true
      break
    case 'up-to-date':
      vm.line = { key: K + 'upToDate' }
      if (s.checkedAt !== null) vm.hint = { key: K + 'checkedAt', vars: { at: s.checkedAt } }
      vm.secondary = CHECK
      break
    case 'available':
      vm.tone = 'accent'
      vm.line = { key: K + 'available', vars: { version } }
      if (s.autoUpdate && !s.failed) {
        vm.hint = { key: K + 'autoWillDownload' }
      } else {
        vm.hint = { key: K + (s.failed ? 'failedHint' : 'manualHint') }
        vm.primary = { action: 'install', labelKey: K + 'updateTo' }
      }
      vm.secondary = CHECK
      break
    case 'downloading': {
      const percent = clampPercent(s.percent)
      vm.tone = 'accent'
      vm.line = { key: K + 'downloading', vars: { version, percent } }
      vm.hint = {
        key:
          K +
          (s.installAfterDownload ? 'restartAfter' : s.autoUpdate ? 'downloadingAuto' : 'restartAfter')
      }
      vm.progress = percent
      vm.busy = true
      break
    }
    case 'downloaded':
      vm.tone = 'accent'
      vm.line = { key: K + 'available', vars: { version } }
      vm.hint = {
        key: K + (s.failed ? 'failedHint' : s.installOnQuit ? 'downloadedAuto' : 'downloadedManual')
      }
      vm.primary = { action: 'install', labelKey: K + 'installNow' }
      break
    case 'installing':
      vm.line = { key: K + 'installing' }
      vm.busy = true
      break
    case 'error':
      vm.tone = 'error'
      if (s.version !== null) vm.primary = { action: 'install', labelKey: K + 'updateTo' }
      vm.secondary = { action: 'check', labelKey: K + 'retry' }
      break
  }
  const recPhase = s.phase === 'available' || s.phase === 'downloading' || s.phase === 'downloaded'
  vm.showRecommended = s.recommended && recPhase
  vm.recommendedReason = vm.showRecommended ? s.recommendedReason : null
  return vm
}

export function updateDot(s: UpdateState | null): boolean {
  return s?.hasUpdate === true
}
