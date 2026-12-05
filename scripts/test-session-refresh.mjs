// Tests for src/main/session-refresh.ts. Node 23.6+ loads the .ts file directly.
// Run: node scripts/test-session-refresh.mjs
import assert from 'node:assert/strict'
import {
  FAILURE_COOLDOWN_MS,
  REFRESH_MIN_INTERVAL_MS,
  configureSessionRefresh,
  expiredReason,
  isSessionRefreshed,
  authCallStarted,
  markSessionHealthy,
  noteAuthSuccess,
  refreshSession,
  withAuthRetry
} from '../src/main/session-refresh.ts'

const SEC = 1000
const MIN = 60 * SEC
assert.equal(REFRESH_MIN_INTERVAL_MS, 60 * SEC)
assert.equal(FAILURE_COOLDOWN_MS, 10 * MIN)

function setup(outcomes) {
  const state = { now: 1_000_000, refreshes: 0, expired: [], recovered: 0, outcomes: [...outcomes] }
  configureSessionRefresh({
    onRecovered: () => state.recovered++,
    refresher: async () => {
      state.refreshes++
      await new Promise((r) => setTimeout(r, 5))
      return state.outcomes.length > 1 ? state.outcomes.shift() : state.outcomes[0]
    },
    onExpired: (r) => state.expired.push(r),
    now: () => state.now
  })
  return state
}

const authErr = () => Object.assign(new Error('ECODA_ERR:auth: x'), { code: 'auth' })

// Single flight: three parallel calls, one refresher call.
{
  const s = setup(['ok'])
  const res = await Promise.all([refreshSession('a'), refreshSession('b'), refreshSession('c')])
  assert.deepEqual(res, ['ok', 'ok', 'ok'])
  assert.equal(s.refreshes, 1)

  // 30 s after ok: no call. 61 s after: calls again.
  s.now += 30 * SEC
  assert.equal(await refreshSession('d'), 'ok')
  assert.equal(s.refreshes, 1)
  s.now += 31 * SEC
  assert.equal(await refreshSession('e'), 'ok')
  assert.equal(s.refreshes, 2)
}

// Failure cooldown: logged-out, 5 min later no call, 11 min later calls.
{
  const s = setup(['logged-out'])
  assert.equal(await refreshSession('a'), 'logged-out')
  assert.equal(s.refreshes, 1)
  s.now += 5 * MIN
  assert.equal(await refreshSession('b'), 'logged-out')
  assert.equal(s.refreshes, 1)
  s.now += 6 * MIN
  assert.equal(await refreshSession('c'), 'logged-out')
  assert.equal(s.refreshes, 2)
}

// A throwing refresher counts as 'error'.
{
  configureSessionRefresh({
    refresher: async () => {
      throw new Error('boom')
    },
    onExpired: () => {}
  })
  assert.equal(await refreshSession('x'), 'error')
}

// withAuthRetry: auth once, then a value.
{
  const s = setup(['ok'])
  let calls = 0
  const v = await withAuthRetry(async () => {
    calls++
    if (calls === 1) throw authErr()
    return 42
  })
  assert.equal(v, 42)
  assert.equal(s.refreshes, 1)
  assert.equal(calls, 2)
  assert.equal(s.expired.length, 0)
  assert.equal(expiredReason(), null)
}

// Always auth: one 'rejected' event, repeated failures stay at one until healthy.
{
  const s = setup(['ok'])
  let calls = 0
  const always = async () => {
    calls++
    throw authErr()
  }
  await assert.rejects(withAuthRetry(always), /ECODA_ERR:auth/)
  assert.equal(calls, 2)
  assert.deepEqual(s.expired, ['rejected'])
  assert.equal(expiredReason(), 'rejected')
  await assert.rejects(withAuthRetry(always))
  await assert.rejects(withAuthRetry(always))
  assert.deepEqual(s.expired, ['rejected'])
  assert.equal(s.refreshes, 1, 'ok cooldown: no second refresh inside 60 s')
  markSessionHealthy()
  assert.equal(expiredReason(), null)
  await assert.rejects(withAuthRetry(always))
  assert.deepEqual(s.expired, ['rejected', 'rejected'])
  assert.equal(s.refreshes, 2, 'markSessionHealthy clears the cooldown')
}

// Rejected after an ok refresh: failure cooldown, no refresh every 61 s.
{
  const s = setup(['ok'])
  const always = async () => {
    throw authErr()
  }
  await assert.rejects(withAuthRetry(always))
  assert.equal(s.refreshes, 1)
  s.now += 61 * SEC
  await assert.rejects(withAuthRetry(always))
  assert.equal(s.refreshes, 1, 'rejected: no refresh after 61 s')
  assert.deepEqual(s.expired, ['rejected'])
  s.now += 10 * MIN
  await assert.rejects(withAuthRetry(always))
  assert.equal(s.refreshes, 2, 'refreshes again after the failure cooldown')
}

// Refresher says error (cookie DB locked etc.): quiet, no expired event.
{
  const s = setup(['error'])
  let calls = 0
  await assert.rejects(
    withAuthRetry(async () => {
      calls++
      throw authErr()
    })
  )
  assert.equal(calls, 1)
  assert.deepEqual(s.expired, [])
}

// Refresher says logged-out: 'logged-out' event, fn not retried.
{
  const s = setup(['logged-out'])
  let calls = 0
  await assert.rejects(
    withAuthRetry(async () => {
      calls++
      throw authErr()
    })
  )
  assert.equal(calls, 1)
  assert.deepEqual(s.expired, ['logged-out'])
}

// needs-access / error: quiet, no retry.
{
  const s = setup(['needs-access'])
  let calls = 0
  await assert.rejects(
    withAuthRetry(async () => {
      calls++
      throw authErr()
    })
  )
  assert.equal(calls, 1)
  assert.deepEqual(s.expired, [])
}

// Non-auth errors never refresh.
{
  const s = setup(['ok'])
  await assert.rejects(
    withAuthRetry(async () => {
      throw Object.assign(new Error('ECODA_ERR:http: 403'), { code: 'http' })
    }),
    /http/
  )
  assert.equal(s.refreshes, 0)
  assert.deepEqual(s.expired, [])
}

// retryInPlace: false (a pinned page): after an ok refresh the call is not
// run again; it fails with a session-refreshed error and nothing is
// reported as expired.
{
  const s = setup(['ok'])
  let calls = 0
  const fn = async () => {
    calls++
    throw authErr()
  }
  const err = await withAuthRetry(fn, { retryInPlace: false }).catch((e) => e)
  assert.equal(isSessionRefreshed(err), true)
  assert.notEqual(err.code, 'auth')
  assert.equal(calls, 1)
  assert.equal(s.refreshes, 1)
  assert.deepEqual(s.expired, [])
  assert.equal(expiredReason(), null)
  // A plain auth error is not a refresh signal.
  assert.equal(isSessionRefreshed(authErr()), false)
  assert.equal(isSessionRefreshed(null), false)
  // A success needs no retry.
  assert.equal(await withAuthRetry(async () => 7, { retryInPlace: false }), 7)
}
// retryInPlace: false with a failed refresh: the original auth error, as before.
{
  const s = setup(['error'])
  const err = await withAuthRetry(async () => {
    throw authErr()
  }, { retryInPlace: false }).catch((e) => e)
  assert.equal(err.code, 'auth')
  assert.equal(isSessionRefreshed(err), false)
  assert.deepEqual(s.expired, [])
  // Logged out: expired as usual.
  const t = setup(['logged-out'])
  const err2 = await withAuthRetry(async () => {
    throw authErr()
  }, { retryInPlace: false }).catch((e) => e)
  assert.equal(err2.code, 'auth')
  assert.deepEqual(t.expired, ['logged-out'])
}

// 'busy' (a Connect / profile switch in flight) is never cached: the next
// auth error refreshes right away instead of waiting out the cooldown.
{
  const s = setup(['busy', 'ok'])
  assert.equal(await refreshSession('a'), 'busy')
  assert.equal(s.refreshes, 1)
  s.now += 5 * SEC
  assert.equal(await refreshSession('b'), 'ok')
  assert.equal(s.refreshes, 2)
  // withAuthRetry passes a busy refresh through as the original error, no
  // expiry.
  const t = setup(['busy'])
  const err = await withAuthRetry(async () => {
    throw authErr()
  }).catch((e) => e)
  assert.equal(err.code, 'auth')
  assert.deepEqual(t.expired, [])
  // An 'error' outcome still is cached.
  const u = setup(['error', 'ok'])
  assert.equal(await refreshSession('a'), 'error')
  u.now += 5 * SEC
  assert.equal(await refreshSession('b'), 'error')
  assert.equal(u.refreshes, 1)
}

// A success after an expiry clears it and reports the recovery once.
{
  const s = setup(['ok'])
  let n = 0
  // Fresh cookies, still rejected: expired 'rejected'.
  await withAuthRetry(async () => {
    n++
    throw authErr()
  }).catch(() => undefined)
  assert.equal(n, 2)
  assert.equal(expiredReason(), 'rejected')
  assert.deepEqual(s.expired, ['rejected'])
  // Nothing to clear while healthy... and now an authenticated call works.
  noteAuthSuccess()
  assert.equal(expiredReason(), null)
  assert.equal(s.recovered, 1)
  noteAuthSuccess()
  assert.equal(s.recovered, 1)
  // The cooldown left by the rejection is kept: a flapping session must not
  // rerun the whole refresh on every flip. A later auth error inside it
  // stays quiet (cached 'error'), and is reported again once it is over.
  s.now += 2 * MIN
  await withAuthRetry(async () => {
    throw authErr()
  }).catch(() => undefined)
  assert.equal(s.refreshes, 1)
  assert.deepEqual(s.expired, ['rejected'])
  s.now += 9 * MIN
  await withAuthRetry(async () => {
    throw authErr()
  }).catch(() => undefined)
  assert.equal(s.refreshes, 2)
  assert.deepEqual(s.expired, ['rejected', 'rejected'])
}

// A success of a call that started before the expiry does not clear it.
{
  const s = setup(['logged-out'])
  const before = authCallStarted()
  s.now += 5 * SEC
  await withAuthRetry(async () => {
    throw authErr()
  }).catch(() => undefined)
  assert.equal(expiredReason(), 'logged-out')
  noteAuthSuccess(before)
  assert.equal(expiredReason(), 'logged-out')
  assert.equal(s.recovered, 0)
  // A call sent after the expiry does.
  s.now += 1 * SEC
  const after = authCallStarted()
  noteAuthSuccess(after)
  assert.equal(expiredReason(), null)
  assert.equal(s.recovered, 1)
  // Only one recovery per transition.
  noteAuthSuccess(after)
  assert.equal(s.recovered, 1)
  // The logged-out cooldown survived the recovery: no refresh for 10 min.
  s.now += 1 * MIN
  assert.equal(await refreshSession('x'), 'logged-out')
  assert.equal(s.refreshes, 1)
}

// A success while healthy changes nothing (no recovery, refresh window kept).
{
  const s = setup(['ok'])
  assert.equal(await refreshSession('a'), 'ok')
  noteAuthSuccess(authCallStarted())
  assert.equal(s.recovered, 0)
  s.now += 30 * SEC
  assert.equal(await refreshSession('b'), 'ok')
  assert.equal(s.refreshes, 1)
}

console.log('test-session-refresh: all passed')
