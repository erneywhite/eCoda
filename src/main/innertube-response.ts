// Classifies a raw InnerTube response (HTTP status + body text) from the
// page proxy. Distinguishes a dead session (refresh cookies and retry) from
// an ordinary HTTP failure (report it, don't touch the session).
//
// 403 / PERMISSION_DENIED is `http`, never auth: edit_playlist on a playlist
// saved from another account is rejected that way, and treating it as auth
// would trigger a pointless refresh and a false "session gone".
//
// Pure module: no imports, so Node can load it directly in tests
// (scripts/test-innertube-response.mjs).

export type Classified =
  | { kind: 'ok'; json: unknown }
  | { kind: 'auth'; reason: 'http-401' | 'unauthenticated' | 'logged-out-response' | 'no-sapisid' }
  | { kind: 'http'; status: number; message: string }
  | { kind: 'bad-json'; status: number }

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

// responseContext.serviceTrackingParams[service=GFEEDBACK].params[key=logged_in].value
export function loggedInFlag(json: unknown): '0' | '1' | undefined {
  const ctx = asRecord(asRecord(json)?.responseContext)
  const groups = ctx?.serviceTrackingParams
  if (!Array.isArray(groups)) return undefined
  for (const g of groups) {
    const grp = asRecord(g)
    if (!grp || grp.service !== 'GFEEDBACK' || !Array.isArray(grp.params)) continue
    for (const p of grp.params) {
      const param = asRecord(p)
      if (param?.key !== 'logged_in') continue
      if (param.value === '0' || param.value === '1') return param.value
    }
  }
  return undefined
}

export function classifyInnertubeResponse(
  status: number,
  text: string,
  requireAuth: boolean
): Classified {
  if (status === 401) return { kind: 'auth', reason: 'http-401' }
  const ok2xx = status >= 200 && status < 300
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    if (ok2xx) return { kind: 'bad-json', status }
    return { kind: 'http', status, message: `HTTP ${status}` }
  }
  const err = asRecord(asRecord(json)?.error)
  if (err && (err.code === 401 || err.status === 'UNAUTHENTICATED')) {
    return { kind: 'auth', reason: 'unauthenticated' }
  }
  if (!ok2xx || err) {
    const code = typeof err?.code === 'number' ? err.code : status
    const message =
      typeof err?.message === 'string'
        ? err.message
        : typeof err?.status === 'string'
          ? err.status
          : `HTTP ${status}`
    return { kind: 'http', status: code, message }
  }
  if (requireAuth && loggedInFlag(json) === '0') {
    return { kind: 'auth', reason: 'logged-out-response' }
  }
  return { kind: 'ok', json }
}
