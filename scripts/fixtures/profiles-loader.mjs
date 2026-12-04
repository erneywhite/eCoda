// Module resolve hook for scripts/test-browser-profiles.mjs: loads
// src/main/profiles.ts with auth.ts (Electron-bound) replaced by the stub in
// profiles-stubs/, and browser-profiles taken from src/main as .ts.
export async function resolve(specifier, context, next) {
  const parent = context.parentURL ?? ''
  if (parent.includes('/src/main/')) {
    if (specifier === './auth') {
      return next(new URL('./profiles-stubs/auth.mjs', import.meta.url).href, context)
    }
    if (specifier === './browser-profiles') return next('./browser-profiles.ts', context)
  }
  return next(specifier, context)
}
