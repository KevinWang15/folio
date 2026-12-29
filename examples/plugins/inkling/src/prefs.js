export const PREFS_KEY = 'prefs'
export const NAP_KEY = 'napUntil'
export const COLOURS = { indigo: '#4338ca', teal: '#0f766e', plum: '#86198f', coral: '#c2410c' }
export const DEFAULT_PREFS = { colour: 'indigo', side: 'right', breaks: true, notices: true, ai: true }

let current = DEFAULT_PREFS
export const prefs = () => current
export async function watchPrefs(ctx) {
  current = { ...DEFAULT_PREFS, ...(await ctx.storage.get(PREFS_KEY)) }
  return ctx.storage.watch(PREFS_KEY, value => { current = { ...DEFAULT_PREFS, ...value } })
}
