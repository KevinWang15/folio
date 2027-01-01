//! The Windows calls gpui doesn't offer for the pre-created search window: style it, place it on
//! the monitor under the pointer, hide it from the compositor until it's painted, paint now, show,
//! hide and focus it.
//!
//! Each of these can make Windows call back into gpui's window procedure synchronously, which
//! panics ("RefCell already borrowed") inside a gpui update. Call them from a spawned task, never
//! from an update or a listener.

use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
use windows_sys::Win32::Graphics::Dwm::{
    DWMWA_BORDER_COLOR, DWMWA_CLOAK, DWMWA_USE_IMMERSIVE_DARK_MODE,
    DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute,
};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, HMONITOR, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromPoint, MonitorFromWindow,
};
use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, GetDpiForWindow, MDT_EFFECTIVE_DPI};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowRect, HWND_TOPMOST, SW_HIDE, SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER,
    SendMessageW, SetForegroundWindow, SetWindowPos, ShowWindow, USER_DEFAULT_SCREEN_DPI, WM_PAINT,
};

/// A native window handle that can be passed around freely.
#[derive(Clone, Copy, Debug)]
pub struct Native(pub usize);

pub fn native(window: &dyn HasWindowHandle) -> Option<Native> {
    match window.window_handle().ok()?.as_raw() {
        RawWindowHandle::Win32(h) => Some(Native(h.hwnd.get() as usize)),
        _ => None,
    }
}

fn hwnd(n: Native) -> HWND {
    n.0 as HWND
}

/// Windows' own rounded corners (the acrylic fills the window's rectangle, so Windows rounds it
/// at its one radius, 8 px), and its hairline border in a neutral of the theme, so the glass has an
/// edge on any desktop, as Windows' own flyouts do.
pub fn setup(n: Native, dark: bool) {
    let h = hwnd(n);
    unsafe {
        let dark_mode: i32 = dark as i32;
        DwmSetWindowAttribute(h, DWMWA_USE_IMMERSIVE_DARK_MODE as u32, (&dark_mode as *const i32).cast(), 4);
        let corner = DWMWCP_ROUND;
        DwmSetWindowAttribute(h, DWMWA_WINDOW_CORNER_PREFERENCE as u32, (&corner as *const i32).cast(), 4);
        // COLORREF: 0x00BBGGRR.
        let border: u32 = if dark { 0x0040_3c3c } else { 0x00d6_d2d2 };
        DwmSetWindowAttribute(h, DWMWA_BORDER_COLOR as u32, (&border as *const u32).cast(), 4);
    }
}

/// The window's rectangle in a monitor's work area: centered, its top where a window `reserve`
/// tall would be a fifth of the way down, so it grows and shrinks below a top that stays put.
fn rect_in(work: RECT, size: (f32, f32), reserve: f32, dpi: u32) -> RECT {
    let scale = dpi as f32 / USER_DEFAULT_SCREEN_DPI as f32;
    let (work_w, work_h) = (work.right - work.left, work.bottom - work.top);
    let width = ((size.0 * scale).round() as i32).min(work_w).max(1);
    let top = work.top + (work_h - ((reserve * scale).round() as i32).min(work_h)) / 5;
    let height = ((size.1 * scale).round() as i32).min(work.bottom - top).max(1);
    let left = work.left + (work_w - width) / 2;
    RECT { left, top, right: left + width, bottom: top + height }
}

/// The destination monitor's effective DPI, so a hidden window never sizes against a stale one.
unsafe fn monitor_dpi(mon: HMONITOR, h: HWND) -> u32 {
    let (mut x, mut y) = (0u32, 0u32);
    if unsafe { GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &mut x, &mut y) } == 0 && x > 0 {
        return x;
    }
    unsafe { GetDpiForWindow(h) }
}

unsafe fn target_at_cursor(h: HWND, size: (f32, f32), reserve: f32) -> Option<(HMONITOR, RECT)> {
    let mut p = POINT::default();
    if unsafe { GetCursorPos(&mut p) } == 0 {
        return None;
    }
    let mon = unsafe { MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST) };
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    if unsafe { GetMonitorInfoW(mon, &mut info) } == 0 {
        return None;
    }
    let dpi = unsafe { monitor_dpi(mon, h) };
    (dpi != 0).then(|| (mon, rect_in(info.rcWork, size, reserve, dpi)))
}

/// Sizes (logical `size`) and places the window on the monitor under the pointer, on top, as if
/// it were `reserve` tall.
pub fn place_at_cursor(n: Native, size: (f32, f32), reserve: f32) {
    let h = hwnd(n);
    unsafe {
        let Some((mon, r)) = target_at_cursor(h, size, reserve) else { return };
        if MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST) != mon {
            // Onto the other monitor first, so the DPI change it causes is done before the final
            // placement below.
            if SetWindowPos(h, std::ptr::null_mut(), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE | SWP_NOZORDER) == 0 {
                return;
            }
        }
        SetWindowPos(h, HWND_TOPMOST, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE);
    }
}

/// Places it again if showing it applied a deferred DPI change that moved or resized it.
pub fn ensure_placed_at_cursor(n: Native, size: (f32, f32), reserve: f32) {
    let h = hwnd(n);
    unsafe {
        let Some((_, r)) = target_at_cursor(h, size, reserve) else { return };
        let mut now = RECT::default();
        if GetWindowRect(h, &mut now) != 0 && (now.left, now.top, now.right, now.bottom) == (r.left, r.top, r.right, r.bottom) {
            return;
        }
        SetWindowPos(h, HWND_TOPMOST, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE);
    }
}

/// Resizes the window to logical `size`, its top left where it is.
pub fn resize(n: Native, size: (f32, f32)) {
    let h = hwnd(n);
    unsafe {
        let scale = GetDpiForWindow(h) as f32 / USER_DEFAULT_SCREEN_DPI as f32;
        let (w, ht) = ((size.0 * scale).round() as i32, (size.1 * scale).round() as i32);
        SetWindowPos(h, std::ptr::null_mut(), 0, 0, w, ht, SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE);
    }
}

pub fn set_cloaked(n: Native, cloaked: bool) {
    let v: i32 = cloaked as i32;
    unsafe { DwmSetWindowAttribute(hwnd(n), DWMWA_CLOAK as u32, (&v as *const i32).cast(), 4) };
}

pub fn show(n: Native) {
    unsafe { ShowWindow(hwnd(n), SW_SHOWNOACTIVATE) };
}

pub fn hide(n: Native) {
    unsafe { ShowWindow(hwnd(n), SW_HIDE) };
}

/// Paints now instead of on gpui's next vsync tick. Sent directly: Windows generates no
/// `WM_PAINT` for a cloaked window.
pub fn paint_now(n: Native) {
    unsafe { SendMessageW(hwnd(n), WM_PAINT, 0, 0) };
}

/// Whether Windows' "Animation effects" setting is off (Settings → Accessibility → Visual effects).
pub fn reduce_motion() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SPI_GETCLIENTAREAANIMATION, SystemParametersInfoW};
    let mut animate: i32 = 1;
    let ok = unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&mut animate as *mut i32).cast(), 0) };
    ok != 0 && animate == 0
}

pub fn take_focus(n: Native) {
    unsafe { SetForegroundWindow(hwnd(n)) };
}

/// For `--capture`: shows the window at `size` (logical) far off every monitor, where it renders
/// but no one sees it, and returns its pixel size.
#[cfg(captures)]
pub fn place_offscreen(n: Native, size: (f32, f32)) -> (i32, i32) {
    let h = hwnd(n);
    unsafe {
        let scale = GetDpiForWindow(h) as f32 / USER_DEFAULT_SCREEN_DPI as f32;
        let (w, ht) = ((size.0 * scale).round() as i32, (size.1 * scale).round() as i32);
        SetWindowPos(h, std::ptr::null_mut(), -20_000, -20_000, w, ht, SWP_NOACTIVATE | SWP_NOZORDER);
        ShowWindow(h, SW_SHOWNOACTIVATE);
        (w, ht)
    }
}

/// For `--capture`: the window's own pixels (nothing else on the screen), as RGBA.
#[cfg(captures)]
pub fn capture(n: Native) -> anyhow::Result<image::RgbaImage> {
    use windows_sys::Win32::Graphics::Gdi::{
        BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS, DeleteDC,
        DeleteObject, GetDC, ReleaseDC, SelectObject,
    };
    use windows_sys::Win32::Storage::Xps::PrintWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::PW_RENDERFULLCONTENT;
    let h = hwnd(n);
    let mut r = RECT::default();
    unsafe { GetWindowRect(h, &mut r) };
    let (w, ht) = (r.right - r.left, r.bottom - r.top);
    anyhow::ensure!(w > 0 && ht > 0, "the window has no size");
    let mut pixels = unsafe {
        let screen = GetDC(std::ptr::null_mut());
        let dc = CreateCompatibleDC(screen);
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -ht,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..std::mem::zeroed()
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
        let old = SelectObject(dc, bitmap);
        let ok = PrintWindow(h, dc, PW_RENDERFULLCONTENT) != 0;
        let pixels = std::slice::from_raw_parts(bits as *const u8, (w * ht * 4) as usize).to_vec();
        SelectObject(dc, old);
        DeleteObject(bitmap);
        DeleteDC(dc);
        ReleaseDC(std::ptr::null_mut(), screen);
        anyhow::ensure!(ok, "PrintWindow failed");
        pixels
    };
    for p in pixels.as_chunks_mut::<4>().0 {
        p.swap(0, 2);
    }
    image::RgbaImage::from_raw(w as u32, ht as u32, pixels).ok_or_else(|| anyhow::anyhow!("capture size"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_is_centered_high_in_the_work_area_and_fits_it() {
        let work = RECT { left: -1920, top: 40, right: 0, bottom: 1080 };
        let r = rect_in(work, (680., 520.), 520., 144);
        assert_eq!((r.right - r.left, r.bottom - r.top), (1020, 780));
        assert_eq!(r.left, -1920 + (1920 - 1020) / 2);
        assert_eq!(r.top, 40 + (1040 - 780) / 5);
        let small = RECT { left: 0, top: 0, right: 800, bottom: 600 };
        let r = rect_in(small, (680., 520.), 520., 192);
        assert_eq!((r.right - r.left, r.bottom - r.top), (800, 600));
        // Shorter than its tallest: the same top, growing down from it.
        let short = rect_in(work, (680., 300.), 520., 144);
        assert_eq!((short.top, short.bottom - short.top), (40 + (1040 - 780) / 5, 450));
    }
}
