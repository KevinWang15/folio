// Splits a command line into a pipeline of [command, ...args], honouring single and double quotes.
export function parse(line) {
  const pipeline = [[]]
  let word = null
  let quote = null
  const end = () => { if (word !== null) pipeline.at(-1).push(word); word = null }
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === quote) quote = null
      else if (ch === '\\' && quote === '"' && i + 1 < line.length) word += line[++i]
      else word += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      word ??= ''
    } else if (ch === '|') {
      end()
      pipeline.push([])
    } else if (/\s/.test(ch)) {
      end()
    } else {
      word = (word ?? '') + ch
    }
  }
  if (quote) throw new Error('unterminated quote')
  end()
  if (pipeline.some(stage => stage.length === 0)) throw new Error(line.trim() ? 'empty command in pipeline' : '')
  return pipeline
}

/** Splits flags such as `-n 5` or `-il` from the other arguments. `valued` lists flags that take a value. */
export function flags(args, valued = []) {
  const options = {}
  const rest = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (/^-[a-zA-Z]+$/.test(arg)) {
      for (const letter of arg.slice(1)) {
        if (valued.includes(letter)) options[letter] = args[++i]
        else options[letter] = true
      }
    } else if (/^-\d+$/.test(arg) && valued.includes('n')) {
      options.n = arg.slice(1)
    } else rest.push(arg)
  }
  return { options, rest }
}
