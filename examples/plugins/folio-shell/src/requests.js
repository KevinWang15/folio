// The last API calls Folio made, recorded by the request.intercept hook for the `requests` command.
const log = []

export function record(entry) {
  log.push(entry)
  if (log.length > 100) log.shift()
}

export const recent = n => log.slice(-n)
