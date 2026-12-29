// The desktop brings its own fonts, so Folio's web fonts aren't loaded.
export function stockCss(decision, next) {
  return next({ ...decision, fonts: false })
}
