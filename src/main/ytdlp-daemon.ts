import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface, type Interface as ReadlineInterface } from 'node:readline'

// Persistent yt-dlp worker. One Python process is spawned at startup
// and reused for every resolve call. See resources/yt-dlp-daemon.py
// for the wire protocol.
//
// Why this exists: each new `python3 yt-dlp` spawn pays ~1.5-2s of
// Python interpreter + yt-dlp extractor (1864 of them) import overhead
// before any network call. Keeping a single worker alive amortises that
// cost over the lifetime of the app, dropping per-click resolve from
// ~7s to ~5s, and from ~5s to ~3s on second-and-later calls (the first
// resolve through a given (browser, deno) combo still pays a one-time
// YoutubeDL-instance build cost ~2s; subsequent resolves through the
// same combo are pure network).
//
// Resilience: a daemon that keeps dying is restarted with exponential
// backoff and, after maxFailures quick deaths in a row, marked broken for
// BROKEN_RETRY_MS. While it is restarting or broken, resolve() rejects
// immediately with a DaemonTransportError so the caller can fall back to a
// per-call spawn instead of waiting on a dead worker.
//
// This file imports only node:* modules and uses explicit class fields (no
// parameter properties), so scripts/test-ytdlp-daemon-node.mjs can load it
// directly with Node's type stripping.

export interface DaemonResolveResult {
  title: string
  ext: string
  url: string
}

// The daemon itself failed (exit before reply, spawn error, write failure,
// timeout, backoff, broken). Says nothing about the track: retrying through
// another path is meaningful, except after a timeout (`timedOut`), which
// usually means a stalled network that a fresh spawn would wait on again.
export class DaemonTransportError extends Error {
  transport: boolean
  timedOut: boolean
  constructor(message: string, opts: { timedOut?: boolean } = {}) {
    super(message)
    this.name = 'DaemonTransportError'
    this.transport = true
    this.timedOut = !!opts.timedOut
  }
}

// yt-dlp answered ok:false. The daemon already retried on fresh cookies, so
// the error is about the track or the session, not the worker.
export class DaemonExtractError extends Error {
  transport: boolean
  constructor(message: string) {
    super(message)
    this.name = 'DaemonExtractError'
    this.transport = false
  }
}

// Delay before the n-th consecutive restart (n >= 1): 0.5 s, 1 s, 2 s, ...
// capped at 30 s.
export function restartDelayMs(consecutiveFailures: number): number {
  const n = Math.max(1, Math.floor(consecutiveFailures))
  return Math.min(500 * 2 ** (n - 1), 30_000)
}

export interface YtdlpDaemonOptions {
  backoff?: (consecutiveFailures: number) => number
  now?: () => number
  timeoutMs?: number
  maxFailures?: number
  // Called with the worker's startup banner: whether the account patch
  // (resources/yt-dlp-patch.py) could be installed.
  onHello?: (patchOk: boolean) => void
  // Applied to the worker's stderr before it goes to the log (ytdlp.ts
  // passes the home-directory scrub: Python errors name file paths).
  logFilter?: (text: string) => string
}

interface PendingRequest {
  resolve: (value: DaemonResolveResult) => void
  reject: (err: Error) => void
  // Arms the timeout. Called when the request reaches the head of the queue:
  // the worker answers in order, so time spent behind another request is
  // not counted against this one.
  startTimer: () => void
}

interface DaemonResponse {
  id: number
  ok: boolean
  hello?: boolean
  patch_ok?: boolean
  title?: string
  ext?: string
  url?: string
  error?: string
}

// A process that lived longer than this before dying counts as healthy:
// the failure streak starts over.
const HEALTHY_UPTIME_MS = 60_000
// How long a broken daemon stays out of rotation before one more try.
const BROKEN_RETRY_MS = 10 * 60_000

export class YtdlpDaemon {
  private readonly pythonPath: string
  private readonly daemonScriptPath: string
  private readonly zipappPath: () => string
  private readonly env: NodeJS.ProcessEnv
  private readonly backoff: (consecutiveFailures: number) => number
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly maxFailures: number
  private readonly onHello: ((patchOk: boolean) => void) | null

  private proc: ChildProcess | null = null
  private stdoutReader: ReadlineInterface | null = null
  private nextId = 1
  private pending = new Map<number, PendingRequest>()
  private stopped = false
  private consecutiveFailures = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private startedAt = 0
  private broken = false
  private brokenAt = 0
  private readonly logFilter: (text: string) => string

  constructor(
    pythonPath: string,
    daemonScriptPath: string,
    zipappPath: () => string,
    env: NodeJS.ProcessEnv,
    opts: YtdlpDaemonOptions = {}
  ) {
    this.pythonPath = pythonPath
    this.daemonScriptPath = daemonScriptPath
    // A getter, read on every spawn: after a yt-dlp update the restarted
    // worker picks up the new zipapp instead of a path captured at creation.
    this.zipappPath = zipappPath
    this.env = env
    this.backoff = opts.backoff ?? restartDelayMs
    this.now = opts.now ?? Date.now
    this.timeoutMs = opts.timeoutMs ?? 45_000
    this.maxFailures = opts.maxFailures ?? 6
    this.onHello = opts.onHello ?? null
    this.logFilter = opts.logFilter ?? ((t) => t)
  }

  start(): void {
    if (this.proc) return
    this.stopped = false
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    this.startedAt = this.now()
    let proc: ChildProcess
    try {
      proc = spawn(this.pythonPath, [this.daemonScriptPath, this.zipappPath()], {
        env: this.env,
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (err) {
      console.warn('[yt-dlp-daemon] spawn failed:', err)
      this.onProcessGone(null, `spawn failed: ${(err as Error)?.message ?? err}`)
      return
    }
    this.proc = proc

    this.stdoutReader = createInterface({ input: proc.stdout! })
    this.stdoutReader.on('line', (line) => this.onLine(line))

    // A write into a dying process surfaces as an async EPIPE on stdin;
    // without a listener it would be an uncaught exception in main.
    proc.stdin?.on('error', (err) => {
      console.warn('[yt-dlp-daemon] stdin error:', err.message)
    })

    // Daemon writes diagnostic info to stderr. Forward to the main log so
    // it ends up in <userData>/main.log via logger.ts. Whole lines only: the
    // filter (home-directory scrub) must see a path in one piece, and a pipe
    // chunk can end in the middle of one. readline emits a trailing partial
    // line when the stream ends.
    if (proc.stderr) {
      const stderrReader = createInterface({ input: proc.stderr, crlfDelay: Infinity })
      stderrReader.on('line', (line) => {
        const text = this.logFilter(line.trimEnd())
        if (text) console.warn(`[yt-dlp-daemon] ${text}`)
      })
    }

    // Spawn failures (ENOENT, EACCES) emit 'error', sometimes without a
    // following 'exit'. Both paths go through onProcessGone, which handles
    // each process once.
    proc.on('error', (err) => {
      console.warn('[yt-dlp-daemon] process error:', err.message)
      this.onProcessGone(proc, `process error: ${err.message}`)
    })
    proc.on('exit', (code, signal) => {
      console.warn(`[yt-dlp-daemon] exited code=${code} signal=${signal}`)
      this.onProcessGone(proc, `exited code=${code} signal=${signal}`)
    })
  }

  private onProcessGone(proc: ChildProcess | null, why: string, timedOut = false): void {
    // Each process is handled once ('error' and 'exit' can both fire), and a
    // stale event from an old process must not touch a newer one.
    if (proc !== null && this.proc !== proc) return
    this.proc = null
    this.stdoutReader?.close()
    this.stdoutReader = null
    // Reject all pending requests so callers don't hang.
    for (const [id, req] of this.pending) {
      // After a timeout the network is likely stalled: a per-call spawn for
      // the queued requests would only wait again, so they count as timeouts.
      req.reject(new DaemonTransportError(`yt-dlp daemon exited before responding (id=${id}, ${why})`, { timedOut }))
    }
    this.pending.clear()
    if (this.stopped) return

    const t = this.now()
    if (this.startedAt && t - this.startedAt > HEALTHY_UPTIME_MS) this.consecutiveFailures = 0
    this.consecutiveFailures++
    if (this.consecutiveFailures >= this.maxFailures) {
      if (!this.broken) {
        console.warn(
          `[yt-dlp-daemon] broken after ${this.consecutiveFailures} failures in a row; out of rotation for ${BROKEN_RETRY_MS / 60_000} min`
        )
      }
      this.broken = true
      this.brokenAt = t
      return
    }
    const delay = this.backoff(this.consecutiveFailures)
    console.warn(`[yt-dlp-daemon] restarting in ${delay}ms (failure ${this.consecutiveFailures})`)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (!this.stopped) this.start()
    }, delay)
  }

  stop(): void {
    this.stopped = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const proc = this.proc
    if (!proc) return
    try {
      proc.stdin?.write(JSON.stringify({ id: this.nextId++, cmd: 'exit' }) + '\n')
      proc.stdin?.end()
    } catch {
      // Worker may already be dead — fall through to kill.
    }
    setTimeout(() => {
      try {
        proc.kill()
      } catch {
        // already gone
      }
    }, 200)
  }

  // Immediate kill, no graceful exit. Used right before the app installer
  // runs: python.exe must not hold files in the install folder.
  killNow(): void {
    this.stopped = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const proc = this.proc
    if (!proc) return
    try {
      proc.kill()
    } catch {
      // already gone
    }
  }

  pendingCount(): number {
    return this.pending.size
  }

  private brokenNow(): boolean {
    return this.broken && this.now() - this.brokenAt < BROKEN_RETRY_MS
  }

  // Whether a resolve sent here right now has a chance: not restarting and
  // not (recently) broken. A broken daemon becomes available again after
  // BROKEN_RETRY_MS so the pool gives it one more try.
  available(): boolean {
    return !this.brokenNow() && !this.restartTimer
  }

  // Issues a resolve request. Returns title/ext/url for the bestaudio
  // format. Rejects with DaemonExtractError on an ok:false reply, and with
  // DaemonTransportError if the daemon is unavailable, exits before
  // answering, or doesn't respond within timeoutMs (covers a hang on a
  // stuck network call and a reply line our parser never matched).
  //
  // `authUser` is the Google account index (X-Goog-AuthUser) for this one
  // request; 0 = the browser's default account.
  resolve(
    videoId: string,
    browser: string,
    denoPath: string,
    authUser = 0
  ): Promise<DaemonResolveResult> {
    if (this.broken) {
      if (this.brokenNow()) {
        return Promise.reject(new DaemonTransportError('daemon unavailable'))
      }
      console.log('[yt-dlp-daemon] retrying a broken daemon')
      this.broken = false
      this.consecutiveFailures = 0
    }
    if (!this.proc) {
      // In backoff: don't jump the queue with an early start.
      if (this.restartTimer) return Promise.reject(new DaemonTransportError('daemon restarting'))
      this.start()
    }
    const proc = this.proc as ChildProcess | null
    if (!proc || !proc.stdin || proc.stdin.destroyed) {
      return Promise.reject(new DaemonTransportError('daemon not running'))
    }
    const id = this.nextId++
    return new Promise<DaemonResolveResult>((resolve, reject) => {
      // A typical resolve is 3-7 s. Past timeoutMs of its own processing the
      // daemon is treated as hung: it is killed and retired at once (counts
      // as a failure, restarts with backoff), so the pool stops routing to it
      // before the 'exit' event arrives.
      let timer: ReturnType<typeof setTimeout> | null = null
      const onTimeout = (): void => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        console.warn(
          `[yt-dlp-daemon] resolve id=${id} timed out after ${this.timeoutMs}ms — restarting`
        )
        try {
          proc.kill()
        } catch {
          /* already dead */
        }
        reject(new DaemonTransportError('yt-dlp daemon resolve timed out', { timedOut: true }))
        // The later 'exit' of this proc is ignored by the stale-proc guard.
        this.onProcessGone(proc, 'resolve timed out', true)
      }
      this.pending.set(id, {
        resolve: (v) => {
          if (timer) clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          if (timer) clearTimeout(timer)
          reject(e)
        },
        startTimer: () => {
          if (!timer) timer = setTimeout(onTimeout, this.timeoutMs)
        }
      })
      if (this.pending.size === 1) this.pending.get(id)!.startTimer()
      const payload = { id, cmd: 'resolve', videoId, browser, denoPath, authuser: authUser }
      const fail = (err: unknown): void => {
        const req = this.pending.get(id)
        if (!req) return
        this.pending.delete(id)
        req.reject(
          new DaemonTransportError(`yt-dlp daemon write failed: ${(err as Error)?.message ?? err}`)
        )
        this.startHeadTimer()
      }
      try {
        proc.stdin!.write(JSON.stringify(payload) + '\n', (err) => {
          if (err) fail(err)
        })
      } catch (err) {
        fail(err)
      }
    })
  }

  // The worker processes requests in order: the oldest pending one is the
  // one it is working on now.
  private startHeadTimer(): void {
    const head = this.pending.values().next()
    if (!head.done) head.value.startTimer()
  }

  private onLine(line: string): void {
    if (!line) return
    let resp: DaemonResponse
    try {
      resp = JSON.parse(line) as DaemonResponse
    } catch {
      console.warn('[yt-dlp-daemon] unparseable stdout line:', line.slice(0, 200))
      return
    }
    // The startup banner proves only that Python started: a worker that
    // hangs or dies on every request prints it on each restart too, so it
    // must not end the failure streak.
    if (resp.hello === true) {
      try {
        this.onHello?.(resp.patch_ok === true)
      } catch {
        // A listener failure must not break the reader.
      }
      return
    }
    const req = this.pending.get(resp.id)
    if (!req) {
      console.warn(`[yt-dlp-daemon] response for unknown id=${resp.id}`)
      return
    }
    this.pending.delete(resp.id)
    this.startHeadTimer()
    // Any answer to a request (ok or a yt-dlp error) proves the worker
    // processes requests: the hang/crash streak is over.
    this.consecutiveFailures = 0
    if (resp.ok) {
      req.resolve({
        title: resp.title ?? '',
        ext: resp.ext ?? '',
        url: resp.url ?? ''
      })
    } else {
      req.reject(new DaemonExtractError(resp.error ?? 'yt-dlp daemon returned ok=false'))
    }
  }
}

// Pool of yt-dlp daemons so a foreground user click doesn't queue behind
// background prefetches. With pool size = 1 we observed 10s clicks when
// a prefetch was already running — the daemon processes requests
// sequentially. With size = 2, a user click can land on the idle
// daemon while a prefetch occupies the other.
//
// Trade-off: each daemon holds a separate yt-dlp YoutubeDL instance
// (~70 MB of resident Python + extractor state). Two daemons is enough
// for the music-app traffic pattern (one foreground stream + one
// prefetch lane); growing beyond that mostly burns memory.
export class YtdlpDaemonPool {
  private readonly size: number
  private readonly factory: () => YtdlpDaemon
  private daemons: YtdlpDaemon[] = []
  // Daemons asked to exit by stop(). A busy one reads 'exit' only after its
  // current resolve, so killNow() must still be able to reach it.
  private retired: YtdlpDaemon[] = []

  constructor(size: number, factory: () => YtdlpDaemon) {
    this.size = size
    this.factory = factory
  }

  start(): void {
    if (this.daemons.length > 0) return
    for (let i = 0; i < this.size; i++) {
      const d = this.factory()
      d.start()
      this.daemons.push(d)
    }
  }

  stop(): void {
    for (const d of this.daemons) d.stop()
    this.retired.push(...this.daemons)
    this.daemons = []
  }

  killNow(): void {
    for (const d of [...this.daemons, ...this.retired]) d.killNow()
    this.daemons = []
    this.retired = []
  }

  pendingCount(): number {
    return this.daemons.reduce((n, d) => n + d.pendingCount(), 0)
  }

  resolve(
    videoId: string,
    browser: string,
    denoPath: string,
    authUser = 0
  ): Promise<DaemonResolveResult> {
    if (this.daemons.length === 0) this.start()
    const d = this.pickFreest()
    if (!d) return Promise.reject(new DaemonTransportError('no daemon available'))
    return d.resolve(videoId, browser, denoPath, authUser)
  }

  // Least-loaded daemon among those that can take a request now.
  private pickFreest(): YtdlpDaemon | null {
    let best: YtdlpDaemon | null = null
    for (const d of this.daemons) {
      if (!d.available()) continue
      if (!best || d.pendingCount() < best.pendingCount()) best = d
    }
    return best
  }
}
