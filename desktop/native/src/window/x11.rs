//! Linux, for design captures only (the `capture` feature; the app is Windows and macOS): the
//! box in an X11 window on a virtual display (desktop/scripts/capture.sh runs Xvfb), grabbed with
//! ImageMagick's `import`. The window calls the box makes elsewhere do nothing here.

use raw_window_handle::{HasWindowHandle, RawWindowHandle};

/// The window's X11 id.
#[derive(Clone, Copy, Debug)]
pub struct Native(pub u32);

pub fn native(window: &dyn HasWindowHandle) -> Option<Native> {
    match window.window_handle().ok()?.as_raw() {
        RawWindowHandle::Xcb(h) => Some(Native(h.window.get())),
        RawWindowHandle::Xlib(h) => Some(Native(h.window as u32)),
        _ => None,
    }
}

pub fn setup(_: Native, _dark: bool) {}
pub fn place_at_cursor(_: Native, _: (f32, f32), _: f32) {}
pub fn ensure_placed_at_cursor(_: Native, _: (f32, f32), _: f32) {}
pub fn resize(_: Native, _: (f32, f32)) {}
pub fn set_cloaked(_: Native, _: bool) {}
pub fn show(_: Native) {}
pub fn hide(_: Native) {}
pub fn paint_now(_: Native) {}
pub fn take_focus(_: Native) {}

/// The window as it opened, at its size on the display (no scaling on Xvfb).
pub fn place_offscreen(_: Native, size: (f32, f32)) -> (i32, i32) {
    (size.0.round() as i32, size.1.round() as i32)
}

/// The window's pixels, as the X server has them.
pub fn capture(n: Native) -> anyhow::Result<image::RgbaImage> {
    let output = std::process::Command::new("import")
        .args(["-window", &format!("0x{:x}", n.0), "png:-"])
        .output()
        .map_err(|e| anyhow::anyhow!("running ImageMagick's import: {e}"))?;
    anyhow::ensure!(output.status.success(), "import: {}", String::from_utf8_lossy(&output.stderr).trim());
    Ok(image::load_from_memory_with_format(&output.stdout, image::ImageFormat::Png)?.into_rgba8())
}
