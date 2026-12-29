import { settings } from '../settings.js'

export function systemPrompt(prompt, next) {
  const { styleGuide, styleGuideForAi } = settings()
  const stock = next(prompt)
  return styleGuideForAi && styleGuide.trim() ? `${stock}\n\nHouse style guide for anything you write:\n${styleGuide.trim()}` : stock
}
