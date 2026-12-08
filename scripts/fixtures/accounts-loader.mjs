// Module resolve hook for scripts/test-accounts-flow.mjs: loads
// src/main/accounts.ts with its Electron-bound neighbours (auth, token-harvest,
// metadata, resolver, ytdlp) replaced by the stubs in accounts-stubs/, and the
// pure ones (auth-user, account-parse, errors, innertube-response) taken from src/main as .ts.
const STUBBED = new Set(['./auth', './token-harvest', './metadata', './resolver', './ytdlp'])
const PURE = new Set(['./auth-user', './account-parse', './errors', './innertube-response'])

export async function resolve(specifier, context, next) {
  const parent = context.parentURL ?? ''
  if (parent.includes('/src/main/')) {
    if (STUBBED.has(specifier)) {
      return next(new URL(`./accounts-stubs/${specifier.slice(2)}.mjs`, import.meta.url).href, context)
    }
    if (PURE.has(specifier)) return next(`${specifier}.ts`, context)
  }
  return next(specifier, context)
}
