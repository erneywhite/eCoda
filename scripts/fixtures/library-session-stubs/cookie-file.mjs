// cookie-file.ts stub for scripts/test-library-session.mjs: the "file"
// is whatever the test put in globalThis.__libsess.file.
export function readYouTubeCookies() {
  return globalThis.__libsess.file.map((c) => ({
    domain: '.youtube.com',
    httpOnly: true,
    path: '/',
    secure: true,
    expires: 0,
    ...c
  }))
}

// The file's identity: whatever the test put in globalThis.__libsess.stamp.
export function cookieFileStamp() {
  return globalThis.__libsess.stamp ?? null
}
