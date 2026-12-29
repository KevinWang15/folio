// A typewriter doesn't close brackets and quotes for you.
export function configure(input, next) {
  const options = next(input)
  return { ...options, typing: { ...options.typing, autoPairs: [] } }
}
