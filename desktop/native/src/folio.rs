//! Folio's HTTP API, as far as the tray, the search box and its Ask AI use it, with the desktop
//! token (or as a guest, without one), at the server config.json names (it changes when the
//! window connects to another: `server.set`). The types mirror Folio's `shared/*.ts`, leniently:
//! unknown fields are ignored, and a search hit that doesn't parse is dropped, not the whole answer.
//!
//! - `GET /health`                          is it up (and a Folio: `server.set`)
//! - `GET /api/session`                     whose the token is
//! - `GET /api/search?q=&limit=`            the search box (shared/search.ts)
//! - `GET /api/notifications?unread=1&limit=` the tray's unread count and OS notifications
//! - `GET /api/settings`                    the person's language
//! - and Ask AI's tools' reads (ask/mod.rs)

use std::sync::{Arc, RwLock};
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use ureq::tls::{RootCerts, TlsConfig};

pub const USER_AGENT: &str = concat!("FolioDesktop/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FolioError {
    /// No server chosen yet.
    NotConnected,
    /// 401: the token is revoked or expired, or the request needs someone signed in.
    Unauthorized(String),
    /// No answer: offline, DNS, TLS.
    Unreachable(String),
    /// Any other answer that isn't what was asked for.
    Failed(String),
}

impl std::fmt::Display for FolioError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FolioError::NotConnected => f.write_str("no Folio server is chosen"),
            FolioError::Unauthorized(code) => write!(f, "not signed in ({code})"),
            FolioError::Unreachable(e) => write!(f, "can't reach Folio ({e})"),
            FolioError::Failed(e) => f.write_str(e),
        }
    }
}

impl std::error::Error for FolioError {}

pub type FolioResult<T> = Result<T, FolioError>;

// --- What the API answers ---------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
pub struct Session {
    pub user: Option<User>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct User {
    pub name: String,
    pub username: String,
}

#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct Run {
    pub text: String,
    #[serde(rename = "match", default)]
    pub matched: bool,
}

pub type Highlighted = Vec<Run>;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HitKind {
    Document,
    Space,
    Comment,
    Org,
}

/// One search result (shared/search.ts SearchHit).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub kind: HitKind,
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub title_highlight: Highlighted,
    #[serde(default)]
    pub snippet: Highlighted,
    #[serde(default)]
    pub space_name: Option<String>,
    #[serde(default)]
    pub org_path: Option<Vec<String>>,
    /// Where it opens: a path of Folio's, without the base path.
    pub url: String,
}

/// One notification (shared/notifications.ts NotificationView).
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    pub id: String,
    /// `mention`, `comment`, `reply` or `share`.
    pub kind: String,
    #[serde(default)]
    pub actor_name: String,
    #[serde(default)]
    pub document_title: Option<String>,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub snippet: Option<String>,
    #[serde(default)]
    pub role_name: Option<String>,
    /// Where it opens: a path of Folio's.
    #[serde(default)]
    pub href: String,
}

/// `GET /api/notifications?unread=1`: how many are unread, and the newest of them.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unread {
    pub unread_count: u64,
    #[serde(default)]
    pub notifications: Vec<Notification>,
}

/// Parses hits one by one: one the app doesn't understand (a kind added later) is left out.
pub fn parse_hits(value: Value) -> Vec<SearchHit> {
    let Some(Value::Array(hits)) = value.get("hits").cloned() else { return Vec::new() };
    hits.into_iter().filter_map(|hit| serde_json::from_value::<SearchHit>(hit).map_err(|e| log::debug!("skipping a search hit: {e}")).ok()).collect()
}

/// Whether `/api/session` answered as a Folio does (shared/session.ts Session), signed out.
pub fn is_folio_session(value: &Value) -> bool {
    value["abilities"].is_object() && value["searchTypes"].is_array() && value["oidcEnabled"].is_boolean()
}

// --- The client -------------------------------------------------------------------------------

struct Inner {
    base: RwLock<String>,
    agent: ureq::Agent,
}

#[derive(Clone)]
pub struct Folio(Arc<Inner>);

impl Folio {
    /// The client for the server at `base` (config.rs `normalize_server`), or none yet ("").
    pub fn new(base: &str) -> Self {
        let agent = ureq::Agent::config_builder()
            // The certificates the OS trusts, as the app window does.
            .tls_config(TlsConfig::builder().root_certs(RootCerts::PlatformVerifier).build())
            .timeout_global(Some(Duration::from_secs(15)))
            .timeout_connect(Some(Duration::from_secs(6)))
            .http_status_as_error(false)
            .user_agent(USER_AGENT)
            .build()
            .new_agent();
        Folio(Arc::new(Inner { base: RwLock::new(base.to_string()), agent }))
    }

    pub fn base(&self) -> String {
        self.0.base.read().unwrap_or_else(|p| p.into_inner()).clone()
    }

    pub fn connected(&self) -> bool {
        !self.base().is_empty()
    }

    /// Uses the server at `base` from now on ("": none).
    pub fn set_base(&self, base: &str) {
        *self.0.base.write().unwrap_or_else(|p| p.into_inner()) = base.to_string();
    }

    /// An absolute address on the server for one of its paths (`/docs/x`).
    pub fn url(&self, path: &str) -> String {
        format!("{}{}", self.base(), path)
    }

    /// GET `url` (anywhere) for JSON; Folio's own paths go through [`Folio::get_value`].
    fn fetch<T: DeserializeOwned>(&self, url: &str, bearer: Option<&str>, query: &[(&str, &str)]) -> FolioResult<T> {
        let mut request = self.0.agent.get(url).header("Accept", "application/json");
        for (k, v) in query {
            request = request.query(*k, *v);
        }
        if let Some(bearer) = bearer.filter(|b| !b.is_empty()) {
            request = request.header("Authorization", format!("Bearer {bearer}"));
        }
        let mut response = request.call().map_err(|e| FolioError::Unreachable(e.to_string()))?;
        let status = response.status().as_u16();
        if status == 401 {
            let code = response.body_mut().read_json::<Value>().ok().and_then(|v| v["code"].as_str().map(str::to_string)).unwrap_or_else(|| "unauthorized".into());
            return Err(FolioError::Unauthorized(code));
        }
        if !(200..300).contains(&status) {
            let detail = response.body_mut().read_json::<Value>().ok().and_then(|v| v["error"].as_str().map(str::to_string));
            let path = url.split('?').next().unwrap_or(url);
            return Err(FolioError::Failed(match detail {
                Some(detail) => format!("{path} answered {status}: {detail}"),
                None => format!("{path} answered {status}"),
            }));
        }
        response.body_mut().with_config().limit(16 << 20).read_json::<T>().map_err(|e| FolioError::Failed(format!("reading {url}: {e}")))
    }

    fn get_json<T: DeserializeOwned>(&self, path: &str, token: Option<&str>, query: &[(&str, &str)]) -> FolioResult<T> {
        let base = self.base();
        if base.is_empty() {
            return Err(FolioError::NotConnected);
        }
        self.fetch(&format!("{base}{path}"), token, query)
    }

    /// Any JSON answer of the server's, as it is (Ask AI's tools read the API as the site's do).
    pub fn get_value(&self, path: &str, token: Option<&str>, query: &[(&str, &str)]) -> FolioResult<Value> {
        self.get_json(path, token, query)
    }

    /// JSON from another service (an OpenAI-compatible API's `/models`), with this client's TLS.
    pub fn get_external(&self, url: &str, bearer: Option<&str>) -> FolioResult<Value> {
        self.fetch(url, bearer, &[])
    }

    pub fn health(&self) -> FolioResult<Value> {
        self.get_json("/health", None, &[])
    }

    pub fn session(&self, token: Option<&str>) -> FolioResult<Session> {
        self.get_json("/api/session", token, &[])
    }

    pub fn search(&self, token: Option<&str>, q: &str, limit: usize) -> FolioResult<Vec<SearchHit>> {
        let limit = limit.to_string();
        let value: Value = self.get_json("/api/search", token, &[("q", q), ("limit", &limit)])?;
        Ok(parse_hits(value))
    }

    /// The unread count and the newest `limit` unread notifications.
    pub fn unread(&self, token: &str, limit: usize) -> FolioResult<Unread> {
        let limit = limit.to_string();
        self.get_json("/api/notifications", Some(token), &[("unread", "1"), ("limit", &limit)])
    }

    /// The person's language setting (shared/settings.ts): `en`, `zh-CN`, `ja`, or `system`/None.
    pub fn language(&self, token: &str) -> FolioResult<Option<String>> {
        let settings: Value = self.get_json("/api/settings", Some(token), &[])?;
        Ok(settings["language"].as_str().map(str::to_string))
    }
}

/// Checks that `base` is a Folio that answers: `/health` says `ok` and `/api/session` answers as
/// Folio's does. Blocking.
pub fn check_server(base: &str) -> Result<(), String> {
    let probe = Folio::new(base);
    let health = probe.health().map_err(|e| e.to_string())?;
    if health["status"] != "ok" {
        return Err(format!("{base}/health doesn't say it's up"));
    }
    let session = probe.get_value("/api/session", None, &[]).map_err(|e| e.to_string())?;
    if !is_folio_session(&session) {
        return Err(format!("{base} isn't a Folio server"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hits_of_every_kind_parse_and_unknown_ones_are_left_out() {
        let hits = parse_hits(json!({
            "query": "roadmap", "semanticEnabled": true,
            "hits": [
                { "kind": "document", "id": "d1", "title": "Roadmap", "titleHighlight": [{ "text": "Roadmap", "match": true }],
                  "snippet": [{ "text": "Q3 ", "match": false }, { "text": "roadmap", "match": true }], "headings": ["Goals"],
                  "spaceId": "s1", "spaceName": "Engineering", "updatedAt": "2026-12-01T00:00:00Z", "semanticMatch": false, "url": "/docs/d1" },
                { "kind": "space", "id": "s1", "title": "Engineering", "titleHighlight": [], "snippet": [], "url": "/spaces/s1" },
                { "kind": "comment", "id": "c1", "title": "Comment", "titleHighlight": [], "snippet": [], "documentId": "d1", "documentTitle": "Roadmap", "url": "/docs/d1?comment=c1" },
                { "kind": "org", "id": "o1", "title": "Platform", "titleHighlight": [], "snippet": [], "orgPath": ["Acme", "Platform"], "url": "/admin/organizations?node=o1" },
                { "kind": "somethingNew", "id": "x", "title": "x", "url": "/x" },
                { "kind": "document", "title": "no id", "url": "/docs/" }
            ]
        }));
        assert_eq!(hits.len(), 4);
        assert_eq!(hits[0].kind, HitKind::Document);
        assert_eq!(hits[0].title_highlight, vec![Run { text: "Roadmap".into(), matched: true }]);
        assert_eq!(hits[2].kind, HitKind::Comment);
        assert_eq!(hits[3].org_path.as_deref(), Some(&["Acme".to_string(), "Platform".to_string()][..]));
    }

    #[test]
    fn a_folio_session_is_recognized() {
        assert!(is_folio_session(&json!({ "user": null, "abilities": { "global": [], "organization": [] }, "oidcEnabled": false, "signupEnabled": true, "searchTypes": [] })));
        assert!(!is_folio_session(&json!({ "user": null })));
    }

    #[test]
    fn without_a_server_nothing_is_asked() {
        let folio = Folio::new("");
        assert!(!folio.connected());
        assert_eq!(folio.session(None).unwrap_err(), FolioError::NotConnected);
        folio.set_base("http://127.0.0.1:9");
        assert!(folio.connected());
        assert!(matches!(folio.session(None), Err(FolioError::Unreachable(_))));
    }
}
