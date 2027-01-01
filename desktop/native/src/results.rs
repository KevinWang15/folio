//! What the search box lists: search hits, the rows last opened (recents.rs) and Folio's places,
//! as rows to draw and targets to open. Pure, so the whole mapping is tested here; the window only
//! draws rows.
//!
//! A hit opens where Folio's global search opens it (frontend/search/GlobalSearchDialog.tsx, the
//! hit's `url`): a document, a space, a document at a comment, an organization. Enter opens it in
//! the app window; Ctrl+Enter (⌘↵ on macOS) in the default browser.

use serde::{Deserialize, Serialize};

use crate::folio::{Highlighted, HitKind, Run, SearchHit};
use crate::i18n::{Lang, Strings, fill};

/// Where a row leads.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Target {
    /// A page of Folio's (a path, with its query), shown in the app window.
    Page(String),
    /// Anywhere else, in the default browser.
    External(String),
    /// Sign in (in the app window; its Connect page first while there's no server).
    SignIn,
    /// Ask AI, here in the box, what's typed.
    Ask,
    /// Search again (after Folio couldn't be reached).
    Retry,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Verb {
    Open,
    OpenInBrowser,
    SignIn,
    Connect,
    Retry,
    Ask,
}

impl Verb {
    pub fn label(self, t: &Strings) -> &'static str {
        match self {
            Verb::Open => t.act_open,
            Verb::OpenInBrowser => t.act_open_in_browser,
            Verb::SignIn => t.act_sign_in,
            Verb::Connect => t.act_connect,
            Verb::Retry => t.act_retry,
            Verb::Ask => t.act_ask,
        }
    }
}

/// The picture at the start of a row.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Glyph {
    Document,
    Space,
    Comment,
    Org,
    Home,
    Favorites,
    Bell { unread: bool },
    Ask,
    SignIn,
    Connect,
    Retry,
}

/// The part of the list a row is in: its title says what the rows are, so they don't each say it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Section {
    /// Connecting or signing in: first, with no title.
    Account,
    /// Before anything is typed: the rows last opened from the box (recents.rs).
    Recent,
    Pages,
    Spaces,
    Comments,
    Orgs,
    /// Folio's places before anything is typed: last.
    Folio,
    /// Asking AI what's typed: last, with no title.
    Ask,
}

impl Section {
    pub fn title(self, lang: Lang) -> Option<&'static str> {
        let t = lang.t();
        Some(match self {
            Section::Account | Section::Ask => return None,
            Section::Recent => t.section_recent,
            Section::Pages => t.section_pages,
            Section::Spaces => t.section_spaces,
            Section::Comments => t.section_comments,
            Section::Orgs => t.section_orgs,
            Section::Folio => "Folio",
        })
    }
}

/// What the list's empty space says, when there is some.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Empty {
    /// A search found nothing.
    NothingFound(String),
    /// Folio didn't answer.
    Offline,
    /// Signed out: public pages only, and no recents.
    SignedOut,
    /// No server chosen yet.
    Unconnected,
}

impl Empty {
    /// Its title and hint.
    pub fn text(&self, lang: Lang) -> (String, &'static str) {
        let t = lang.t();
        match self {
            Empty::NothingFound(q) => (fill(t.empty_nothing_found, q), t.empty_nothing_found_hint),
            Empty::Offline => (t.empty_offline.into(), t.empty_offline_hint),
            Empty::SignedOut => (t.empty_signed_out.into(), t.empty_signed_out_hint),
            Empty::Unconnected => (t.empty_unconnected.into(), t.empty_unconnected_hint),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Row {
    /// Stable across searches, to keep the selection on the same row.
    pub key: String,
    pub section: Section,
    pub glyph: Glyph,
    pub title: Highlighted,
    pub subtitle: Highlighted,
    /// A word at the row's end: the space a document or comment is in.
    pub badge: Option<String>,
    pub primary: (Verb, Target),
    pub secondary: Option<(Verb, Target)>,
}

impl Row {
    /// The page of Folio's it opens, if it opens one: what a new window can show.
    pub fn page(&self) -> Option<&str> {
        match &self.primary.1 {
            Target::Page(path) => Some(path),
            _ => None,
        }
    }

    /// Its address, for Copy Link and Open in Browser: its page on the server at `base`, or where
    /// it leads in the browser. None for the app's own actions (signing in, Ask AI, trying again).
    pub fn link(&self, base: &str) -> Option<String> {
        link(base, &self.primary.1)
    }
}

/// What the box's context menu offers for something that opens (a row, an Ask AI card).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    Open,
    OpenInNewWindow,
    OpenInBrowser,
    CopyLink,
}

/// The menu for something that opens a page of Folio's (`page`), or an address in the browser.
pub fn choices(page: bool) -> Vec<Choice> {
    if page { vec![Choice::Open, Choice::OpenInNewWindow, Choice::OpenInBrowser, Choice::CopyLink] } else { vec![Choice::OpenInBrowser, Choice::CopyLink] }
}

/// The address `target` stands for, as [`Row::link`] says.
pub fn link(base: &str, target: &Target) -> Option<String> {
    match target {
        Target::Page(path) if !base.is_empty() => Some(format!("{base}{path}")),
        Target::External(url) => Some(url.clone()),
        _ => None,
    }
}

pub fn plain(text: impl Into<String>) -> Highlighted {
    let text = text.into();
    if text.is_empty() { Vec::new() } else { vec![Run { text, matched: false }] }
}

/// Runs on one line, empty ones dropped.
fn one_line(runs: &Highlighted) -> Highlighted {
    runs.iter()
        .filter_map(|r| {
            let text: String = r.text.chars().map(|c| if c == '\n' || c == '\r' { ' ' } else { c }).collect();
            (!text.is_empty()).then_some(Run { text, matched: r.matched })
        })
        .collect()
}

fn or_plain(runs: &Highlighted, text: &str) -> Highlighted {
    if runs.is_empty() { plain(text) } else { one_line(runs) }
}

// --- Folio's paths ------------------------------------------------------------------------------

/// Folio's paths under its base path (shared/sitePaths.ts, as `npm run desktop:export` wrote
/// them): the first segments of its pages, and of what it serves that isn't a page (the API, its
/// files). Anything else on its host is another site's.
struct SitePaths {
    pages: Vec<String>,
    files: Vec<String>,
}

fn site_paths() -> &'static SitePaths {
    static PATHS: std::sync::OnceLock<SitePaths> = std::sync::OnceLock::new();
    PATHS.get_or_init(|| {
        let file: serde_json::Value = serde_json::from_str(include_str!("site-paths.json")).expect("site-paths.json is Folio's paths");
        let list = |key: &str| file[key].as_array().into_iter().flatten().filter_map(|s| s.as_str().map(str::to_string)).collect();
        SitePaths { pages: list("pages"), files: list("files") }
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PathKind {
    Page,
    File,
}

/// What `path` (under the base path, with or without its query) is of Folio's, as
/// shared/sitePaths.ts `folioPathKind` says: a page, a file, or None when it isn't Folio's.
/// Under a page's segment, a last segment with a dot is a file.
pub fn path_kind(path: &str) -> Option<PathKind> {
    if !path.starts_with('/') || path.starts_with("//") || path.contains('\\') {
        return None;
    }
    let path = path.split(['?', '#']).next().unwrap_or("");
    let segments: Vec<&str> = path.split('/').skip(1).collect();
    let first = segments.first().copied().unwrap_or("");
    let paths = site_paths();
    if first.is_empty() {
        return (segments.len() <= 1).then_some(PathKind::Page);
    }
    if paths.files.iter().any(|s| s == first) {
        return Some(PathKind::File);
    }
    if !paths.pages.iter().any(|s| s == first) {
        return None;
    }
    Some(if segments.last().is_some_and(|s| s.contains('.')) { PathKind::File } else { PathKind::Page })
}

/// Whether `path` is one of Folio's pages: the window opens these; the browser everything else.
pub fn is_app_page(path: &str) -> bool {
    path_kind(path) == Some(PathKind::Page)
}

/// An address that is a page of Folio's at `base`, as its path: what the window opens.
pub fn page_of(base: &str, url: &str) -> Option<String> {
    let path = if url.starts_with('/') && !url.starts_with("//") {
        url.to_string()
    } else {
        let rest = url.strip_prefix(base).filter(|_| !base.is_empty())?;
        match rest.chars().next() {
            None => "/".into(),
            Some('/') => rest.to_string(),
            Some('?' | '#') => format!("/{rest}"),
            Some(_) => return None,
        }
    };
    is_app_page(&path).then_some(path)
}

/// Where a Folio path opens with Enter (the window, if it's a page) and with Ctrl+Enter (the browser).
fn targets(base: &str, path: &str) -> ((Verb, Target), Option<(Verb, Target)>) {
    let browser = (Verb::OpenInBrowser, Target::External(format!("{base}{path}")));
    if is_app_page(path) { ((Verb::Open, Target::Page(path.to_string())), Some(browser)) } else { (browser, None) }
}

pub fn hit_row(base: &str, hit: &SearchHit) -> Row {
    let (primary, secondary) = targets(base, &hit.url);
    let (section, glyph) = match hit.kind {
        HitKind::Document => (Section::Pages, Glyph::Document),
        HitKind::Space => (Section::Spaces, Glyph::Space),
        HitKind::Comment => (Section::Comments, Glyph::Comment),
        HitKind::Org => (Section::Orgs, Glyph::Org),
    };
    let subtitle = match (hit.kind, &hit.org_path) {
        // An organization's snippet is its name: its place in the tree says more.
        (HitKind::Org, Some(path)) if path.len() > 1 => plain(path[..path.len() - 1].join(" / ")),
        (HitKind::Org, _) => Vec::new(),
        _ => one_line(&hit.snippet),
    };
    Row {
        key: format!("{}:{}", section_key(hit.kind), hit.id),
        section,
        glyph,
        title: or_plain(&hit.title_highlight, &hit.title),
        subtitle,
        badge: hit.space_name.clone().filter(|s| !s.is_empty() && hit.kind != HitKind::Space),
        primary,
        secondary,
    }
}

fn section_key(kind: HitKind) -> &'static str {
    match kind {
        HitKind::Document => "document",
        HitKind::Space => "space",
        HitKind::Comment => "comment",
        HitKind::Org => "org",
    }
}

/// How the app stands with Folio, for the rows that aren't results.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Standing {
    SignedIn,
    /// No token yet: a guest.
    SignedOut,
    /// The token was refused (revoked, expired).
    Lapsed,
    /// No server chosen yet.
    Unconnected,
}

fn app_row(key: &str, section: Section, glyph: Glyph, title: impl Into<String>, subtitle: impl Into<String>, primary: (Verb, Target)) -> Row {
    Row { key: format!("app:{key}"), section, glyph, title: plain(title), subtitle: plain(subtitle), badge: None, primary, secondary: None }
}

pub fn sign_in_row(lang: Lang, standing: Standing) -> Option<Row> {
    let t = lang.t();
    let (key, glyph, title, subtitle, verb) = match standing {
        Standing::SignedIn => return None,
        Standing::SignedOut => ("sign-in", Glyph::SignIn, t.row_sign_in, t.row_sign_in_sub, Verb::SignIn),
        Standing::Lapsed => ("sign-in", Glyph::SignIn, t.row_sign_in_again, t.row_sign_in_again_sub, Verb::SignIn),
        Standing::Unconnected => ("connect", Glyph::Connect, t.row_connect, t.row_connect_sub, Verb::Connect),
    };
    Some(app_row(key, Section::Account, glyph, title, subtitle, (verb, Target::SignIn)))
}

/// Folio's places before anything is typed: Home, Favorites, Notifications and Ask AI, each
/// opening its page in the window (Ctrl+Enter: in the browser).
pub fn places(lang: Lang, base: &str, standing: Standing, unread: Option<u64>) -> Vec<Row> {
    if standing == Standing::Unconnected {
        return Vec::new();
    }
    let t = lang.t();
    let place = |key: &str, glyph: Glyph, title: &str, subtitle: String, path: &str| {
        let (primary, secondary) = targets(base, path);
        Row { secondary, ..app_row(key, Section::Folio, glyph, title, subtitle, primary) }
    };
    let unread = unread.unwrap_or(0);
    let mut rows = vec![place("home", Glyph::Home, t.row_home, t.row_home_sub.into(), "/")];
    if standing == Standing::SignedIn {
        rows.push(place("favorites", Glyph::Favorites, t.row_favorites, t.row_favorites_sub.into(), FAVORITES_PAGE));
        // How many are unread, as a count at the row's end.
        let notifications = place("notifications", Glyph::Bell { unread: unread > 0 }, t.row_notifications, t.row_notifications_sub.into(), NOTIFICATIONS_PAGE);
        rows.push(Row { badge: (unread > 0).then(|| fill(t.row_notifications_unread, unread)), ..notifications });
        rows.push(place("ask", Glyph::Ask, t.row_ask_page, t.row_ask_page_sub.into(), ASK_PAGE));
    }
    rows
}

/// Folio's pages the app opens by itself (shared/pages.ts and the site's routes).
pub const NOTIFICATIONS_PAGE: &str = "/notifications";
pub const FAVORITES_PAGE: &str = "/?tab=favorites";
pub const ASK_PAGE: &str = "/ask";
pub const SETTINGS_PAGE: &str = "/settings/desktop";

/// Ask AI what's typed (Tab, or this row): signed in, here in the box; otherwise, signing in first.
pub fn ask_row(lang: Lang, query: &str, standing: Standing) -> Row {
    let t = lang.t();
    let signed_in = standing == Standing::SignedIn;
    app_row(
        "ask-ai",
        Section::Ask,
        Glyph::Ask,
        fill(t.row_ask, query.trim()),
        if signed_in { t.row_ask_sub } else { t.row_ask_signed_out_sub },
        if signed_in { (Verb::Ask, Target::Ask) } else { (Verb::SignIn, Target::SignIn) },
    )
}

/// After Folio didn't answer: search again.
pub fn retry_row(lang: Lang) -> Row {
    Row { subtitle: Vec::new(), ..app_row("retry", Section::Account, Glyph::Retry, lang.t().row_retry, "", (Verb::Retry, Target::Retry)) }
}

/// A person's initials for an avatar: the first letters of their first and last names ("Ada
/// Lovelace": "AL"), or the first character of a name written without spaces ("张伟": "张").
pub fn initials(name: &str) -> String {
    let words: Vec<&str> = name.split_whitespace().collect();
    let first = |word: &str| word.chars().next().map(|c| c.to_uppercase().collect::<String>()).unwrap_or_default();
    match words.as_slice() {
        [] => String::new(),
        [one] => first(one),
        [head, .., last] => first(head) + &first(last),
    }
}

/// The host a server address names, and its base path: `example.com/folio`.
pub fn host(base: &str) -> &str {
    base.split_once("://").map_or(base, |(_, rest)| rest)
}

/// Percent-encodes a query parameter's value (`encodeURIComponent`).
pub fn encode(value: &str) -> String {
    let mut out = String::new();
    for b in value.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folio::parse_hits;
    use serde_json::json;

    const BASE: &str = "https://example.com/folio";

    fn row_of(hit: serde_json::Value) -> Row {
        hit_row(BASE, &parse_hits(json!({ "hits": [hit] }))[0])
    }

    #[test]
    fn a_document_opens_in_the_window_and_in_the_browser_on_ctrl_enter() {
        let row = row_of(json!({ "kind": "document", "id": "d1", "title": "Roadmap",
            "titleHighlight": [{ "text": "Road", "match": true }, { "text": "map", "match": false }],
            "snippet": [{ "text": "Q3\ngoals for the ", "match": false }, { "text": "roadmap", "match": true }],
            "spaceName": "Engineering", "url": "/docs/d1" }));
        assert_eq!(row.section, Section::Pages);
        assert_eq!(row.primary, (Verb::Open, Target::Page("/docs/d1".into())));
        assert_eq!(row.secondary, Some((Verb::OpenInBrowser, Target::External(format!("{BASE}/docs/d1")))));
        assert_eq!(row.title.len(), 2);
        assert_eq!(row.subtitle[0].text, "Q3 goals for the ");
        assert_eq!(row.badge.as_deref(), Some("Engineering"));
        assert_eq!(row.page(), Some("/docs/d1"));
        assert_eq!(row.link(BASE).as_deref(), Some("https://example.com/folio/docs/d1"));
        assert_eq!(ask_row(Lang::En, "x", Standing::SignedIn).link(BASE), None);
        assert_eq!(link("", &Target::Page("/docs/d1".into())), None);
        assert_eq!(link(BASE, &Target::External("https://example.org/".into())).as_deref(), Some("https://example.org/"));
        assert_eq!(choices(true), [Choice::Open, Choice::OpenInNewWindow, Choice::OpenInBrowser, Choice::CopyLink]);
        assert_eq!(choices(false), [Choice::OpenInBrowser, Choice::CopyLink]);
    }

    #[test]
    fn spaces_comments_and_organizations_open_where_folios_search_opens_them() {
        let space = row_of(json!({ "kind": "space", "id": "s1", "title": "Engineering", "titleHighlight": [], "snippet": [], "spaceName": "Engineering", "url": "/spaces/s1" }));
        assert_eq!((space.section, space.badge.clone()), (Section::Spaces, None));
        assert_eq!(space.title, plain("Engineering"));
        let comment = row_of(json!({ "kind": "comment", "id": "c1", "title": "Roadmap", "titleHighlight": [], "snippet": [{ "text": "Ship it", "match": false }], "spaceName": "Eng", "url": "/docs/d1?comment=c1" }));
        assert_eq!(comment.primary.1, Target::Page("/docs/d1?comment=c1".into()));
        assert_eq!(comment.key, "comment:c1");
        let org = row_of(json!({ "kind": "org", "id": "o1", "title": "Platform", "titleHighlight": [], "snippet": [{ "text": "Platform", "match": false }], "orgPath": ["Acme", "Engineering", "Platform"], "url": "/admin/organizations?node=o1" }));
        assert_eq!(org.subtitle, plain("Acme / Engineering"));
        assert_eq!(org.primary.1, Target::Page("/admin/organizations?node=o1".into()));
    }

    #[test]
    fn folio_addresses_become_window_pages() {
        assert_eq!(page_of(BASE, "https://example.com/folio"), Some("/".into()));
        assert_eq!(page_of(BASE, "https://example.com/folio/docs/d1?comment=c"), Some("/docs/d1?comment=c".into()));
        assert_eq!(page_of(BASE, "/spaces/s1"), Some("/spaces/s1".into()));
        assert_eq!(page_of(BASE, "//evil.org/x"), None);
        assert_eq!(page_of(BASE, "https://example.com/folio-other/"), None);
        assert_eq!(page_of(BASE, "https://example.com/other"), None);
        assert_eq!(page_of("", "https://example.com/folio"), None);
        assert!(is_app_page("/") && is_app_page("/docs/x") && is_app_page("/s/token/page") && is_app_page("/notifications"));
        assert!(!is_app_page("/unknown") && !is_app_page("docs/x") && !is_app_page("/\\evil") && !is_app_page("//x"));
        // Folio's files: the browser opens them.
        assert_eq!(path_kind("/api/attachments/0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d"), Some(PathKind::File));
        assert_eq!(path_kind("/help/desktop.md"), Some(PathKind::File));
        assert_eq!(path_kind("/unknown"), None);
        assert_eq!(page_of(BASE, &format!("{BASE}/api/attachments/x")), None);
    }

    #[test]
    fn the_rows_that_arent_results_follow_the_sign_in() {
        assert_eq!(places(Lang::En, BASE, Standing::SignedOut, None).len(), 1);
        assert!(places(Lang::En, "", Standing::Unconnected, None).is_empty());
        let rows = places(Lang::En, BASE, Standing::SignedIn, Some(3));
        let keys: Vec<&str> = rows.iter().map(|r| r.key.as_str()).collect();
        assert_eq!(keys, ["app:home", "app:favorites", "app:notifications", "app:ask"]);
        assert_eq!(rows[1].primary.1, Target::Page(FAVORITES_PAGE.into()));
        assert_eq!(rows[2].badge.as_deref(), Some("3 unread"));
        assert_eq!(rows[2].subtitle, plain("Mentions, comments and shares"));
        assert_eq!(places(Lang::En, BASE, Standing::SignedIn, Some(0))[2].badge, None);
        assert_eq!(rows[2].glyph, Glyph::Bell { unread: true });
        assert!(sign_in_row(Lang::En, Standing::SignedIn).is_none());
        assert_eq!(sign_in_row(Lang::En, Standing::Lapsed).unwrap().primary.1, Target::SignIn);
        assert_eq!(sign_in_row(Lang::Ja, Standing::Unconnected).unwrap().primary.0, Verb::Connect);
        assert_eq!(ask_row(Lang::En, " roadmap ", Standing::SignedIn).primary.1, Target::Ask);
        assert_eq!(ask_row(Lang::En, "roadmap", Standing::SignedOut).primary.1, Target::SignIn);
        assert_eq!(encode("a&b c"), "a%26b%20c");
        assert_eq!((initials("Ada Lovelace"), initials("ada"), initials("张伟"), initials("Mary Ann Evans"), initials(" ")), ("AL".into(), "A".into(), "张".into(), "ME".into(), String::new()));
        assert_eq!(host("https://example.com/folio"), "example.com/folio");
    }
}
