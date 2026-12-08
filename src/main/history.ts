// Reports counted plays to YouTube Music history, the way ytmusicapi's
// add_history_item does it: POST /player for the track through the proxy
// page (innertubeFetch), take playbackTracking.videostatsPlaybackUrl, and
// send that playback ping from the same page (sendPlaybackPing), so the
// page's cookies and the selected account are used. Both calls run on one
// pinned page; if the account index changes in between, the attempt is
// dropped and the play retried later as a whole.
//
// The renderer decides when a play counts (lib/play-count.ts) and calls
// history:report with the play's id. Plays that could not be sent
// (offline, timeout, a session being refreshed) wait in
// <userData>/history-queue.json and are flushed on `online`, after the
// startup reconnect, after a successful session refresh and every 10
// minutes. While the session is known expired (auth:expired), nothing is
// sent: plays go straight to the queue and flushes wait for the refresh.
//
// Plays belong to the person who listened: Disconnect, a browser profile
// switch and an account switch clear the queue, and every queued play
// carries the key of the account it was counted under, so a flush never
// sends it to anyone else (another person signed in at the same index
// after a restart). YouTube takes no play time either, so a flushed play
// shows up in the history at flush time.
//
// Full URLs are never logged: they carry session identifiers.

import { app } from 'electron'
import { join } from 'node:path'
import { readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { getBrowser, getReportHistory } from './auth'
import { getActiveIdentity, sameIdentity } from './auth-user'
import { CodedError, codeFromUnknown } from './errors'
import { expiredReason, isSessionRefreshed } from './session-refresh'
import { innertubeFetch, isPinnedBroken, pinProxyWindow, sendPlaybackPing, type ProxyPin } from './token-harvest'
import { isVideoId } from './validate'
import {
  accountRecheckDue,
  accountVerdict,
  enqueuePlay,
  failureAction,
  flushFailure,
  isPlayId,
  makeCpn,
  parseQueue,
  pruneQueue,
  readPlayerTracking,
  removeQueued,
  runOnFreshPin,
  setAttempts,
  type ActiveAccount,
  type QueuedPlay
} from './history-logic'

const FLUSH_INTERVAL_MS = 10 * 60 * 1000
// Pause between queued plays during a flush, so a long offline stretch
// doesn't fire a burst of requests.
const FLUSH_GAP_MS = 400
// While the session is marked expired, the timer flush tries the oldest
// queued play at most this often: if it goes out, the session works again
// (noteAuthSuccess clears the flag) and the rest follows.
const EXPIRED_PROBE_INTERVAL_MS = 30 * 60 * 1000
let lastExpiredProbe = 0

// Who reports go to (see accountVerdict). Wired by index.ts to the account
// discovery, so this module does not import accounts.ts. `selected`: the
// saved choice, used to tag a play queued while discovery is still running.
// `needsDiscovery`: see accountRecheckDue.
export interface HistoryAccounts extends ActiveAccount {
  selected: string | null
  needsDiscovery?: boolean
}
let accountsNow: () => HistoryAccounts = () => ({ active: null, known: 0, selected: null })
export function setHistoryAccountProvider(fn: () => HistoryAccounts): void {
  accountsNow = fn
}

// Runs a bounded account discovery (index.ts; skips itself while a Connect
// or profile switch rewrites the session). Resolves true when discovery
// actually ran, false when it was skipped. Throttled and single-flight here.
let accountRecheck: (() => Promise<boolean>) | null = null
export function setHistoryAccountRecheck(fn: () => Promise<boolean>): void {
  accountRecheck = fn
}
let lastAccountRecheck: number | null = null
let accountRecheckInflight: Promise<void> | null = null

// The accounts as the flush should judge them: when the active account is
// unknown because discovery failed (or never ran), one discovery first.
async function accountsForFlush(): Promise<HistoryAccounts> {
  if (accountRecheckInflight) {
    await accountRecheckInflight
    return accountsNow()
  }
  const a = accountsNow()
  const now = Date.now()
  if (!accountRecheck || !accountRecheckDue(a, now, lastAccountRecheck)) return a
  const prevRecheck = lastAccountRecheck
  lastAccountRecheck = now
  console.log('[history] active account unknown after a failed discovery: discovering again')
  const run = accountRecheck()
    .then((ran) => {
      // Skipped (a Connect or the startup reconnect owns discovery): the
      // throttle is not used up, so the next flush may try again.
      if (!ran && lastAccountRecheck === now) lastAccountRecheck = prevRecheck
    })
    .catch((err) => console.warn('[history] account discovery failed:', codeFromUnknown(err)))
    .finally(() => {
      accountRecheckInflight = null
    })
  accountRecheckInflight = run
  await run
  return accountsNow()
}

// The account a play counted now belongs to.
function playAccount(): string | null {
  const a = accountsNow()
  return a.active ?? a.selected
}

// The account index changed between /player and the ping: the tracking URL
// belongs to another account than the page that would send it.
class AccountChangedError extends Error {}

let queue: QueuedPlay[] | null = null
// Every read-modify-write of the queue runs on this chain, one at a time,
// so no two mutations work from the same snapshot.
let queueChain: Promise<unknown> = Promise.resolve()
// Bumped by clearHistoryQueue: a flush or a failed report that started
// before the clear must not write entries back.
let queueGen = 0
let flushing: Promise<void> | null = null

function queuePath(): string {
  return join(app.getPath('userData'), 'history-queue.json')
}

async function loadQueue(): Promise<QueuedPlay[]> {
  if (queue) return queue
  let loaded: QueuedPlay[] = []
  try {
    loaded = parseQueue(JSON.parse(await readFile(queuePath(), 'utf8')))
  } catch {
    // Missing or unreadable file: start empty.
  }
  // A mutation on the chain may have loaded and written the queue while
  // this read was in flight: its result wins over the older file contents.
  if (!queue) queue = pruneQueue(loaded, Date.now())
  return queue
}

// Atomic: temp file, then rename. Only called from inside updateQueue.
async function writeQueue(entries: QueuedPlay[]): Promise<void> {
  queue = entries
  const target = queuePath()
  try {
    if (entries.length === 0) {
      await unlink(target).catch(() => undefined)
      return
    }
    const tmp = `${target}.tmp`
    await writeFile(tmp, JSON.stringify(entries), 'utf8')
    await rename(tmp, target)
  } catch (err) {
    console.warn('[history] queue write failed:', codeFromUnknown(err))
  }
}

// Runs one mutation on the queue chain. `fn` gets the current queue and
// returns the new one, or null to leave it as is. Resolves with the queue
// after the step.
function updateQueue(fn: (q: QueuedPlay[]) => QueuedPlay[] | null): Promise<QueuedPlay[]> {
  const run = queueChain.then(async () => {
    const current = await loadQueue()
    const next = fn(current)
    if (next === null) return current
    await writeQueue(next)
    return next
  })
  queueChain = run.catch(() => undefined)
  return run
}

// Reporting needs the setting on and a connected browser.
async function reportingAllowed(): Promise<boolean> {
  if (!(await getReportHistory())) return false
  return (await getBrowser()) !== null
}

function failureCode(err: unknown): string {
  if (err instanceof AccountChangedError) return 'account-changed'
  if (isSessionRefreshed(err)) return 'session-refreshed'
  return codeFromUnknown(err)
}

// One report: /player and the ping on one pinned page. The pair is started
// over on a fresh pin (each at most once) when the pinned page turns out
// broken (retired by then; a second broken page is an auth error, which
// refreshes the session) or when a session refresh retired it mid-call.
function sendPlay(videoId: string): Promise<'music' | 'original'> {
  return runOnFreshPin(
    pinProxyWindow,
    (pin, brokenRetried) => sendPair(videoId, pin, brokenRetried),
    (err) => (isPinnedBroken(err) ? 'broken' : isSessionRefreshed(err) ? 'refreshed' : 'other')
  )
}

async function sendPair(videoId: string, pin: ProxyPin, brokenPinIsAuth: boolean): Promise<'music' | 'original'> {
  // requireAuth: a logged-out page would send an anonymous ping that
  // lands in no history; as an auth error it refreshes the session and
  // stays queued instead.
  const player = await innertubeFetch('/player', { videoId }, { requireAuth: true, pin, brokenPinIsAuth })
  const tracking = readPlayerTracking(player)
  if (tracking.kind === 'unavailable') throw new CodedError('unavailable', `player status ${tracking.status}`)
  if (tracking.kind === 'missing') {
    // LOGIN_REQUIRED without a tracking URL is a session problem; anything
    // else is a response we can't use.
    const code = tracking.status === 'LOGIN_REQUIRED' ? 'auth' : 'unknown'
    throw new CodedError(code, `no playback tracking (status ${tracking.status || 'none'})`)
  }
  // A session refresh during /player may have moved requests to another
  // account or brand channel; the pinned page still belongs to the old one.
  if (!sameIdentity(getActiveIdentity(), pin)) throw new AccountChangedError('account changed during the report')
  return await sendPlaybackPing(tracking.baseUrl, makeCpn(), pin)
}

function addToQueue(
  videoId: string,
  at: number,
  playId: string,
  gen: number,
  account: string | null
): Promise<QueuedPlay[]> {
  return updateQueue((q) => (gen === queueGen ? enqueuePlay(q, videoId, at, playId, account) : null))
}

function fallbackPlayId(videoId: string, at: number): string {
  return `${videoId}-${at}`
}

// One counted play from the renderer. `rawPlayId` identifies the play, so
// the same play reported twice is queued once.
export async function reportPlay(raw: unknown, rawPlayId?: unknown): Promise<void> {
  if (!isVideoId(raw)) throw new CodedError('invalid', 'history: invalid video id')
  const videoId = raw
  if (!(await reportingAllowed())) return
  const at = Date.now()
  const playId = isPlayId(rawPlayId) ? rawPlayId : fallbackPlayId(videoId, at)
  const gen = queueGen
  // Taken when the play is counted: by the time a queued play is flushed,
  // the browser may be signed in to someone else.
  const account = playAccount()
  if (expiredReason() !== null) {
    // No auth traffic while the session is known expired: the play waits
    // for the refresh (onSessionRestored).
    console.warn(`[history] ${videoId} queued (session expired)`)
    await addToQueue(videoId, at, playId, gen, account)
    return
  }
  try {
    const via = await sendPlay(videoId)
    console.log(`[history] reported ${videoId}${via === 'original' ? ' (tracking host)' : ''}`)
    // Back online: whatever waited goes out too. The length is read on
    // the queue chain, never around it.
    // This report just proved the session works (see flushFailure).
    if ((await updateQueue(() => null)).length > 0) void flushHistoryQueue('after-report', true)
  } catch (err) {
    const code = failureCode(err)
    if (failureAction(code) === 'keep') {
      console.warn(`[history] ${videoId} not reported (${code}), queued`)
      await addToQueue(videoId, at, playId, gen, account)
    } else {
      console.warn(`[history] ${videoId} not reported (${code}), dropped`)
    }
  }
}

// Sends queued plays, oldest first. A network-wide failure (offline,
// timeout, throttling) ends the flush; a failure that may be tied to one
// entry costs that entry an attempt and the flush goes on (see
// flushFailure in history-logic.ts).
// `sessionProven`: a report has just gone out, so an auth / http failure
// of the first entry is charged to that entry (see flushFailure).
export function flushHistoryQueue(reason: string, sessionProven = false): Promise<void> {
  if (flushing) return flushing
  const run = doFlush(reason, sessionProven).finally(() => {
    if (flushing === run) flushing = null
  })
  flushing = run
  return run
}

// `probe`: this send is the one allowed while the session is marked
// expired (see EXPIRED_PROBE_INTERVAL_MS).
function canSend(gen: number, probe = false): Promise<boolean> | boolean {
  if (gen !== queueGen || (!probe && expiredReason() !== null)) return false
  return reportingAllowed()
}

async function doFlush(reason: string, sessionProven: boolean): Promise<void> {
  const gen = queueGen
  const now = Date.now()
  const pending = await updateQueue((q) => {
    const pruned = pruneQueue(q, now)
    return pruned.length !== q.length ? pruned : null
  })
  if (pending.length === 0) return
  let probe = false
  if (expiredReason() !== null) {
    if (reason !== 'timer' || now - lastExpiredProbe < EXPIRED_PROBE_INTERVAL_MS) {
      console.log(`[history] ${pending.length} queued, session expired: flush (${reason}) waits for a refresh`)
      return
    }
    // A tray session can run for days with nothing else touching the
    // session: try one play to see whether it works again.
    lastExpiredProbe = now
    probe = true
  }
  if (!(await canSend(gen, probe))) return
  console.log(`[history] flushing ${pending.length} queued (${reason}${probe ? ', probing the session' : ''})`)
  // A snapshot: entries added during the flush wait for the next one.
  const entries = [...pending]
  let sent = 0
  let consecutive = 0
  let probed = false
  for (const entry of entries) {
    if (!(await canSend(gen, probe && !probed))) return
    let verdict = accountVerdict(entry.account, accountsNow())
    // The startup flush follows the startup discovery: running it again at
    // once would only repeat that failure.
    if (verdict === 'hold' && reason !== 'startup') {
      verdict = accountVerdict(entry.account, await accountsForFlush())
      // The discovery may have switched the account (which clears the queue).
      if (!(await canSend(gen, probe && !probed))) return
    }
    if (verdict === 'hold') {
      console.log(`[history] flush (${reason}) waits: active account not known yet`)
      return
    }
    if (verdict === 'drop') {
      console.warn(`[history] queued ${entry.videoId} dropped (counted under another account)`)
      await updateQueue((q) => (gen === queueGen ? removeQueued(q, entry.playId) : null))
      continue
    }
    probed = true
    try {
      await sendPlay(entry.videoId)
      sent++
      consecutive = 0
      await updateQueue((q) => (gen === queueGen ? removeQueued(q, entry.playId) : null))
    } catch (err) {
      const code = failureCode(err)
      // The session counts as working once an entry went out in this flush
      // (or a live report just did, for the after-report flush).
      const f = flushFailure(code, entry.attempts, consecutive, sessionProven || sent > 0)
      if (f.entry === 'drop') {
        const why = f.charged ? `${code}, ${f.attempts} attempts` : code
        console.warn(`[history] queued ${entry.videoId} dropped (${why})`)
        await updateQueue((q) => (gen === queueGen ? removeQueued(q, entry.playId) : null))
      } else if (f.attempts !== entry.attempts) {
        console.warn(`[history] queued ${entry.videoId} failed (${code}), attempt ${f.attempts}`)
        await updateQueue((q) => (gen === queueGen ? setAttempts(q, entry.playId, f.attempts) : null))
      }
      consecutive = f.charged ? consecutive + 1 : 0
      if (f.stop) {
        console.warn(`[history] flush stopped (${code}), ${sent} sent`)
        return
      }
      // A failed probe says the session is still not usable: stop there.
      if (probe && expiredReason() !== null) return
    }
    await new Promise((r) => setTimeout(r, FLUSH_GAP_MS))
  }
  if (sent > 0) console.log(`[history] flush done, ${sent} sent`)
}

// Setting turned off, the account disconnected or switched, or another
// browser profile: nothing that waits belongs to the session any more.
export function clearHistoryQueue(reason: string): Promise<void> {
  queueGen++
  return updateQueue((q) => {
    if (q.length > 0) console.log(`[history] ${q.length} queued dropped (${reason})`)
    return []
  }).then(() => undefined)
}

// A session refresh succeeded: plays held while it was expired go out.
export function onSessionRestored(): void {
  void flushHistoryQueue('session-refresh').catch((err) =>
    console.warn('[history] flush after refresh failed:', codeFromUnknown(err))
  )
}

let timer: ReturnType<typeof setInterval> | null = null

// Periodic flush for long tray sessions; the startup and `online` flushes
// are triggered by index.ts and the renderer. Skipped while the session is
// expired (doFlush checks).
export function startHistoryScheduler(): void {
  if (timer) return
  timer = setInterval(() => {
    void flushHistoryQueue('timer')
  }, FLUSH_INTERVAL_MS)
}
