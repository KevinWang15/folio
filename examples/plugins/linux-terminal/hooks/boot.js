// The terminal brings its own font, so Folio's web fonts aren't loaded.
export function stockCss(decision, next) {
  return next({ ...decision, fonts: false })
}
