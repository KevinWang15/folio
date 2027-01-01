//! The person's unread notifications, as the tray and OS notifications follow them: the red dot
//! (how many are unread), and which notifications just arrived, each said once as Folio words its
//! push alerts (backend/notifications/format.ts), in the app's language. Pure, so it's tested here;
//! app.rs asks Folio (`GET /api/notifications?unread=1&limit=…`) every minute and at once when the
//! window reads or deletes some.

use crate::folio::{Notification, Unread};
use crate::i18n::{Lang, fill, fill_with};

/// How many unread notifications are asked for each time: more arriving within a minute are
/// said as one ("and N more" is the inbox's).
pub const LIMIT: usize = 5;

/// An OS notification to show.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Alert {
    /// `folio-notification-<id>`: posting it again replaces it.
    pub tag: String,
    pub title: String,
    pub body: String,
    /// Where clicking it opens: a path of Folio's.
    pub href: String,
}

#[derive(Default)]
pub struct Inbox {
    /// The unread notifications' ids last seen; None until the first answer (those already there
    /// when the app started, or someone signed in, aren't said).
    seen: Option<Vec<String>>,
    pub unread: u64,
}

impl Inbox {
    /// Forgets what was seen (someone else signed in, or nobody is).
    pub fn reset(&mut self) {
        self.seen = None;
        self.unread = 0;
    }

    /// Takes an answer; the notifications in it that weren't there before, oldest first.
    pub fn update(&mut self, answer: &Unread) -> Vec<Notification> {
        self.unread = answer.unread_count;
        let ids: Vec<String> = answer.notifications.iter().map(|n| n.id.clone()).collect();
        let new = match &self.seen {
            None => Vec::new(),
            Some(seen) => answer.notifications.iter().rev().filter(|n| !seen.contains(&n.id)).cloned().collect(),
        };
        let mut seen = self.seen.take().unwrap_or_default();
        seen.retain(|id| ids.contains(id));
        seen.extend(ids.into_iter().filter(|id| !seen.contains(id)).collect::<Vec<_>>());
        self.seen = Some(seen);
        new
    }
}

fn truncate(text: &str, max: usize) -> String {
    let cleaned = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.chars().count() <= max {
        return cleaned;
    }
    format!("{}…", cleaned.chars().take(max - 1).collect::<String>())
}

/// `n` as an OS notification, in `lang`.
pub fn alert(n: &Notification, lang: Lang) -> Alert {
    let t = lang.t();
    let actor = if n.actor_name.is_empty() { t.note_someone } else { &n.actor_name };
    let doc = n.document_title.as_deref().filter(|d| !d.is_empty()).unwrap_or(t.note_a_document);
    let preview = truncate(n.snippet.as_deref().filter(|s| !s.is_empty()).unwrap_or(&n.message), 140);
    let template = match n.kind.as_str() {
        "mention" => t.note_mention,
        "comment" => t.note_comment,
        "reply" => t.note_reply,
        "share" => t.note_share,
        _ => "",
    };
    let (title, body) = if template.is_empty() {
        ("Folio".to_string(), preview)
    } else {
        let body = match (n.kind.as_str(), &n.role_name) {
            ("share", Some(role)) => fill(t.note_granted, role),
            _ => preview,
        };
        (truncate(&fill_with(template, &[("actor", actor), ("doc", doc)]), 96), body)
    };
    let href = if n.href.starts_with('/') && !n.href.starts_with("//") { n.href.clone() } else { crate::results::NOTIFICATIONS_PAGE.into() };
    Alert { tag: format!("folio-notification-{}", n.id), title, body, href }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(id: &str, kind: &str) -> Notification {
        Notification {
            id: id.into(),
            kind: kind.into(),
            actor_name: "Ada".into(),
            document_title: Some("Roadmap".into()),
            message: "Ada mentioned you in \"Roadmap\": ship it".into(),
            snippet: Some("ship   it".into()),
            role_name: None,
            href: format!("/docs/d1?comment={id}"),
        }
    }

    fn answer(ids: &[&str]) -> Unread {
        Unread { unread_count: ids.len() as u64, notifications: ids.iter().map(|id| note(id, "mention")).collect() }
    }

    #[test]
    fn only_notifications_that_arrive_while_it_runs_are_said_once() {
        let mut inbox = Inbox::default();
        assert!(inbox.update(&answer(&["b", "a"])).is_empty(), "those already there aren't said");
        assert_eq!(inbox.unread, 2);
        let new: Vec<String> = inbox.update(&answer(&["d", "c", "b", "a"])).into_iter().map(|n| n.id).collect();
        assert_eq!(new, ["c", "d"], "oldest first");
        assert!(inbox.update(&answer(&["d", "c", "b", "a"])).is_empty());
        // Read in the window, then a new one.
        assert!(inbox.update(&answer(&[])).is_empty());
        assert_eq!(inbox.update(&answer(&["e"])).len(), 1);
        inbox.reset();
        assert!(inbox.update(&answer(&["f"])).is_empty());
    }

    #[test]
    fn alerts_read_as_folios_push_alerts() {
        let a = alert(&note("n1", "mention"), Lang::En);
        assert_eq!((a.title.as_str(), a.body.as_str()), ("Ada mentioned you in “Roadmap”", "ship it"));
        assert_eq!((a.tag.as_str(), a.href.as_str()), ("folio-notification-n1", "/docs/d1?comment=n1"));
        let share = Notification { role_name: Some("editor".into()), ..note("n2", "share") };
        assert_eq!(alert(&share, Lang::Zh).title, "Ada 与你共享了“Roadmap”");
        assert_eq!(alert(&share, Lang::En).body, "Granted editor access.");
        let odd = Notification { href: "https://evil.org".into(), kind: "new".into(), ..note("n3", "x") };
        assert_eq!((alert(&odd, Lang::Ja).title.as_str(), alert(&odd, Lang::Ja).href.as_str()), ("Folio", "/notifications"));
    }
}
