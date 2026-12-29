// Settings live in ctx.storage. Hooks run synchronously during renders, so the values are cached here
// and kept current with ctx.storage.watch().
export const SETTINGS_KEY = 'settings'
export const DEFAULT_SETTINGS = {
  dailyGoal: 500,
  styleGuide: 'Write in plain language. Use sentence case for headings. Prefer short paragraphs and active voice.',
  styleGuideForAi: true,
}

let current = DEFAULT_SETTINGS

export function settings() {
  return current
}

export async function loadSettings(ctx) {
  current = { ...DEFAULT_SETTINGS, ...(await ctx.storage.get(SETTINGS_KEY)) }
  return ctx.storage.watch(SETTINGS_KEY, value => { current = { ...DEFAULT_SETTINGS, ...value } })
}
