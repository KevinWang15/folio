//! The box's type and the components' theme, in Folio's look (frontend/styles/_tokens.scss).
//!
//! The type is Folio's, Inter, bundled (assets/fonts, static instances of the Inter Folio's web
//! app ships: desktop/scripts/inter-fonts.py), so the box reads as the window does on both
//! platforms. Chinese and Japanese come from the OS's fonts (Microsoft YaHei UI and Yu Gothic UI
//! on Windows, PingFang and Hiragino on macOS), which the text system falls back to.

use std::borrow::Cow;

use gpui::App;
use gpui::components::Theme;

pub const FONT: &str = "Inter";

const FONTS: [&[u8]; 3] = [
    include_bytes!("../../assets/fonts/Inter-Regular.ttf"),
    include_bytes!("../../assets/fonts/Inter-Medium.ttf"),
    include_bytes!("../../assets/fonts/Inter-SemiBold.ttf"),
];

/// Makes the bundled type available to the text system.
pub fn load_fonts(cx: &mut App) {
    if let Err(e) = cx.text_system().add_fonts(FONTS.iter().map(|f| Cow::Borrowed(*f)).collect()) {
        log::warn!("loading the bundled fonts: {e:#}");
    }
}

/// The components' theme (the search field, the menu, Ask AI's answers: their tables, code and
/// quotes): Folio's neutral grays over the box's glass, its elevated surface for menus, and its
/// one blue accent.
pub fn apply_theme(dark: bool, cx: &mut App) {
    let accent: gpui::Hsla = gpui::rgb(if dark { 0x0a84ff } else { 0x0071e3 }).into();
    let over = |c: u32, a: f32| -> gpui::Hsla { gpui::rgba((c << 8) | (a * 255.).round() as u32).into() };
    let mut theme = if dark { Theme::dark() } else { Theme::light() }.with_accent(accent);
    theme.font_family = Some(FONT.into());
    theme.input_bg = gpui::transparent_black();
    theme.foreground = gpui::rgb(if dark { 0xe9eaee } else { 0x1c1e22 }).into();
    theme.muted_foreground = gpui::rgb(if dark { 0xa3a8b2 } else { 0x5d636e }).into();
    theme.surface = if dark { over(0xffffff, 0.03) } else { over(0xffffff, 0.6) };
    theme.surface_muted = if dark { over(0xffffff, 0.07) } else { over(0x101114, 0.05) };
    theme.surface_hover = if dark { over(0xffffff, 0.07) } else { over(0x101114, 0.05) };
    theme.border = if dark { over(0xffffff, 0.1) } else { over(0x101114, 0.09) };
    theme.popover = gpui::rgb(if dark { 0x1d1f24 } else { 0xffffff }).into();
    theme.popover_foreground = theme.foreground;
    theme.placeholder = gpui::rgb(if dark { 0x7d828c } else { 0x80868f }).into();
    theme.caret = Some(accent);
    theme.selection = accent.opacity(if dark { 0.34 } else { 0.2 });
    Theme::set_global(theme, cx);
}
