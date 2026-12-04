// Reports counted plays to YouTube Music history, the way ytmusicapi's
// add_history_item does it: POST /player for the track through the proxy
// page (innertubeFetch), take playbackTracking.videostatsPlaybackUrl, and
// send that playback ping from the same page (sendPlaybackPing), so the
// page's cookies and the selected account are used.
//
// The renderer decides when a play counts (lib/play-count.ts) and calls
// history:report. Plays that could not be sent (offline, timeout, a session
// being refreshed) wait in <userData>/history-queue.json and are flushed on
// `online`, after the startup reconnect and every 10 minutes. Queued plays
// go to the account active at flush time: after an account switch they
// land in the new account's history. YouTube takes no play time either, so
// a flushed play shows up in the history at flush time.
//
// Full URLs are never logged: they carry session identifiers.

import { app } from 'electron'
import { join } from 'node:path'
import { readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { getBrowser, getReportHistory } from './auth'
import { CodedError, codeFromUnknown } from './errors'
import { innertubeFetch, sendPlaybackPing } from './token-harvest'
import { isVideoId } from './validate'
import {
  enqueuePlay,
  failureAction,
  makeCpn,
  parseQueue,
  pruneQueue,
  readPlayerTracking,
  type QueuedPlay
} from './history-logic'

const FLUSH_INTERVAL_MS = 10 * 60 * 1000
// Pause between queued plays during a flush, so a long offline stretch
// doesn't fire a burst of requests.
const FLUSH_GAP_MS = 400

let queue: QueuedPlay[] | null = null
let writeChain: Promise<void> = Promise.resolve()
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
  // Another caller may have loaded it while this one was reading.
  if (!queue) queue = pruneQueue(loaded, Date.now())
  return queue
}

// Atomic (temp file, then rename) and serialized, like writeConfig.
function saveQueue(entries: QueuedPlay[]): Promise<void> {
  queue = entries
  const target = queuePath()
  const tmp = `${target}.tmp`
  const data = JSON.stringify(entries)
  const run = writeChain.then(async () => {
    if (entries.length === 0) {
      await unlink(target).catch(() => undefined)
      return
    }
    await writeFile(tmp, data, 'utf8')
    await rename(tmp, target)
  })
  writeChain = run.catch((err) => console.warn('[history] queue write failed:', codeFromUnknown(err)))
  return writeChain
}

// Reporting needs the setting on and a connected browser.
async function reportingAllowed(): Promise<boolean> {
  if (!(await getReportHistory())) return false
  return (await getBrowser()) !== null
}

async function sendPlay(videoId: string): Promise<'music' | 'original'> {
  // requireAuth: a logged-out page would send an anonymous ping that lands
  // in no history; as an auth error it refreshes the session and stays
  // queued instead.
  const player = await innertubeFetch('/player', { videoId }, { requireAuth: true })
  const tracking = readPlayerTracking(player)
  if (tracking.kind === 'unavailable') throw new CodedError('unavailable', `player status ${tracking.status}`)
  if (tracking.kind === 'missing') {
    // LOGIN_REQUIRED without a tracking URL is a session problem; anything
    // else is a response we can't use.
    const code = tracking.status === 'LOGIN_REQUIRED' ? 'auth' : 'unknown'
    throw new CodedError(code, `no playback tracking (status ${tracking.status || 'none'})`)
  }
  return sendPlaybackPing(tracking.baseUrl, makeCpn())
}

async function addToQueue(videoId: string, at: number, gen: number): Promise<void> {
  const current = await loadQueue()
  if (gen !== queueGen || !(await getReportHistory())) return
  await saveQueue(enqueuePlay(current, videoId, at))
}

// One counted play from the renderer.
export async function reportPlay(raw: unknown): Promise<void> {
  if (!isVideoId(raw)) throw new CodedError('invalid', 'history: invalid video id')
  const videoId = raw
  if (!(await reportingAllowed())) return
  const at = Date.now()
  const gen = queueGen
  try {
    const via = await sendPlay(videoId)
    console.log(`[history] reported ${videoId}${via === 'original' ? ' (tracking host)' : ''}`)
    // Back online: whatever waited goes out too.
    if ((await loadQueue()).length > 0) void flushHistoryQueue('after-report')
  } catch (err) {
    const code = codeFromUnknown(err)
    if (failureAction(code) === 'keep') {
      console.warn(`[history] ${videoId} not reported (${code}), queued`)
      await addToQueue(videoId, at, gen)
    } else {
      console.warn(`[history] ${videoId} not reported (${code}), dropped`)
    }
  }
}

// Sends queued plays, oldest first. Stops at the first retryable failure
// (most likely still offline); the rest waits for the next flush.
export function flushHistoryQueue(reason: string): Promise<void> {
  if (flushing) return flushing
  const run = doFlush(reason).finally(() => {
    if (flushing === run) flushing = null
  })
  flushing = run
  return run
}

async function doFlush(reason: string): Promise<void> {
  const gen = queueGen
  const initial = await loadQueue()
  const pruned = pruneQueue(initial, Date.now())
  if (pruned.length !== initial.length) await saveQueue(pruned)
  if (pruned.length === 0) return
  if (!(await reportingAllowed())) return
  console.log(`[history] flushing ${pruned.length} queued (${reason})`)
  let sent = 0
  for (const entry of pruned) {
    if (gen !== queueGen || !(await reportingAllowed())) return
    let remove = true
    try {
      await sendPlay(entry.videoId)
      sent++
    } catch (err) {
      const code = codeFromUnknown(err)
      if (failureAction(code) === 'keep') {
        console.warn(`[history] flush stopped (${code}), ${sent} sent`)
        remove = false
      } else {
        console.warn(`[history] queued ${entry.videoId} dropped (${code})`)
      }
    }
    if (gen !== queueGen) return
    if (!remove) return
    // Entries added during the flush stay; only this one leaves.
    const current = await loadQueue()
    await saveQueue(current.filter((e) => e !== entry))
    await new Promise((r) => setTimeout(r, FLUSH_GAP_MS))
  }
  if (sent > 0) console.log(`[history] flush done, ${sent} sent`)
}

// Setting turned off or the account disconnected: nothing waits any more.
export async function clearHistoryQueue(): Promise<void> {
  queueGen++
  await loadQueue()
  await saveQueue([])
}

let timer: ReturnType<typeof setInterval> | null = null

// Periodic flush for long tray sessions; the startup and `online` flushes
// are triggered by index.ts and the renderer.
export function startHistoryScheduler(): void {
  if (timer) return
  timer = setInterval(() => {
    void flushHistoryQueue('timer')
  }, FLUSH_INTERVAL_MS)
}
