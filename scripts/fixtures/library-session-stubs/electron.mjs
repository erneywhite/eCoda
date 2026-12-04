// Fake Electron session for scripts/test-library-session.mjs: one cookie
// jar, and every cookies.set / remove yields to the event loop, like the
// real async API, so two import loops could interleave.
const h = globalThis.__libsess
const tick = () => new Promise((r) => setTimeout(r, 1))

const ses = {
  setUserAgent() {},
  cookies: {
    async get() {
      await tick()
      return [...h.jar.values()].map((c) => ({ ...c }))
    },
    async set(c) {
      await tick()
      h.jar.set(`${c.domain ?? ''}|${c.name}`, { domain: c.domain ?? '', path: c.path ?? '/', name: c.name, value: c.value })
      h.log.push(`set ${c.name}=${c.value}`)
    },
    async remove(_url, name) {
      await tick()
      for (const [k, c] of h.jar) if (c.name === name) h.jar.delete(k)
    }
  }
}

export const session = {
  fromPartition: () => ses
}
