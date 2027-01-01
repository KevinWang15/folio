//! The box's context menu: a right-click on a row (a result, a Recent one, one of Folio's places)
//! or an Ask AI card opens it with its corner at the pointer; the menu key or Shift+F10 opens the
//! selected row's under the row. It offers what that opens (results.rs `choices`): Open, Open in
//! New Window, Open in Browser and Copy Link, each with the box's keys for it as keycaps.
//!
//! It is drawn with the box's own list styles, over the box and kept inside it. The keyboard
//! stays in the search field: while the menu is open, the arrows move through it, Enter picks,
//! Shift+Enter and Ctrl+Enter (⌘↵) do what they say, and Esc, Tab, typing or a click elsewhere
//! close it.

use gpui::{
    AnyElement, ClipboardItem, Context, FontWeight, InteractiveElement, IntoElement, ParentElement, Pixels, Point, StatefulInteractiveElement, Styled,
    Window, anchored, deferred, div, point, prelude::FluentBuilder, px,
};

use super::view::{Palette, enter_key, glyph, glyph_name, key_cap, palette};
use super::{INPUT_HEIGHT, NOTICE_HEIGHT, OpenMenu, PAD, SECONDARY_KEY, SHIFT_KEY, Search};
use crate::list;
use crate::results::{Choice, Glyph, Row, Target, choices};

/// The menu's width, and its items' height, on the box's 8 px grid.
const WIDTH: f32 = 296.;
const ITEM_HEIGHT: f32 = 32.;

/// An open menu: where, about what, and which item the keyboard is on.
pub struct Menu {
    pub position: Point<Pixels>,
    pub about: About,
    pub active: usize,
}

/// What a menu is about.
#[derive(Clone, Debug)]
pub struct About {
    /// The row it's for, kept in Recent when it's opened from the menu; none for a card.
    pub row: Option<Row>,
    /// Its icon, beside Open.
    pub glyph: Glyph,
    /// Its page of Folio's, if it is one.
    pub page: Option<String>,
    /// Its address, for Open in Browser and Copy Link.
    pub link: String,
}

impl About {
    fn row(row: &Row, base: &str) -> Option<About> {
        Some(About { row: Some(row.clone()), glyph: row.glyph.clone(), page: row.page().map(str::to_string), link: row.link(base)? })
    }

    /// An Ask AI card's, or a link's, opening `target`.
    pub fn target(target: &Target, glyph: Glyph, base: &str) -> Option<About> {
        let page = match target {
            Target::Page(path) => Some(path.clone()),
            _ => None,
        };
        Some(About { row: None, glyph, page, link: crate::results::link(base, target)? })
    }
}

impl Menu {
    fn choices(&self) -> Vec<Choice> {
        choices(self.about.page.is_some())
    }
}

impl Search {
    pub(super) fn open_menu(&mut self, position: Point<Pixels>, about: About, cx: &mut Context<Self>) {
        self.menu = Some(Menu { position, about, active: 0 });
        cx.notify();
        self.paint_soon(cx);
    }

    pub(super) fn close_menu(&mut self, cx: &mut Context<Self>) {
        if self.menu.take().is_some() {
            cx.notify();
            self.paint_soon(cx);
        }
    }

    /// A right-click on row `index`: it is selected, and its menu opens at the pointer.
    pub(super) fn menu_for_row(&mut self, index: usize, position: Point<Pixels>, cx: &mut Context<Self>) {
        let Some(about) = self.rows.get(index).and_then(|row| About::row(row, &self.folio.base())) else { return };
        self.selected = index;
        self.open_menu(position, about, cx);
    }

    /// The menu key or Shift+F10: the selected row's menu, under it (again: closes it).
    pub(super) fn menu_for_selected(&mut self, _: &OpenMenu, _: &mut Window, cx: &mut Context<Self>) {
        if self.menu.is_some() {
            self.close_menu(cx);
        } else {
            self.open_menu_at_selected(cx);
        }
    }

    pub(super) fn open_menu_at_selected(&mut self, cx: &mut Context<Self>) {
        if self.ask.is_some() {
            return;
        }
        let height = self.list_height();
        let (Some(row), Some(offset)) = (self.rows.get(self.selected), self.list.offset(self.selected, height)) else { return };
        let Some(about) = About::row(row, &self.folio.base()) else { return };
        let notice = if self.notice.is_some() { NOTICE_HEIGHT } else { 0. };
        // Under the row, its items' text under the row's: the list's padding, the row's and its
        // tile's, less the menu's own padding and an item's.
        let top = INPUT_HEIGHT + 1. + PAD + notice + offset + list::ROW_HEIGHT + 4.;
        let left = PAD + 2. + 12. + 36. + 12. - PAD - 8. - 16. - 10.;
        let origin = self.origin();
        self.open_menu(point(px(origin + left), px(origin + top)), about, cx);
    }

    /// The arrows, while the menu is open: the next or previous item, round the end.
    pub(super) fn menu_move(&mut self, by: isize, cx: &mut Context<Self>) -> bool {
        let Some(menu) = self.menu.as_mut() else { return false };
        let count = menu.choices().len() as isize;
        menu.active = (menu.active as isize + by).rem_euclid(count) as usize;
        cx.notify();
        self.paint_soon(cx);
        true
    }

    /// Enter, while the menu is open: its item the keyboard is on.
    pub(super) fn menu_pick(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(choice) = self.menu.as_ref().and_then(|m| m.choices().get(m.active).copied()) else { return false };
        self.choose(choice, cx);
        true
    }

    /// Shift+Enter or Ctrl+Enter, while the menu is open: that item, if it offers it.
    pub(super) fn menu_key(&mut self, choice: Choice, cx: &mut Context<Self>) -> bool {
        let Some(menu) = &self.menu else { return false };
        if menu.choices().contains(&choice) {
            self.choose(choice, cx);
        } else {
            self.close_menu(cx);
        }
        true
    }

    fn choose(&mut self, choice: Choice, cx: &mut Context<Self>) {
        let Some(Menu { about, .. }) = self.menu.take() else { return };
        if choice != Choice::CopyLink
            && let Some(row) = &about.row
        {
            self.recents.used(row);
        }
        match (choice, about.page) {
            (Choice::Open, Some(page)) => self.open_page(page, false, cx),
            (Choice::OpenInNewWindow, Some(page)) => self.open_page(page, true, cx),
            (Choice::Open | Choice::OpenInNewWindow | Choice::OpenInBrowser, _) => self.open_target(Target::External(about.link), cx),
            (Choice::CopyLink, _) => {
                cx.write_to_clipboard(ClipboardItem::new_string(about.link));
                self.flash(self.lang.t().link_copied, cx);
            }
        }
    }

    /// The menu, over the box, or nothing while it's closed.
    pub(super) fn menu_element(&self, cx: &mut Context<Self>) -> AnyElement {
        let Some(menu) = &self.menu else { return div().into_any_element() };
        let p = palette(self.dark);
        let t = self.lang.t();
        let keys = |modifier: Option<&str>| -> Vec<AnyElement> {
            modifier.map(|m| key_cap(div().child(m.to_string()).into_any_element(), &p)).into_iter().chain([key_cap(enter_key(&p), &p)]).collect()
        };
        let items: Vec<AnyElement> = menu
            .choices()
            .into_iter()
            .enumerate()
            .map(|(i, choice)| {
                let (label, icon, shortcut) = match choice {
                    Choice::Open => (t.menu_open, glyph_name(&menu.about.glyph), Some(keys(None))),
                    Choice::OpenInNewWindow => (t.menu_open_new_window, "windowRestore", Some(keys(Some(SHIFT_KEY)))),
                    Choice::OpenInBrowser => (t.menu_open_in_browser, "globe", Some(keys(Some(SECONDARY_KEY)))),
                    Choice::CopyLink => (t.menu_copy_link, "link", None),
                };
                item(i, i == menu.active, label, icon, shortcut, &p)
                    .on_mouse_move(cx.listener(move |this, _, _, cx| {
                        if let Some(menu) = this.menu.as_mut()
                            && menu.active != i
                        {
                            menu.active = i;
                            cx.notify();
                        }
                    }))
                    .on_click(cx.listener(move |this, _, _, cx| this.choose(choice, cx)))
                    .into_any_element()
            })
            .collect();
        let panel = div()
            .id("box-menu")
            .occlude()
            .w(px(WIDTH))
            .p(px(PAD))
            .flex()
            .flex_col()
            .gap(px(2.))
            .rounded(px(10.))
            .bg(p.menu)
            .border_1()
            .border_color(p.menu_edge)
            .shadow_lg()
            .font_family(super::theme::FONT)
            .on_mouse_down_out(cx.listener(|this, _, _, cx| this.close_menu(cx)))
            .children(items);
        // Its corner where it opens, moved in to stay inside the box.
        deferred(anchored().position(menu.position).snap_to_window_with_margin(px(PAD)).child(panel)).priority(1).into_any_element()
    }
}

/// One of the menu's items: its icon, its name, and its keys in a column at the right.
fn item(i: usize, active: bool, label: &'static str, icon: &'static str, keys: Option<Vec<AnyElement>>, p: &Palette) -> gpui::Stateful<gpui::Div> {
    div()
        .id(("menu-item", i))
        .h(px(ITEM_HEIGHT))
        .px(px(8.))
        .flex()
        .items_center()
        .gap(px(10.))
        .rounded(px(6.))
        .cursor_pointer()
        .when(active, |d| d.bg(p.selected))
        .child(glyph(icon, 16., if active { p.text } else { p.muted }))
        .child(div().flex_1().min_w_0().truncate().text_size(px(13.5)).font_weight(FontWeight::NORMAL).text_color(p.text).child(label))
        .child(div().flex_none().w(px(64.)).flex().justify_end().items_center().gap(px(3.)).children(keys.unwrap_or_default()))
}
