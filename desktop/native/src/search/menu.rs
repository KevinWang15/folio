//! The box's context menu: a right-click on a row (a result, a Recent one, one of Folio's places)
//! or an Ask AI card, or the menu key or Shift+F10 on the selected row. It offers what that opens
//! (results.rs `choices`): Open, Open in New Window, Open in Browser and Copy Link. It is the
//! fork's `PopupMenu` (gpui::components): the arrow keys move through it, Enter or Space picks,
//! and Esc, Tab or a click elsewhere closes it, giving the keyboard back to the search field.

use gpui::components::{MenuEntry, popup_menu};
use gpui::icons::LucideIcon;
use gpui::{AnyElement, ClipboardItem, Context, IntoElement, Pixels, Point, Window, point, px};

use super::{INPUT_HEIGHT, KEY_JOIN, NOTICE_HEIGHT, OpenMenu, PAD, SECONDARY_KEY, SHIFT_KEY, Search};
use crate::list;
use crate::results::{Choice, Row, Target, choices};

/// An open menu: where, and about what.
pub struct Menu {
    pub position: Point<Pixels>,
    pub about: About,
}

/// What a menu is about.
#[derive(Clone, Debug)]
pub struct About {
    /// The row it's for, kept in Recent when it's opened from the menu; none for a card.
    pub row: Option<Row>,
    /// Its page of Folio's, if it is one.
    pub page: Option<String>,
    /// Its address, for Open in Browser and Copy Link.
    pub link: String,
}

impl About {
    fn row(row: &Row, base: &str) -> Option<About> {
        Some(About { row: Some(row.clone()), page: row.page().map(str::to_string), link: row.link(base)? })
    }

    /// An Ask AI card's, or a link's, opening `target`.
    pub fn target(target: &Target, base: &str) -> Option<About> {
        let page = match target {
            Target::Page(path) => Some(path.clone()),
            _ => None,
        };
        Some(About { row: None, page, link: crate::results::link(base, target)? })
    }
}

impl Search {
    pub(super) fn open_menu(&mut self, position: Point<Pixels>, about: About, cx: &mut Context<Self>) {
        self.menu = Some(Menu { position, about });
        cx.notify();
        self.paint_soon(cx);
    }

    /// A right-click on row `index`: it is selected, and its menu opens at the pointer.
    pub(super) fn menu_for_row(&mut self, index: usize, position: Point<Pixels>, cx: &mut Context<Self>) {
        let Some(about) = self.rows.get(index).and_then(|row| About::row(row, &self.folio.base())) else { return };
        self.selected = index;
        self.open_menu(position, about, cx);
    }

    /// The menu key or Shift+F10: the selected row's menu, under its title.
    pub(super) fn menu_for_selected(&mut self, _: &OpenMenu, _: &mut Window, cx: &mut Context<Self>) {
        self.open_menu_at_selected(cx);
    }

    pub(super) fn open_menu_at_selected(&mut self, cx: &mut Context<Self>) {
        if self.ask.is_some() {
            return;
        }
        let height = self.list_height();
        let (Some(row), Some(offset)) = (self.rows.get(self.selected), self.list.offset(self.selected, height)) else { return };
        let Some(about) = About::row(row, &self.folio.base()) else { return };
        let notice = if self.notice.is_some() { NOTICE_HEIGHT } else { 0. };
        // Just under the row, its items' text under the row's (the list's padding, the row's, its
        // tile, less the menu's own padding).
        let top = INPUT_HEIGHT + 1. + PAD + notice + offset + list::ROW_HEIGHT + 2.;
        let origin = self.origin();
        self.open_menu(point(px(origin + PAD + 12. + 36. + 12. - 14.), px(origin + top)), about, cx);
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

    /// The menu, or nothing while it's closed (drawn either way, so it gives focus back when it closes).
    pub(super) fn menu_element(&self, cx: &mut Context<Self>) -> AnyElement {
        let t = self.lang.t();
        let offered = self.menu.as_ref().map(|m| choices(m.about.page.is_some())).unwrap_or_default();
        let entries = offered.into_iter().map(|choice| {
            let (label, icon, keys) = match choice {
                Choice::Open => (t.menu_open, LucideIcon::ArrowUpRight, Some("↵".to_string())),
                Choice::OpenInNewWindow => (t.menu_open_new_window, LucideIcon::AppWindow, Some(format!("{SHIFT_KEY}{KEY_JOIN}↵"))),
                Choice::OpenInBrowser => (t.menu_open_in_browser, LucideIcon::Globe, Some(format!("{SECONDARY_KEY}{KEY_JOIN}↵"))),
                Choice::CopyLink => (t.menu_copy_link, LucideIcon::Link, None),
            };
            let entry = MenuEntry::item_with_icon(label, icon, cx.listener(move |this, _, _, cx| this.choose(choice, cx)));
            match keys {
                Some(keys) => entry.with_shortcut(keys),
                None => entry,
            }
        });
        popup_menu("box-menu", self.menu.as_ref().map(|m| m.position))
            .entries(entries)
            .min_width(px(230.))
            .on_close(cx.listener(|this, _, _, cx| {
                if this.menu.take().is_some() {
                    cx.notify();
                }
            }))
            .into_any_element()
    }
}
