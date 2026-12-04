// Tests for the Node side of the yt-dlp daemon (src/main/ytdlp-daemon.ts):
// backoff, broken state, timeouts and the pool, against a fake daemon
// (scripts/fixtures/fake-ytdlp-daemon.mjs) run by this same Node binary.
// Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-ytdlp-daemon-node.mjs
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DaemonExtractError,
  DaemonTransportError,
  YtdlpDaemon,
  YtdlpDaemonPool,
  restartDelayMs
} from '../src/main/ytdlp-daemon.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixture = join(here, 'fixtures', 'fake-ytdlp-daemon.mjs')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// The daemon logs every exit and restart; keep the test output readable.
const realWarn = console.warn
const realLog = console.log
console.warn = () => {}
console.log = () => {}

function make(mode, opts = {}) {
  const counter = { calls: 0 }
  const d = new YtdlpDaemon(
    process.execPath,
    fixture,
    () => {
      counter.calls++
      return mode
    },
    process.env,
    opts
  )
  return { d, counter }
}

try {
  // Backoff schedule.
  assert.equal(restartDelayMs(1), 500)
  assert.equal(restartDelayMs(2), 1000)
  assert.equal(restartDelayMs(3), 2000)
  assert.equal(restartDelayMs(6), 16000)
  assert.equal(restartDelayMs(7), 30000)
  assert.equal(restartDelayMs(20), 30000)

  // ok: a normal reply; the zipapp getter is read once per spawn.
  {
    const { d, counter } = make('ok')
    const r = await d.resolve('abc', 'firefox', 'deno')
    assert.deepEqual(r, { title: 't-abc', ext: 'webm', url: 'u-abc' })
    const r2 = await d.resolve('def', 'firefox', 'deno')
    assert.equal(r2.url, 'u-def')
    assert.equal(counter.calls, 1)
    assert.equal(d.available(), true)
    d.stop()
  }

  // noisy: the worker's stderr goes to the log through logFilter (the app
  // passes the home-directory scrub there), one whole line at a time even
  // when the pipe splits a path across two chunks.
  {
    const logged = []
    console.warn = (...a) => logged.push(a.join(' '))
    try {
      const { d } = make('noisy', { logFilter: (t) => t.replace('/synthetic-home/someone', '~') })
      await d.resolve('abc', 'firefox', 'deno')
      await new Promise((r) => setTimeout(r, 150))
      d.stop()
    } finally {
      console.warn = () => {}
    }
    const line = logged.find((l) => l.includes('patch not applied'))
    assert.ok(line, logged.join('\n'))
    assert.ok(line.includes('~/yt_dlp/_base.py') && !line.includes('someone'), line)
    assert.ok(!logged.some((l) => l.includes('/synthetic-home/some')), logged.join('\n'))
  }

  // account: the startup banner reports the patch state; the account index
  // travels with each request (default 0).
  {
    const hellos = []
    const d = new YtdlpDaemon(process.execPath, fixture, () => 'account', process.env, {
      onHello: (ok) => hellos.push(ok)
    })
    const r0 = await d.resolve('abc', 'firefox', 'deno')
    assert.equal(r0.title, 't-abc-a0')
    const r2 = await d.resolve('abc', 'firefox', 'deno', 2)
    assert.equal(r2.title, 't-abc-a2')
    assert.deepEqual(hellos, [true])
    d.stop()

    const pool = new YtdlpDaemonPool(1, () => new YtdlpDaemon(process.execPath, fixture, () => 'account', process.env))
    const p3 = await pool.resolve('xyz', 'firefox', 'deno', 3)
    assert.equal(p3.title, 't-xyz-a3')
    pool.stop()
  }

  // fail: ok:false is an extraction error, not a transport one.
  {
    const { d } = make('fail')
    const err = await d.resolve('abc', 'firefox', 'deno').then(
      () => null,
      (e) => e
    )
    assert.ok(err instanceof DaemonExtractError)
    assert.equal(err.transport, false)
    assert.match(err.message, /Video unavailable/)
    assert.equal(d.available(), true)
    d.stop()
  }

  // crash: restarts with backoff, then goes broken.
  {
    const { d, counter } = make('crash', { backoff: () => 20, maxFailures: 3 })
    const err = await d.resolve('abc', 'firefox', 'deno').then(
      () => null,
      (e) => e
    )
    assert.ok(err, 'first resolve rejects')
    assert.equal(err.transport, true)
    // While in backoff, a resolve rejects at once instead of spawning early.
    if (!d.available()) {
      const e2 = await d.resolve('x', 'f', 'd').then(
        () => null,
        (e) => e
      )
      assert.equal(e2?.transport, true)
    }
    await sleep(400)
    assert.equal(d.available(), false, 'broken after maxFailures')
    const t0 = Date.now()
    const e3 = await d.resolve('abc', 'firefox', 'deno').then(
      () => null,
      (e) => e
    )
    assert.ok(Date.now() - t0 < 50, 'rejects immediately')
    assert.ok(e3 instanceof DaemonTransportError)
    assert.equal(e3.message, 'daemon unavailable')
    assert.equal(counter.calls, 3)
    d.stop()
  }

  // A broken daemon gets one more try after 10 minutes.
  {
    let now = 1_000_000
    const { d, counter } = make('crash', { backoff: () => 10, maxFailures: 2, now: () => now })
    await d.resolve('a', 'f', 'd').catch(() => {})
    await sleep(300)
    assert.equal(d.available(), false)
    assert.equal(counter.calls, 2)
    now += 10 * 60_000 + 1
    assert.equal(d.available(), true)
    await d.resolve('a', 'f', 'd').catch(() => {})
    assert.equal(counter.calls, 3, 'retried after the broken window')
    d.stop()
  }

  // hang: a timeout is a transport error.
  {
    const { d } = make('hang', { timeoutMs: 200, backoff: () => 5000 })
    const err = await d.resolve('abc', 'firefox', 'deno').then(
      () => null,
      (e) => e
    )
    assert.ok(err instanceof DaemonTransportError)
    assert.match(err.message, /timed out/)
    assert.equal(err.timedOut, true, 'a timeout is marked, so no slow spawn fallback')
    // Retired at once: no routing to the killed worker before its 'exit'.
    assert.equal(d.available(), false)
    d.stop()
  }

  // A worker that prints its banner on every start but hangs on every
  // request still goes broken after maxFailures timeouts: the banner does
  // not end the failure streak.
  {
    const { d, counter } = make('hang', { timeoutMs: 100, backoff: () => 20, maxFailures: 3 })
    for (let i = 0; i < 3; i++) {
      // Wait out the backoff restart, then send a request that times out.
      for (let k = 0; k < 50 && !d.available(); k++) await sleep(20)
      if (!d.available()) break
      const err = await d.resolve('abc', 'f', 'd').then(
        () => null,
        (e) => e
      )
      assert.equal(err?.timedOut, true)
    }
    await sleep(300)
    assert.equal(d.available(), false, 'broken after maxFailures timeouts')
    const e = await d.resolve('abc', 'f', 'd').then(
      () => null,
      (e) => e
    )
    assert.equal(e?.message, 'daemon unavailable')
    assert.equal(counter.calls, 3)
    d.stop()
  }

  // Other transport errors are not marked as timeouts.
  {
    const { d } = make('crash', { backoff: () => 5000 })
    const err = await d.resolve('abc', 'f', 'd').then(
      () => null,
      (e) => e
    )
    assert.equal(err?.transport, true)
    assert.equal(err?.timedOut, false)
    d.stop()
  }

  // Queue time does not count: three 150 ms requests in a row all finish
  // under a 400 ms timeout, although the last one waits ~450 ms in total
  // (plus the fixture's start-up). The first request's timer also covers
  // spawning the fixture, ~110 ms for Node on the Mac, so 250 ms was too tight.
  {
    const { d } = make('slow', { timeoutMs: 400, backoff: () => 5000 })
    const res = await Promise.all([
      d.resolve('aaa', 'f', 'd'),
      d.resolve('bbb', 'f', 'd'),
      d.resolve('ccc', 'f', 'd')
    ])
    assert.deepEqual(
      res.map((r) => r.url),
      ['u-aaa', 'u-bbb', 'u-ccc']
    )
    assert.equal(d.available(), true)
    d.stop()
  }

  // Pool: right after a timeout the next request goes to the healthy daemon.
  {
    const modes = ['hang', 'ok']
    const pool = new YtdlpDaemonPool(2, () =>
      make(modes.shift(), { timeoutMs: 200, backoff: () => 5000 }).d
    )
    pool.start()
    const err = await pool.resolve('aaa', 'f', 'd').then(
      () => null,
      (e) => e
    )
    assert.equal(err?.timedOut, true)
    const r = await pool.resolve('bbb', 'f', 'd')
    assert.equal(r.url, 'u-bbb')
    pool.stop()
  }

  // Pool: works with healthy daemons, rejects when all are broken.
  {
    const pool = new YtdlpDaemonPool(2, () => make('ok').d)
    const [a, b] = await Promise.all([
      pool.resolve('aaa', 'f', 'd'),
      pool.resolve('bbb', 'f', 'd')
    ])
    assert.equal(a.url, 'u-aaa')
    assert.equal(b.url, 'u-bbb')
    pool.stop()
  }
  {
    const pool = new YtdlpDaemonPool(2, () => make('crash', { backoff: () => 10, maxFailures: 2 }).d)
    pool.start()
    await sleep(400)
    const err = await pool.resolve('abc', 'f', 'd').then(
      () => null,
      (e) => e
    )
    assert.ok(err instanceof DaemonTransportError)
    assert.equal(err.message, 'no daemon available')
    pool.stop()
  }

  // Pool: killNow() after stop() still kills a daemon busy with a resolve
  // (it reads the graceful 'exit' only after its queue drains).
  {
    const pool = new YtdlpDaemonPool(1, () => make('slow', { backoff: () => 5000 }).d)
    pool.start()
    const pending = ['aaa', 'bbb', 'ccc', 'ddd'].map((id) => pool.resolve(id, 'f', 'd'))
    await sleep(100)
    pool.stop()
    const t0 = Date.now()
    pool.killNow()
    const res = await Promise.allSettled(pending)
    assert.ok(Date.now() - t0 < 150, 'killed right away, not after the queue')
    assert.ok(res.every((r) => r.status === 'rejected'))
  }

  // A missing interpreter is handled as an exit, not an uncaught error.
  {
    const d = new YtdlpDaemon(join(here, 'no-such-python.exe'), fixture, () => 'ok', process.env, {
      backoff: () => 5000
    })
    const err = await d.resolve('abc', 'f', 'd').then(
      () => null,
      (e) => e
    )
    assert.equal(err?.transport, true)
    d.stop()
  }
} finally {
  console.warn = realWarn
  console.log = realLog
}

console.log('test-ytdlp-daemon-node: all passed')
