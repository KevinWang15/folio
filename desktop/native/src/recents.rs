//! The search box's recents: the rows last opened from it, the most recent first, five at most
//! (the least recently used one goes). Kept in `recents.json` beside the token, with whose they
//! are: someone else signing in starts with none. Only what a search found is kept, not the app's
//! own rows (Folio's places, Ask AI, signing in).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::results::{Glyph, Row, Section, Target, Verb, plain};

pub const MAX: usize = 5;

/// A row as it is kept: what it showed and where it leads, without a search's highlights.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Kept {
    key: String,
    glyph: Glyph,
    title: String,
    subtitle: String,
    badge: Option<String>,
    primary: (Verb, Target),
    secondary: Option<(Verb, Target)>,
}

#[derive(Default, Serialize, Deserialize)]
struct File {
    username: String,
    rows: Vec<Kept>,
}

pub struct Recents {
    path: PathBuf,
    username: Option<String>,
    rows: Vec<Kept>,
}

impl Recents {
    /// `username`'s recents, as kept in `path`: none for anyone else's.
    pub fn load(path: PathBuf, username: Option<&str>) -> Self {
        let file: File = std::fs::read_to_string(&path).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        let rows = if username == Some(file.username.as_str()) { file.rows } else { Vec::new() };
        Recents { path, username: username.map(str::to_string), rows }
    }

    /// The rows, the most recent first, in the Recent section.
    pub fn rows(&self) -> Vec<Row> {
        self.rows.iter().map(Kept::row).collect()
    }

    /// Whoever is signed in now; someone else (or nobody) has none of these.
    pub fn signed_in(&mut self, username: Option<&str>) {
        if self.username.as_deref() != username {
            self.username = username.map(str::to_string);
            self.rows.clear();
            self.save();
        }
    }

    /// `row` was opened: it goes first.
    pub fn used(&mut self, row: &Row) {
        if self.username.is_none() || !kept(row) {
            return;
        }
        touch(&mut self.rows, Kept::of(row));
        self.save();
    }

    fn save(&self) {
        let file = File { username: self.username.clone().unwrap_or_default(), rows: self.rows.clone() };
        if let Err(e) = write(&self.path, &file) {
            log::info!("keeping the recents: {e:#}");
        }
    }
}

fn write(path: &Path, file: &File) -> anyhow::Result<()> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string(file)?)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// Whether a row is one to keep: what a search found (or a recent one again), not the app's own.
fn kept(row: &Row) -> bool {
    !matches!(row.section, Section::Account | Section::Folio | Section::Ask)
}

/// Least recently used: `row` goes first (from wherever it was), and the list keeps `MAX`.
fn touch(rows: &mut Vec<Kept>, row: Kept) {
    rows.retain(|r| r.key != row.key);
    rows.insert(0, row);
    rows.truncate(MAX);
}

impl Kept {
    fn of(row: &Row) -> Kept {
        let text = |runs: &[crate::folio::Run]| runs.iter().map(|r| r.text.as_str()).collect::<String>();
        Kept {
            key: row.key.clone(),
            glyph: row.glyph.clone(),
            title: text(&row.title),
            subtitle: text(&row.subtitle),
            badge: row.badge.clone(),
            primary: row.primary.clone(),
            secondary: row.secondary.clone(),
        }
    }

    fn row(&self) -> Row {
        Row {
            key: self.key.clone(),
            section: Section::Recent,
            glyph: self.glyph.clone(),
            title: plain(&self.title),
            subtitle: plain(&self.subtitle),
            badge: self.badge.clone(),
            primary: self.primary.clone(),
            secondary: self.secondary.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folio::Run;

    fn row(key: &str, section: Section) -> Row {
        Row {
            key: key.into(),
            section,
            glyph: Glyph::Document,
            title: vec![Run { text: "Road".into(), matched: true }, Run { text: "map".into(), matched: false }],
            subtitle: Vec::new(),
            badge: None,
            primary: (Verb::Open, Target::Page(format!("/docs/{key}"))),
            secondary: None,
        }
    }

    fn keys(recents: &Recents) -> Vec<String> {
        recents.rows().into_iter().map(|r| r.key).collect()
    }

    fn file(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("folio-recents-{}-{name}.json", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    #[test]
    fn the_most_recent_comes_first_and_the_least_recent_goes() {
        let mut recents = Recents::load(file("lru"), Some("ada"));
        for key in ["a", "b", "c", "d", "e", "f"] {
            recents.used(&row(key, Section::Pages));
        }
        assert_eq!(keys(&recents), ["f", "e", "d", "c", "b"]);
        // Used again, from the recents themselves: first, not twice.
        recents.used(&recents.rows()[3].clone());
        assert_eq!(keys(&recents), ["c", "f", "e", "d", "b"]);
        // Kept as it showed, without the search's highlights.
        assert_eq!(recents.rows()[0].title, plain("Roadmap"));
        assert_eq!(recents.rows()[0].section, Section::Recent);
    }

    #[test]
    fn the_apps_own_rows_are_not_kept() {
        let mut recents = Recents::load(file("own"), Some("ada"));
        recents.used(&row("app:home", Section::Folio));
        recents.used(&row("sign-in", Section::Account));
        assert!(recents.rows().is_empty());
    }

    #[test]
    fn they_are_kept_for_whoever_signed_in() {
        let path = file("who");
        let mut recents = Recents::load(path.clone(), Some("ada"));
        recents.used(&row("a", Section::Pages));
        assert_eq!(keys(&Recents::load(path.clone(), Some("ada"))), ["a"]);
        assert!(Recents::load(path.clone(), Some("someone")).rows().is_empty());
        // Signed out: none, and none to use.
        recents.signed_in(None);
        recents.used(&row("b", Section::Pages));
        assert!(recents.rows().is_empty());
        assert!(Recents::load(path, Some("ada")).rows().is_empty());
    }
}
