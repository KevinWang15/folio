/**
 * Folio is cross-origin isolated, so browsers give it SharedArrayBuffer for WebAssembly threads and shared
 * worker memory (Linux Terminal's Vim needs it). Cross-origin images and fetches still load: with
 * `credentialless` they go without cookies. Folio's server and its dev server both send these headers.
 */
export const CROSS_ORIGIN_ISOLATION = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
} as const
