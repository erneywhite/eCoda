// Module resolve hook for scripts/test-library-session.mjs: loads
// src/main/library-session.ts with electron, auth.ts and cookie-file.ts
// replaced by the stubs in library-session-stubs/.
export async function resolve(specifier, context, next) {
  const parent = context.parentURL ?? ''
  if (parent.includes('/src/main/library-session')) {
    if (specifier === 'electron') {
      return next(new URL('./library-session-stubs/electron.mjs', import.meta.url).href, context)
    }
    if (specifier === './auth') {
      return next(new URL('./library-session-stubs/auth.mjs', import.meta.url).href, context)
    }
    if (specifier === './cookie-file') {
      return next(new URL('./library-session-stubs/cookie-file.mjs', import.meta.url).href, context)
    }
  }
  return next(specifier, context)
}
