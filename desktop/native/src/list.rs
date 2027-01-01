//! The search box's list: its rows in titled sections (results.rs gives each row its section), and
//! which part of it is in view. Pure, so the scrolling is tested here; the window only draws what
//! [`List::visible`] gives it.

use crate::i18n::Lang;
use crate::results::{Row, Section};

/// A section's title above its first row, or a row (an index into the rows).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Item {
    Title(Section),
    Row(usize),
}

pub const TITLE_HEIGHT: f32 = 32.;
pub const ROW_HEIGHT: f32 = 56.;

impl Item {
    pub fn height(self) -> f32 {
        match self {
            Item::Title(_) => TITLE_HEIGHT,
            Item::Row(_) => ROW_HEIGHT,
        }
    }
}

/// Rows grouped by section, in the order each section first comes (so the best match stays at the
/// top), keeping their order within it. Folio's places and asking AI come last, but connecting or
/// signing in comes first.
pub fn grouped(rows: Vec<Row>) -> Vec<Row> {
    let rank = |s: Section| match s {
        Section::Account => 0,
        Section::Folio | Section::Ask => 2,
        _ => 1,
    };
    let mut order: Vec<Section> = Vec::new();
    for row in &rows {
        if !order.contains(&row.section) {
            order.push(row.section);
        }
    }
    order.sort_by_key(|s| rank(*s));
    let mut grouped = Vec::with_capacity(rows.len());
    for section in order {
        grouped.extend(rows.iter().filter(|r| r.section == section).cloned());
    }
    grouped
}

#[derive(Debug, Default)]
pub struct List {
    pub items: Vec<Item>,
    /// The first item in view.
    pub top: usize,
}

impl List {
    /// The list for `rows` (already grouped), a title above each section's first row (none for a
    /// sign-in on its own).
    pub fn new(rows: &[Row], lang: Lang) -> List {
        let mut items = Vec::with_capacity(rows.len() + 4);
        let mut last = None;
        for (i, row) in rows.iter().enumerate() {
            if last != Some(row.section) && row.section.title(lang).is_some() {
                items.push(Item::Title(row.section));
            }
            last = Some(row.section);
            items.push(Item::Row(i));
        }
        List { items, top: 0 }
    }

    fn position(&self, row: usize) -> Option<usize> {
        self.items.iter().position(|item| *item == Item::Row(row))
    }

    /// Scrolls the least that shows `row` whole in `height`, with its section's title when it's the
    /// section's first row.
    pub fn reveal(&mut self, row: usize, height: f32) {
        let Some(at) = self.position(row) else { return };
        let first = if at > 0 && matches!(self.items[at - 1], Item::Title(_)) { at - 1 } else { at };
        if first < self.top {
            self.top = first;
            return;
        }
        while self.top < at && self.items[self.top..=at].iter().map(|i| i.height()).sum::<f32>() > height {
            self.top += 1;
        }
    }

    /// The items in view from the top, as many as fit in `height` whole; a section's title only
    /// with its first row.
    pub fn visible(&self, height: f32) -> &[Item] {
        let mut used = 0.;
        let mut end = self.top;
        while end < self.items.len() && used + self.items[end].height() <= height + 0.5 {
            used += self.items[end].height();
            end += 1;
        }
        if end > self.top && matches!(self.items[end - 1], Item::Title(_)) {
            end -= 1;
        }
        &self.items[self.top..end]
    }

    /// How far down the list's view `row` starts, if it is in view: where a menu for it opens.
    pub fn offset(&self, row: usize, height: f32) -> Option<f32> {
        let visible = self.visible(height);
        let at = visible.iter().position(|item| *item == Item::Row(row))?;
        Some(visible[..at].iter().map(|i| i.height()).sum())
    }

    /// The height of the items in view.
    pub fn used(&self, height: f32) -> f32 {
        self.visible(height).iter().map(|i| i.height()).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::results::{Glyph, Target, Verb};

    fn row(key: &str, section: Section) -> Row {
        Row {
            key: key.into(),
            section,
            glyph: Glyph::Document,
            title: Vec::new(),
            subtitle: Vec::new(),
            badge: None,
            primary: (Verb::Open, Target::Retry),
            secondary: None,
        }
    }

    fn keys(rows: &[Row]) -> Vec<&str> {
        rows.iter().map(|r| r.key.as_str()).collect()
    }

    #[test]
    fn rows_group_by_section_in_the_order_sections_first_come() {
        let rows = grouped(vec![
            row("space", Section::Spaces),
            row("ask", Section::Ask),
            row("roadmap", Section::Pages),
            row("sign-in", Section::Account),
            row("space2", Section::Spaces),
            row("notes", Section::Pages),
        ]);
        assert_eq!(keys(&rows), ["sign-in", "space", "space2", "roadmap", "notes", "ask"]);
        let list = List::new(&rows, Lang::En);
        assert_eq!(list.items[..3], [Item::Row(0), Item::Title(Section::Spaces), Item::Row(1)]);
    }

    #[test]
    fn scrolling_shows_the_selected_row_whole_with_its_title() {
        let rows = grouped((0..6).map(|i| row(&format!("d{i}"), Section::Pages)).chain((0..6).map(|i| row(&format!("s{i}"), Section::Spaces))).collect());
        let mut list = List::new(&rows, Lang::En);
        let height = TITLE_HEIGHT + 4. * ROW_HEIGHT;
        assert_eq!(list.visible(height).len(), 5);
        assert_eq!(list.offset(0, height), Some(TITLE_HEIGHT));
        assert_eq!(list.offset(2, height), Some(TITLE_HEIGHT + 2. * ROW_HEIGHT));
        assert_eq!(list.offset(5, height), None);
        list.reveal(5, height);
        assert_eq!(list.visible(height).last(), Some(&Item::Row(5)));
        // The next section's first row: its title comes into view with it.
        list.reveal(6, height);
        let shown = list.visible(height);
        assert_eq!(shown[shown.len() - 2..], [Item::Title(Section::Spaces), Item::Row(6)]);
        // Back up to the first row: the list's own title shows again.
        list.reveal(0, height);
        assert_eq!(list.top, 0);
        assert_eq!(list.visible(height)[0], Item::Title(Section::Pages));
    }
}
