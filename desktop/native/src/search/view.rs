//! Drawing the search box, in Folio's look (frontend/styles/_tokens.scss and its search dialog):
//! its quiet neutral grays as glass over the OS's blur, Folio's icons (glyphs.rs), an 8 px grid,
//! and its one blue accent kept to small things: the selected row's tint, matches, the Ask AI mark,
//! the unread dot.

use gpui::components::input;
use gpui::icons::{Icon, LucideIcon};

use gpui::{
    Animation, AnimationExt, AnyElement, Context, FontWeight, MouseButton, MouseDownEvent, Svg, ease_out_quint, svg, HighlightStyle, Hsla, InteractiveElement, IntoElement, ParentElement, Render, SharedString,
    StatefulInteractiveElement, Styled, StyledText, Window, div, linear_color_stop, linear_gradient, prelude::FluentBuilder, px,
    rgb, rgba,
};

use super::*;
use crate::folio::Highlighted;
use crate::list::Item;
use crate::results::{Glyph, Row};

/// The palette, per theme: Folio's tokens.
#[derive(Clone, Copy)]
pub struct Palette {
    pub panel: Hsla,
    pub text: Hsla,
    pub muted: Hsla,
    pub subtle: Hsla,
    pub divider: Hsla,
    pub hover: Hsla,
    pub selected: Hsla,
    pub accent: Hsla,
    pub accent_text: Hsla,
    pub accent_soft: Hsla,
    pub tile_top: Hsla,
    pub tile_bottom: Hsla,
    pub tile_edge: Hsla,
    pub tile_icon: Hsla,
    pub pill: Hsla,
    /// A key cap's face and edge.
    pub key: Hsla,
    pub key_edge: Hsla,
    /// What is quieter than the muted text: Ask AI's steps.
    pub faint: Hsla,
    /// The context menu's surface and edge: Folio's elevated surface.
    pub menu: Hsla,
    pub menu_edge: Hsla,
}

fn hex(c: u32) -> Hsla {
    rgb(c).into()
}

fn alpha(c: u32, a: f32) -> Hsla {
    rgba((c << 8) | (a.clamp(0., 1.) * 255.).round() as u32).into()
}

pub fn palette(dark: bool) -> Palette {
    if dark {
        Palette {
            panel: alpha(0x17181c, 0.8),
            text: hex(0xe9eaee),
            muted: hex(0xa3a8b2),
            subtle: hex(0x7d828c),
            divider: alpha(0xffffff, 0.085),
            hover: alpha(0xffffff, 0.05),
            selected: alpha(0x0a84ff, 0.2),
            accent: hex(0x0a84ff),
            accent_text: hex(0x62b0ff),
            accent_soft: alpha(0x0a84ff, 0.17),
            tile_top: alpha(0xffffff, 0.12),
            tile_bottom: alpha(0xffffff, 0.05),
            tile_edge: alpha(0xffffff, 0.065),
            tile_icon: hex(0xdfe1e6),
            pill: alpha(0xffffff, 0.07),
            key: alpha(0xffffff, 0.06),
            key_edge: alpha(0xffffff, 0.1),
            faint: hex(0x6b7079),
            menu: hex(0x1d1f24),
            menu_edge: alpha(0xffffff, 0.1),
        }
    } else {
        Palette {
            panel: alpha(0xf5f6f8, 0.84),
            text: hex(0x1c1e22),
            muted: hex(0x5d636e),
            subtle: hex(0x80868f),
            divider: alpha(0x101114, 0.07),
            hover: alpha(0x101114, 0.04),
            selected: alpha(0x0071e3, 0.11),
            accent: hex(0x0071e3),
            accent_text: hex(0x0066cc),
            accent_soft: alpha(0x0071e3, 0.09),
            tile_top: hex(0xffffff),
            tile_bottom: hex(0xf1f3f6),
            tile_edge: alpha(0x101114, 0.08),
            tile_icon: hex(0x3a3e46),
            pill: alpha(0x101114, 0.06),
            key: hex(0xffffff),
            key_edge: alpha(0x101114, 0.12),
            faint: hex(0x9a9fa8),
            menu: hex(0xffffff),
            menu_edge: alpha(0x101114, 0.1),
        }
    }
}

/// One of Folio's icons (glyphs.rs), `size` px, in `color`.
pub(super) fn glyph(name: &'static str, size: f32, color: Hsla) -> Svg {
    svg().static_data(SharedString::new_static(name), crate::glyphs::svg(name).as_bytes()).flex_none().size(px(size)).text_color(color)
}

/// A row's icon, as Folio's search shows each kind (frontend/search/GlobalSearchDialog.tsx).
pub(super) fn glyph_name(glyph: &Glyph) -> &'static str {
    match glyph {
        Glyph::Document => "file",
        Glyph::Space => "book",
        Glyph::Comment => "comment",
        Glyph::Org => "org",
        Glyph::Home => "home",
        Glyph::Favorites => "star",
        Glyph::Bell { .. } => "bell",
        Glyph::Ask => "sparkles",
        Glyph::SignIn => "user",
        Glyph::Connect => "globe",
        Glyph::Retry => "refresh",
    }
}

/// Runs as one string, the matches in the accent and a weight up (Folio marks them too).
pub(super) fn highlighted(runs: &Highlighted, p: &Palette) -> StyledText {
    let mut text = String::new();
    let mut marks = Vec::new();
    for run in runs {
        let start = text.len();
        text.push_str(&run.text);
        if run.matched && !run.text.is_empty() {
            marks.push((start..text.len(), HighlightStyle { color: Some(p.accent_text), font_weight: Some(FontWeight::SEMIBOLD), ..Default::default() }));
        }
    }
    StyledText::new(SharedString::from(text)).with_highlights(marks)
}

pub(super) fn key_cap(content: AnyElement, p: &Palette) -> AnyElement {
    div()
        .flex_none()
        .h(px(20.))
        .min_w(px(20.))
        .px(px(5.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(5.))
        .border_1()
        .border_color(p.key_edge)
        .bg(p.key)
        .text_size(px(11.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(p.muted)
        .child(content)
        .into_any_element()
}

/// An action and its keys, as the footer lists them: "Open ↵".
pub(super) fn action_hint(label: &'static str, keys: Vec<AnyElement>, strong: bool, p: &Palette) -> impl IntoElement {
    div()
        .flex()
        .items_center()
        .gap(px(6.))
        .child(div().text_size(px(12.5)).font_weight(if strong { FontWeight::MEDIUM } else { FontWeight::NORMAL }).text_color(if strong { p.text } else { p.muted }).child(label))
        .child(div().flex().items_center().gap(px(3.)).children(keys.into_iter().map(|k| key_cap(k, p))))
}

pub(super) fn enter_key(p: &Palette) -> AnyElement {
    Icon::new(LucideIcon::CornerDownLeft).size(px(12.)).color(p.muted).into_any_element()
}

/// A row's or a card's picture at `side` px: its glyph on a tile, the accent's soft tile for Ask
/// AI, with a dot on the bell while there are unread notifications.
pub(super) fn tile(glyph: &Glyph, side: f32, p: &Palette) -> AnyElement {
    let base = div().flex_none().size(px(side)).rounded(px((side * 0.25).round())).flex().items_center().justify_center().overflow_hidden();
    let icon = |color| self::glyph(glyph_name(glyph), (side * 0.5).round(), color);
    if matches!(glyph, Glyph::Ask) {
        return base.bg(p.accent_soft).child(icon(p.accent_text)).into_any_element();
    }
    let dot = matches!(glyph, Glyph::Bell { unread: true });
    base.relative()
        .bg(linear_gradient(180., linear_color_stop(p.tile_top, 0.), linear_color_stop(p.tile_bottom, 1.)))
        .border_1()
        .border_color(p.tile_edge)
        .child(icon(p.tile_icon))
        .when(dot, |d| d.child(div().absolute().top(px(side * 0.17)).right(px(side * 0.17)).size(px(7.)).rounded_full().bg(p.accent)))
        .into_any_element()
}

impl Search {
    fn row(&self, index: usize, row: &Row, p: &Palette, cx: &mut Context<Self>) -> AnyElement {
        let selected = index == self.selected;
        div()
            .id(("row", index))
            .h(px(list::ROW_HEIGHT))
            .flex_none()
            .px(px(12.))
            .flex()
            .items_center()
            .gap(px(12.))
            .rounded(px(8.))
            .cursor_pointer()
            .when(selected, |d| d.bg(p.selected))
            .when(!selected, |d| d.hover(|s| s.bg(p.hover)))
            .on_click(cx.listener(move |this, _, _, cx| this.run_row(index, cx)))
            .on_mouse_down(MouseButton::Right, cx.listener(move |this, ev: &MouseDownEvent, _, cx| this.menu_for_row(index, ev.position, cx)))
            .child(tile(&row.glyph, 36., p))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .child(div().min_w_0().text_size(px(14.5)).font_weight(FontWeight::MEDIUM).text_color(p.text).truncate().child(highlighted(&row.title, p)))
                    .when(!row.subtitle.is_empty(), |d| d.child(div().text_size(px(13.)).text_color(p.muted).truncate().child(highlighted(&row.subtitle, p)))),
            )
            .when_some(row.badge.clone(), |d, badge| {
                d.child(
                    div()
                        .flex_none()
                        .max_w(px(170.))
                        .px(px(7.))
                        .h(px(20.))
                        .flex()
                        .items_center()
                        .rounded_full()
                        .bg(p.pill)
                        .text_size(px(11.5))
                        .text_color(p.muted)
                        .truncate()
                        .child(badge),
                )
            })
            .into_any_element()
    }

    fn title(&self, section: crate::results::Section, p: &Palette) -> AnyElement {
        div()
            .h(px(list::TITLE_HEIGHT))
            .flex_none()
            .px(px(12.))
            .pb(px(6.))
            .flex()
            .items_end()
            .text_size(px(12.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(p.subtle)
            .child(section.title(self.lang).unwrap_or_default())
            .into_any_element()
    }

    /// The empty part of the list, saying why it's empty and what to do.
    fn empty_state(&self, empty: &Empty, p: &Palette) -> AnyElement {
        let icon = match empty {
            Empty::NothingFound(_) => "search",
            Empty::Offline => "alert",
            Empty::SignedOut => "user",
            Empty::Unconnected => "globe",
        };
        let (title, hint) = empty.text(self.lang);
        div()
            .h(px(EMPTY_HEIGHT))
            .flex_none()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(6.))
            .pb(px(18.))
            .child(div().size(px(48.)).mb(px(8.)).rounded_full().flex().items_center().justify_center().bg(p.pill).child(glyph(icon, 22., p.subtle)))
            .child(div().text_size(px(14.)).font_weight(FontWeight::SEMIBOLD).text_color(p.text).child(title))
            .child(div().max_w(px(460.)).text_center().text_size(px(12.5)).text_color(p.muted).child(hint))
            .into_any_element()
    }

    fn notice_banner(&self, notice: &str, p: &Palette) -> AnyElement {
        div()
            .h(px(NOTICE_HEIGHT - PAD))
            .mb(px(PAD))
            .flex_none()
            .px(px(12.))
            .flex()
            .items_center()
            .gap(px(10.))
            .rounded(px(10.))
            .bg(p.accent_soft)
            .child(glyph("alert", 16., p.accent_text))
            .child(div().flex_1().min_w_0().text_size(px(13.)).text_color(p.text).truncate().child(notice.to_string()))
            .into_any_element()
    }

    /// Who the box searches as, small and muted: their initials and name, or the server's address
    /// when nobody is signed in (nothing before there's a server).
    fn who(&self, p: &Palette) -> AnyElement {
        let base = self.folio.base();
        match self.account.display_name().filter(|_| self.standing() == Standing::SignedIn) {
            Some(name) => div()
                .flex()
                .items_center()
                .gap(px(8.))
                .min_w_0()
                .text_color(p.subtle)
                .child(
                    div()
                        .flex_none()
                        .size(px(20.))
                        .rounded_full()
                        .flex()
                        .items_center()
                        .justify_center()
                        .bg(p.accent_soft)
                        .text_color(p.accent_text)
                        .text_size(px(9.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(crate::results::initials(&name)),
                )
                .child(div().min_w_0().truncate().child(name))
                .into_any_element(),
            None if !base.is_empty() => div()
                .flex()
                .items_center()
                .gap(px(8.))
                .min_w_0()
                .text_color(p.subtle)
                .child(glyph("globe", 14., p.subtle))
                .child(div().min_w_0().truncate().child(crate::results::host(&base).to_string()))
                .into_any_element(),
            None => div().into_any_element(),
        }
    }

    fn footer(&self, p: &Palette) -> AnyElement {
        let t = self.lang.t();
        let status: AnyElement = if let Some((word, _)) = self.flash {
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .text_color(p.text)
                .child(glyph("check", 14., p.accent_text))
                .child(word)
                .into_any_element()
        } else if self.searching {
            div().text_color(p.subtle).child(t.searching).into_any_element()
        } else if !self.query.trim().is_empty() && self.standing() == Standing::SignedIn {
            // Typing: Tab asks AI, here in the box.
            div()
                .flex()
                .items_center()
                .gap(px(7.))
                .text_color(p.muted)
                .child(glyph("sparkles", 14., p.accent_text))
                .child(t.act_ask)
                .child(key_cap(div().child("Tab").into_any_element(), p))
                .into_any_element()
        } else {
            self.who(p)
        };
        let row = self.rows.get(self.selected);
        div()
            .h(px(FOOTER_HEIGHT))
            .flex_none()
            .px(px(16.))
            .border_t_1()
            .border_color(p.divider)
            .flex()
            .items_center()
            .gap(px(14.))
            .child(div().flex_1().min_w_0().text_size(px(12.5)).font_weight(FontWeight::MEDIUM).child(status))
            .when_some(row, |d, row| {
                let divider = || div().w(px(1.)).h(px(16.)).bg(p.divider);
                d.child(action_hint(row.primary.0.label(t), vec![enter_key(p)], true, p))
                    // Shift+Enter: a page of Folio's in a new window.
                    .when(row.page().is_some(), |d| {
                        d.child(divider()).child(action_hint(t.act_new_window, vec![div().child(SHIFT_KEY).into_any_element(), enter_key(p)], false, p))
                    })
                    .when_some(row.secondary.as_ref(), |d, (verb, _)| {
                        d.child(divider()).child(action_hint(verb.label(t), vec![div().child(SECONDARY_KEY).into_any_element(), enter_key(p)], false, p))
                    })
            })
            .into_any_element()
    }
}

impl Render for Search {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.fit(cx);
        let p = palette(self.dark);
        let asking = self.ask.as_ref().map(|a| a.running());
        let leading = match asking {
            Some(true) => Icon::new(LucideIcon::LoaderCircle).size(px(20.)).color(p.accent).spin().into_any_element(),
            Some(false) => glyph("sparkles", 20., p.accent_text).into_any_element(),
            None if self.searching => Icon::new(LucideIcon::LoaderCircle).size(px(20.)).color(p.accent).spin().into_any_element(),
            None => glyph("search", 20., p.subtle).into_any_element(),
        };
        let search_row = div()
            .h(px(INPUT_HEIGHT))
            .flex_none()
            .pl(px(PAD + 2. + 12. + 8.))
            .pr(px(16.))
            .flex()
            .items_center()
            .gap(px(12.))
            .child(leading)
            .child(input(&self.input).flex_1().bg(gpui::transparent_black()).border_0().shadow(Vec::new()).text_color(p.text));

        let height = self.list_height();
        let visible: Vec<Item> = self.list.visible(height).to_vec();
        let items: Vec<AnyElement> = visible
            .iter()
            .map(|item| match *item {
                Item::Title(section) => self.title(section, &p),
                Item::Row(i) => self.row(i, &self.rows[i], &p, cx),
            })
            .collect();
        let empty = self.empty.as_ref().filter(|_| self.shows_empty()).map(|e| self.empty_state(e, &p));
        let list = div()
            .h(px(self.list_area()))
            .flex_none()
            .px(px(PAD + 2.))
            .flex()
            .flex_col()
            .overflow_hidden()
            .when_some(self.notice.as_deref(), |d, notice| d.child(self.notice_banner(notice, &p)))
            .children(items)
            .children(empty);

        let (list, footer) = if self.ask.is_some() { (self.ask_body(LIST_HEIGHT, &p, cx), self.ask_footer(&p)) } else { (list.into_any_element(), self.footer(&p)) };
        let panel = div()
            .key_context(CONTEXT)
            .on_action(cx.listener(Self::select_next))
            .on_action(cx.listener(Self::select_prev))
            .on_action(cx.listener(Self::page_down))
            .on_action(cx.listener(Self::page_up))
            .on_action(cx.listener(Self::run_secondary))
            .on_action(cx.listener(Self::run_new_window))
            .on_action(cx.listener(Self::menu_for_selected))
            .on_action(cx.listener(Self::dismiss))
            .on_action(cx.listener(Self::ask_ai))
            .size_full()
            .flex()
            .flex_col()
            .bg(p.panel)
            // The OS rounds the window; a capture draws its corners.
            .rounded(px(self.corner()))
            .text_color(p.text)
            .font_family(super::theme::FONT)
            .child(search_row)
            .child(div().h(px(1.)).flex_none().bg(p.divider))
            .child(div().h(px(PAD)).flex_none())
            .child(list)
            .child(div().h(px(PAD)).flex_none())
            .child(footer);

        // The menu is outside the box's keys, so its own (the arrows, Enter, Esc) reach it.
        let menu = self.menu_element(cx);
        let animate = !cx.reduce_motion();
        #[cfg(captures)]
        let animate = animate && self.backdrop.is_none();
        let panel: AnyElement = if !animate {
            panel.into_any_element()
        } else if self.closing {
            panel
                .with_animation(("closing", self.opened), Animation::new(super::CLOSING).with_easing(ease_out_quint()), |el, t| el.opacity(1. - t))
                .into_any_element()
        } else {
            // A short rise into place as it fades in.
            panel
                .relative()
                .with_animation(("opening", self.opened), Animation::new(super::OPENING).with_easing(ease_out_quint()), |el, t| el.opacity(t).top(px(6. * (1. - t))))
                .into_any_element()
        };
        // A capture: the box on a desktop, rounded, with the edge and shadow the OS gives it.
        #[cfg(captures)]
        if let Some(backdrop) = self.backdrop.clone() {
            use super::capture::{FRAME, RADIUS};
            let edge = if self.dark { alpha(0xffffff, 0.12) } else { alpha(0x000000, 0.16) };
            return div()
                .size_full()
                .relative()
                .child(gpui::img(backdrop).absolute().top_0().left_0().size_full())
                .child(
                    div()
                        .absolute()
                        .top(px(FRAME))
                        .left(px(FRAME))
                        .w(px(WIDTH))
                        .h(px(self.box_height()))
                        .rounded(px(RADIUS))
                        .border_1()
                        .border_color(edge)
                        .shadow_lg()
                        .child(panel),
                )
                .child(menu)
                .into_any_element();
        }
        div().size_full().relative().child(panel).child(menu).into_any_element()
    }
}
