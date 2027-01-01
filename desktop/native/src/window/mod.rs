//! What the search box needs of its window that gpui doesn't do on every platform: styling it,
//! placing it where the person works, and showing, hiding and focusing it without activating the
//! app. The same calls on both: `win32.rs` (Win32 and DWM), `appkit.rs` (AppKit, on the fork's
//! non-activating `NSPanel`).

#[cfg(windows)]
mod win32;
#[cfg(windows)]
pub use win32::*;

#[cfg(target_os = "macos")]
mod appkit;
#[cfg(target_os = "macos")]
pub use appkit::*;

#[cfg(all(target_os = "linux", captures))]
mod x11;
#[cfg(all(target_os = "linux", captures))]
pub use x11::*;

/// A window's rectangle in a work area (`x, y, width, height`, y growing down): centered, its top
/// where a window `reserve` tall would be a fifth of the way down (so it grows and shrinks below a
/// top that stays put), and inside the area.
#[cfg(any(test, target_os = "macos"))]
pub fn centered_high(work: (f64, f64, f64, f64), size: (f64, f64), reserve: f64) -> (f64, f64, f64, f64) {
    let (x, y, w, h) = work;
    let width = size.0.min(w).max(1.);
    let top = ((h - reserve.min(h)) / 5.).floor();
    let height = size.1.min(h - top).max(1.);
    (x + ((w - width) / 2.).floor(), y + top, width, height)
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_box_is_centered_high_in_the_work_area_and_fits_it() {
        assert_eq!(super::centered_high((0., 25., 1440., 875.), (680., 520.), 520.), (380., 96., 680., 520.));
        // Shorter than it can be: the same top.
        assert_eq!(super::centered_high((0., 25., 1440., 875.), (680., 300.), 520.), (380., 96., 680., 300.));
        assert_eq!(super::centered_high((-1920., 0., 800., 600.), (680., 700.), 700.), (-1860., 0., 680., 600.));
    }
}
