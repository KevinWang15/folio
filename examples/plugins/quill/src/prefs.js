export const PREFS_KEY = 'prefs'
export const POSITION_KEY = 'position'

export const PLUMAGES = {
  barn: { label: 'Barn', body: '#b98a5b', belly: '#f3e6d2', wing: '#9c7146' },
  snowy: { label: 'Snowy', body: '#e9e7e1', belly: '#ffffff', wing: '#c9c6bd' },
  night: { label: 'Night', body: '#4a5578', belly: '#c9cfe6', wing: '#39425f' },
  ember: { label: 'Ember', body: '#c4643a', belly: '#f6d6bd', wing: '#a24c27' },
}

export const DEFAULT_PREFS = {
  name: 'Quill',
  plumage: 'barn',
  // Remarks about the page you're reading, now and then, with your AI connection.
  chatty: true,
  // Whether Quill may send the open page to your AI connection (for remarks and the Page tab).
  readPage: true,
  // Whether Quill may use the gateway's web tools, sending only your search words.
  web: true,
}

export const withDefaults = stored => ({ ...DEFAULT_PREFS, ...(stored ?? {}) })
