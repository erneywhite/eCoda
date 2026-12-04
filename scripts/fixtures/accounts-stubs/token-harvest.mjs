// Stub of src/main/token-harvest.ts for scripts/test-accounts-flow.mjs:
// innertubeFetch answers from globalThis.__acct.fetch(endpoint, authUser,
// activeIndex). The active index is taken when the call starts, like the
// real proxy page, which is loaded for the index active at that moment.
import { getActiveAuthUser, storeActiveAuthUser } from '../../../src/main/auth-user.ts'

export function setActiveAuthUser(n) {
  return storeActiveAuthUser(n)
}

export async function innertubeFetch(endpoint, _body, opts = {}) {
  const active = getActiveAuthUser()
  await new Promise((r) => setTimeout(r, globalThis.__acct.fetchDelay))
  return globalThis.__acct.fetch(endpoint, opts.authUser, active)
}
