// Stub of src/main/auth.ts for scripts/test-accounts-flow.mjs. Config writes
// go through a serialized chain like the real writeConfig, with a delay the
// test controls (globalThis.__acct.writeDelay).
const h = globalThis.__acct
let chain = Promise.resolve()

function queued(fn) {
  const p = chain.then(async () => {
    await new Promise((r) => setTimeout(r, h.writeDelay))
    fn()
  })
  chain = p.catch(() => undefined)
  return p
}

export async function getBrowser() {
  return h.browser
}
export async function getSelectedAccount() {
  const v = h.selected ? { ...h.selected } : null
  h.onRead?.()
  if (h.readDelay) await new Promise((r) => setTimeout(r, h.readDelay))
  return v
}
export function setSelectedAccount(a) {
  h.writes.push(a.channelId)
  h.onWrite?.(a)
  return queued(() => {
    h.selected = { ...a }
  })
}
export function clearSelectedAccount() {
  h.writes.push(null)
  return queued(() => {
    h.selected = null
  })
}
