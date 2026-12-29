// Runs before Folio loads its stylesheets: skip Folio's web fonts, the plugin's CSS sets its own type.
export function stockCss(decision, next) {
  return next({ ...decision, fonts: false })
}
