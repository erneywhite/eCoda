// Stub of src/main/auth.ts for the profiles.ts flow test
// (scripts/test-browser-profiles.mjs). State lives in globalThis.__prof.
const h = globalThis.__prof

export async function getBrowser() {
  return h.browser
}
export async function getBrowserProfile() {
  return h.saved ? { ...h.saved } : null
}
export async function setBrowserProfile(p) {
  h.writes.push(p.id)
  h.saved = { ...p }
}
export async function clearBrowserProfile() {
  h.writes.push(null)
  h.saved = null
}
export function getProfileSource() {
  return h.source
}
