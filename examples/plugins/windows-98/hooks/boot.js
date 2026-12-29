// The desktop brings its own fonts, so Folio's web fonts aren't loaded.
export function stockCss(decision, next) {
  return next({ ...decision, fonts: false })
}

// Turns on the 98 cursors (styles/cursors.css) before Folio draws anything.
export function beforeMount(info, next) {
  document.documentElement.dataset.win98 = 'on'
  return next(info)
}
