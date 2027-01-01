//! The AppKit calls for the search box's window. gpui opens a `WindowKind::PopUp` as a
//! non-activating `NSPanel` at the pop-up level that joins every Space (gpui_macos window.rs), so
//! it floats over whatever is in front, on the Space in use, and takes the keyboard without
//! bringing the app forward. What gpui doesn't do on macOS (`Window::set_visible` and
//! `set_bounds_on_display` are no-ops there), this does: placing it on the screen under the
//! pointer, ordering it in and out, making it key.
//!
//! AppKit wants the main thread: call these from a task on gpui's foreground executor, which
//! runs there, and, as on Windows, not from inside an update.

use objc2::MainThreadMarker;
use objc2::rc::Retained;
use objc2_app_kit::{NSEvent, NSScreen, NSView, NSWindow};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

/// The window's content view (an `NSView`), as a plain address that can be passed around.
#[derive(Clone, Copy, Debug)]
pub struct Native(pub usize);

pub fn native(window: &dyn HasWindowHandle) -> Option<Native> {
    match window.window_handle().ok()?.as_raw() {
        RawWindowHandle::AppKit(h) => Some(Native(h.ns_view.as_ptr() as usize)),
        _ => None,
    }
}

fn ns_window(n: Native) -> Option<Retained<NSWindow>> {
    MainThreadMarker::new()?;
    // SAFETY: gpui's content view lives as long as its window, which the app keeps open for the
    // life of the process; this runs on the main thread.
    let view = unsafe { &*(n.0 as *const NSView) };
    view.window()
}

/// The panel draws its own glass (gpui's `Blurred` background, an `NSVisualEffectView`) and
/// follows the system's appearance: nothing to set.
pub fn setup(_: Native, _dark: bool) {}

/// The visible frame (without the menu bar and Dock) of the screen under the pointer.
fn work_area_at_pointer() -> Option<NSRect> {
    let mtm = MainThreadMarker::new()?;
    let pointer = NSEvent::mouseLocation();
    let screens = NSScreen::screens(mtm);
    let under = screens.iter().find(|s| {
        let f = s.frame();
        pointer.x >= f.origin.x && pointer.x < f.origin.x + f.size.width && pointer.y >= f.origin.y && pointer.y < f.origin.y + f.size.height
    });
    under.or_else(|| NSScreen::mainScreen(mtm)).map(|s| s.visibleFrame())
}

/// Sizes (points) and places the window on the screen under the pointer, centered, a fifth of the
/// way down.
pub fn place_at_cursor(n: Native, size: (f32, f32), reserve: f32) {
    let (Some(window), Some(area)) = (ns_window(n), work_area_at_pointer()) else { return };
    let (x, down, width, height) = super::centered_high((area.origin.x, 0., area.size.width, area.size.height), (size.0 as f64, size.1 as f64), reserve as f64);
    // AppKit's y grows up from the bottom of the primary screen.
    let top = area.origin.y + area.size.height;
    let frame = NSRect::new(NSPoint::new(x, top - down - height), NSSize::new(width, height));
    window.setFrame_display(frame, false);
}

/// AppKit applies the frame at once: nothing to do again.
pub fn ensure_placed_at_cursor(_: Native, _: (f32, f32), _: f32) {}

/// Resizes the window to `size` (points), its top where it is; smoothly, unless the person asks
/// for reduced motion.
pub fn resize(n: Native, size: (f32, f32)) {
    let Some(window) = ns_window(n) else { return };
    let frame = window.frame();
    let height = size.1 as f64;
    let moved = NSRect::new(NSPoint::new(frame.origin.x, frame.origin.y + frame.size.height - height), NSSize::new(size.0 as f64, height));
    window.setFrame_display_animate(moved, true, !reduce_motion());
}

/// gpui draws a hidden window's frames as it shows it: no cloak needed.
pub fn set_cloaked(_: Native, _: bool) {}

/// Orders the panel in and makes it key: it takes the keyboard while the app in front stays
/// in front (a non-activating panel).
pub fn show(n: Native) {
    if let Some(window) = ns_window(n) {
        window.makeKeyAndOrderFront(None);
    }
}

pub fn hide(n: Native) {
    if let Some(window) = ns_window(n) {
        window.orderOut(None);
    }
}

/// gpui's display link paints the next frame: nothing to hurry.
pub fn paint_now(_: Native) {}

/// Whether macOS' "Reduce motion" is on (System Settings → Accessibility → Display).
pub fn reduce_motion() -> bool {
    objc2_app_kit::NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
}

pub fn take_focus(n: Native) {
    if let Some(window) = ns_window(n) {
        window.makeKeyWindow();
    }
}
