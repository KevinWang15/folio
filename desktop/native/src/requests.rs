//! What the app answers on the instance socket (instance.rs carries the lines), and what it pushes
//! to the app window. Platform-neutral, so all of it is tested here; the app hears about what
//! changed through [`Note`]s, and answers what only it knows (its settings, its server) through
//! [`AppCall`]s.
//!
//! | method                  | from            | params → result |
//! |-------------------------|-----------------|-----------------|
//! | `hello`                 | anyone          | → `{pid, version}`: lets the caller hand over the foreground |
//! | `command`               | a second launch, the window | `{name: show\|toggle\|search\|open\|newWindow\|connect\|signOut\|quit, path?, newWindow?, server?}` → `{}` |
//! | `search.open`           | the window      | `{query}` (at most 200 characters) → `{}`: the search box, searching for `query` |
//! | `shell.attach`          | the window      | `{pid}` → `{version, server}`: this connection is the window's |
//! | `server.set`            | the window      | `{server}` → `{server}`: checked (`/health`, `/api/session`), then config.json |
//! | `server.clear`          | the window      | → `{}`: Change server: forgets the server, the token, the AI connection and the recents |
//! | `credential.status`     | the window      | → `{tokenId, username, expiresAt, permissions, valid}` or null, never the secret |
//! | `credential.set`        | the window      | `{secret, tokenId, username, expiresAt, permissions}` → `{name}`: checked with the server, then kept |
//! | `credential.clear`      | the window      | → `{}`: forgets the token (the window revoked it, signing out) |
//! | `ai.set`                | the window      | `{providerId, baseUrl, apiKey, model}` → `{}`: the person's Ask AI connection, kept as a secret |
//! | `ai.clear`              | the window      | → `{}`: they have none |
//! | `notifications.changed` | the window      | → `{}`: it read or deleted notifications: the unread count is asked for now |
//! | `settings.get`          | the window      | → `{shortcut, startAtLogin, notifications, server, version}` |
//! | `settings.set`          | the window      | any of `{shortcut, startAtLogin, notifications}` → the settings; errors `shortcutInvalid`, `shortcutTaken` |
//! | `settings.recording`    | the window      | `{on}` → the settings: Settings records a shortcut, the app lets go of its own meanwhile |
//!
//! Events to the window ([`WindowLink::push`]): `{"event":"open","path":"/…"|null,"newWindow":bool}`
//! (show a window, at that page if given; a new one with `newWindow`),
//! `{"event":"connect","server":"https://…"|null}` (show the Connect page, filled
//! in), `{"event":"signIn"}`, `{"event":"signOut","tokenId":"…"|null}`, `{"event":"credential"}`
//! (the token stopped working: a signed-in window makes a new one) and `{"event":"quit"}`.
//!
//! Changes to the token, the AI connection and the server are made one at a time.

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

use crate::account::Account;
use crate::ai::{Ai, Connection};
use crate::cli::Command;
use crate::config::normalize_server;
use crate::credential::{self, Credential};
use crate::folio::{Folio, FolioError};
use crate::instance::{Conn, Handler, Request};
use crate::secrets::Secrets;

/// What a request changed, for the app's event loop.
#[derive(Debug, PartialEq, Eq)]
pub enum Note {
    Command(Command),
    /// The token was set or cleared.
    AccountChanged,
    /// Notifications were read or deleted (in the window).
    NotificationsChanged,
    /// The window asks for the search box, searching for this.
    SearchOpen(String),
}

/// The longest query Folio searches for (shared/search.ts SEARCH_QUERY_MAX).
pub const QUERY_MAX: usize = 200;

/// What the window asks of the app itself (app.rs answers, on its own thread).
#[derive(Debug, Clone, PartialEq)]
pub enum AppCall {
    GetSettings,
    SetSettings(Value),
    Recording(bool),
    /// Use this server (already checked), or none (Change server).
    Server(Option<String>),
}

/// The app window's connection, once it attached: where the app's events for it go.
#[derive(Clone, Default)]
pub struct WindowLink(Arc<Mutex<Option<(Conn, u32)>>>);

impl WindowLink {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<(Conn, u32)>> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The attached window's process.
    pub fn pid(&self) -> Option<u32> {
        self.lock().as_ref().map(|(_, pid)| *pid)
    }

    /// Sends the window an event; false when none is attached (or it's gone).
    pub fn push(&self, event: Value) -> bool {
        let conn = self.lock().as_ref().map(|(conn, _)| conn.clone());
        conn.is_some_and(|conn| conn.push(event))
    }
}

pub struct Requests {
    pub folio: Folio,
    pub account: Account,
    pub ai: Ai,
    pub secrets: Secrets,
    pub window: WindowLink,
    pub notify: Box<dyn Fn(Note) + Send + Sync>,
    /// Asked of the app, which answers on its own thread.
    pub app: Box<dyn Fn(AppCall) -> Result<Value, String> + Send + Sync>,
    /// Held through each change to the token, the AI connection or the server.
    pub changes: Mutex<()>,
}

impl Requests {
    fn change(&self) -> std::sync::MutexGuard<'_, ()> {
        self.changes.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Forgets whoever is signed in and their AI connection.
    fn forget_account(&self) {
        credential::remove(&self.secrets);
        self.account.set(None, None);
        if let Err(e) = self.ai.set(&self.secrets, None) {
            log::warn!("forgetting the AI connection: {e:#}");
        }
    }
}

impl Handler for Requests {
    fn request(&self, conn: &Conn, request: Request) -> Result<Value, String> {
        let p = &request.params;
        match request.method.as_str() {
            "hello" => Ok(json!({ "pid": std::process::id(), "version": env!("CARGO_PKG_VERSION") })),
            "command" => {
                let command = Command::from_wire(p).ok_or_else(|| format!("unknown command {:?}", p.get("name")))?;
                (self.notify)(Note::Command(command));
                Ok(json!({}))
            }
            "shell.attach" => {
                let pid = p.get("pid").and_then(Value::as_u64).unwrap_or(0) as u32;
                *self.window.lock() = Some((conn.clone(), pid));
                log::info!("the app window attached (pid {pid})");
                Ok(json!({ "version": env!("CARGO_PKG_VERSION"), "server": self.folio.base() }))
            }
            "server.set" => {
                let raw = p.get("server").and_then(Value::as_str).unwrap_or("");
                let server = normalize_server(raw).ok_or_else(|| format!("{raw:?} isn't a web address"))?;
                crate::folio::check_server(&server)?;
                let _change = self.change();
                if self.folio.base() != server {
                    // Whoever was signed in was on another server.
                    self.forget_account();
                    (self.app)(AppCall::Server(Some(server.clone())))?;
                    (self.notify)(Note::AccountChanged);
                }
                Ok(json!({ "server": server }))
            }
            "server.clear" => {
                let _change = self.change();
                self.forget_account();
                (self.app)(AppCall::Server(None))?;
                (self.notify)(Note::AccountChanged);
                Ok(json!({}))
            }
            "credential.status" => Ok(json!(self.account.status())),
            "credential.set" => {
                let _change = self.change();
                let name = set_credential(&self.folio, &self.account, &self.secrets, p)?;
                (self.notify)(Note::AccountChanged);
                Ok(json!({ "name": name }))
            }
            "credential.clear" => {
                let _change = self.change();
                credential::remove(&self.secrets);
                self.account.set(None, None);
                (self.notify)(Note::AccountChanged);
                Ok(json!({}))
            }
            "ai.set" => {
                let connection = Connection::from_params(p)?;
                let _change = self.change();
                self.ai.set(&self.secrets, Some(connection)).map_err(|e| format!("{e:#}"))?;
                Ok(json!({}))
            }
            "ai.clear" => {
                let _change = self.change();
                self.ai.set(&self.secrets, None).map_err(|e| format!("{e:#}"))?;
                Ok(json!({}))
            }
            "search.open" => {
                let query = p.get("query").and_then(Value::as_str).ok_or("query must be a string")?;
                let length = query.trim().chars().count();
                if length > QUERY_MAX {
                    return Err(format!("query must be 0 to {QUERY_MAX} characters, not {length}"));
                }
                (self.notify)(Note::SearchOpen(query.trim().to_string()));
                Ok(json!({}))
            }
            "notifications.changed" => {
                (self.notify)(Note::NotificationsChanged);
                Ok(json!({}))
            }
            "settings.get" => (self.app)(AppCall::GetSettings),
            "settings.set" => (self.app)(AppCall::SetSettings(p.clone())),
            "settings.recording" => (self.app)(AppCall::Recording(p.get("on").and_then(Value::as_bool).unwrap_or(false))),
            other => Err(format!("unknown method {other:?}")),
        }
    }

    fn closed(&self, conn: &Conn) {
        let detached = {
            let mut window = self.window.lock();
            let attached = window.as_ref().is_some_and(|(attached, _)| attached == conn);
            if attached {
                *window = None;
            }
            attached
        };
        if detached {
            log::info!("the app window detached");
            // Gone in the middle of recording a shortcut: the app takes its own back.
            let _ = (self.app)(AppCall::Recording(false));
        }
    }
}

/// A token from the app window, kept only once the server says it is that person's. Answers their name.
fn set_credential(folio: &Folio, account: &Account, secrets: &Secrets, params: &Value) -> Result<String, String> {
    let field = |name: &str| params.get(name).and_then(Value::as_str).map(str::to_string);
    let (Some(secret), Some(token_id), Some(username)) = (field("secret"), field("tokenId"), field("username")) else {
        return Err("secret, tokenId and username are required".into());
    };
    if !credential::looks_like_secret(&secret) {
        return Err("that isn't a Folio access token".into());
    }
    let user = match folio.session(Some(&secret)) {
        Ok(session) => session.user.ok_or("the server doesn't know that token")?,
        Err(FolioError::Unauthorized(code)) => return Err(format!("the server refused that token ({code})")),
        Err(e) => return Err(e.to_string()),
    };
    if !user.username.eq_ignore_ascii_case(&username) {
        return Err(format!("that token is {}'s, not {username}'s", user.username));
    }
    let permissions = params.get("permissions").cloned().unwrap_or(Value::Null);
    let credential = Credential { token_id, username: user.username, expires_at: field("expiresAt"), permissions, secret };
    credential::save(secrets, &credential).map_err(|e| format!("{e:#}"))?;
    account.set(Some(credential), Some(user.name.clone()));
    log::info!("signed in as {}", user.name);
    Ok(user.name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instance::tests::test_address;
    use crate::instance::{self, Acquired, Client};
    use crate::results::Standing;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicU64, Ordering};

    /// Well-formed secrets (`flpat_` and 46 letters and digits).
    fn secret(name: &str) -> String {
        format!("flpat_{name}{}", "0".repeat(46 - name.len()))
    }

    /// A Folio that knows two tokens: `secret("GOOD")` is Ada's, `secret("OTHER")` someone
    /// else's; any other is refused. Signed out, it answers as a Folio does.
    fn fake_folio() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut first = String::new();
                reader.read_line(&mut first).unwrap_or(0);
                let mut auth = String::new();
                let mut line = String::new();
                while reader.read_line(&mut line).unwrap_or(0) > 2 {
                    if let Some(v) = line.to_ascii_lowercase().strip_prefix("authorization: bearer ") {
                        auth = line[line.len() - v.len()..].trim().to_string();
                    }
                    line.clear();
                }
                let (status, body) = if first.starts_with("GET /health") {
                    ("200 OK", r#"{"status":"ok","commit":"abc"}"#)
                } else if auth == secret("GOOD") {
                    ("200 OK", r#"{"user":{"id":"u1","name":"Ada Lovelace","username":"ada"}}"#)
                } else if auth == secret("OTHER") {
                    ("200 OK", r#"{"user":{"id":"u2","name":"Someone","username":"someone"}}"#)
                } else if auth.is_empty() {
                    ("200 OK", r#"{"user":null,"abilities":{"global":[],"organization":[]},"oidcEnabled":false,"signupEnabled":false,"searchTypes":[]}"#)
                } else {
                    ("401 Unauthorized", r#"{"error":"Invalid token","code":"tokenInvalid"}"#)
                };
                let mut stream = stream;
                let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        base
    }

    struct Served {
        notes: Arc<Mutex<Vec<Note>>>,
        calls: Arc<Mutex<Vec<AppCall>>>,
        link: WindowLink,
        window: Client,
        folio: Folio,
        ai: Ai,
    }

    /// The app's requests on a socket of their own, and a connection to it (as the window has).
    fn serve(account: Account, secrets: Secrets, base: &str) -> Served {
        let notes = Arc::new(Mutex::new(Vec::new()));
        let calls = Arc::new(Mutex::new(Vec::new()));
        let (seen, asked) = (notes.clone(), calls.clone());
        let link = WindowLink::default();
        let folio = Folio::new(base);
        let ai = Ai::default();
        let app_folio = folio.clone();
        let requests = Requests {
            folio: folio.clone(),
            account,
            ai: ai.clone(),
            secrets,
            window: link.clone(),
            notify: Box::new(move |n| seen.lock().unwrap().push(n)),
            app: Box::new(move |call| {
                asked.lock().unwrap().push(call.clone());
                match call {
                    AppCall::GetSettings => Ok(json!({ "shortcut": "Alt+Shift+Space" })),
                    AppCall::Server(server) => {
                        app_folio.set_base(server.as_deref().unwrap_or(""));
                        Ok(json!({}))
                    }
                    _ => Err("unused".into()),
                }
            }),
            changes: Mutex::new(()),
        };
        let address = test_address(&format!("requests-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
        assert!(matches!(instance::acquire(&address, Arc::new(requests)).unwrap(), Acquired::Primary));
        let Acquired::Secondary(window) = instance::acquire(&address, Arc::new(Nothing)).unwrap() else { panic!() };
        Served { notes, calls, link, window, folio, ai }
    }

    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Nothing;
    impl Handler for Nothing {
        fn request(&self, _: &Conn, _: Request) -> Result<Value, String> {
            Err("unused".into())
        }
    }

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("folio-requests-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_token_is_kept_only_when_the_server_says_it_is_that_persons() {
        let dir = temp("token");
        let secrets = Secrets::in_file(dir.join("credential.json"));
        let account = Account::new(None);
        let Served { notes, mut window, .. } = serve(account.clone(), secrets.clone(), &fake_folio());
        let mut set = |secret: &str, username: &str| {
            window
                .call("credential.set", json!({ "secret": secret, "tokenId": "t1", "username": username, "expiresAt": null, "permissions": { "docs": "read" } }))
                .map_err(|e| e.to_string())
        };

        assert!(set("not-a-token", "ada").unwrap_err().contains("isn't a Folio access token"));
        assert!(set(&secret("X"), "ada").unwrap_err().contains("tokenInvalid"));
        assert!(set(&secret("OTHER"), "ada").unwrap_err().contains("someone"));
        assert_eq!(account.standing(), Standing::SignedOut);
        assert!(credential::load(&secrets).is_none());

        assert_eq!(set(&secret("GOOD"), "Ada").unwrap(), json!({ "name": "Ada Lovelace" }));
        assert_eq!(account.standing(), Standing::SignedIn);
        assert_eq!(credential::load(&secrets).unwrap().secret, secret("GOOD"));
        let status = window.call("credential.status", Value::Null).unwrap();
        assert_eq!(status["tokenId"], "t1");
        assert_eq!(status["permissions"], json!({ "docs": "read" }));
        assert!(status.get("secret").is_none(), "the secret never goes back over the socket");

        window.call("credential.clear", Value::Null).unwrap();
        assert_eq!(account.standing(), Standing::SignedOut);
        assert!(credential::load(&secrets).is_none());
        assert_eq!(*notes.lock().unwrap(), [Note::AccountChanged, Note::AccountChanged]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_ai_connection_is_kept_and_never_read_back() {
        let dir = temp("ai");
        let secrets = Secrets::in_file(dir.join("credential.json"));
        let Served { mut window, ai, .. } = serve(Account::new(None), secrets.clone(), &fake_folio());
        let connection = json!({ "providerId": "workspace-gateway", "baseUrl": "https://gw.example.com/v1", "apiKey": "sk-secret", "model": "fast" });
        assert_eq!(window.call("ai.set", connection).unwrap(), json!({}));
        assert_eq!(ai.get().unwrap().model, "fast");
        assert_eq!(Ai::load(&secrets).get().unwrap().api_key, "sk-secret");
        assert!(window.call("ai.get", Value::Null).is_err());
        assert!(window.call("ai.set", json!({ "providerId": "compatible", "baseUrl": "ftp://x" })).is_err());
        window.call("ai.clear", Value::Null).unwrap();
        assert!(ai.get().is_none() && Ai::load(&secrets).get().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn connecting_checks_the_server_and_changing_it_forgets_the_account() {
        let dir = temp("server");
        let secrets = Secrets::in_file(dir.join("credential.json"));
        let base = fake_folio();
        let account = Account::new(None);
        let Served { notes, calls, mut window, folio, ai, .. } = serve(account.clone(), secrets.clone(), "");
        assert!(window.call("server.set", json!({ "server": "not a url" })).is_err());
        assert!(window.call("server.set", json!({ "server": "http://127.0.0.1:9" })).is_err(), "nothing answers there");
        assert_eq!(window.call("server.set", json!({ "server": format!("{base}/") })).unwrap(), json!({ "server": base }));
        assert_eq!(folio.base(), base);

        window.call("credential.set", json!({ "secret": secret("GOOD"), "tokenId": "t1", "username": "ada" })).unwrap();
        window.call("ai.set", json!({ "providerId": "anthropic", "baseUrl": "https://api.anthropic.com", "apiKey": "k", "model": "" })).unwrap();
        // The same server again changes nothing.
        window.call("server.set", json!({ "server": base.clone() })).unwrap();
        assert_eq!(account.standing(), Standing::SignedIn);

        window.call("server.clear", Value::Null).unwrap();
        assert_eq!(account.standing(), Standing::SignedOut);
        assert!(ai.get().is_none() && credential::load(&secrets).is_none());
        assert_eq!(folio.base(), "");
        assert_eq!(*calls.lock().unwrap(), [AppCall::Server(Some(base)), AppCall::Server(None)]);
        assert_eq!(notes.lock().unwrap().len(), 3);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn commands_reach_the_app_and_the_window_attaches_until_it_goes() {
        let dir = temp("commands");
        let Served { notes, link, mut window, .. } = serve(Account::new(None), Secrets::in_file(dir.join("c.json")), "https://folio.example.com");
        window.call("command", json!({ "name": "open", "path": "/docs/d1" })).unwrap();
        window.call("command", json!({ "name": "open", "path": "/docs/d2", "newWindow": true })).unwrap();
        window.call("search.open", json!({ "query": "  roadmap " })).unwrap();
        assert!(window.call("search.open", json!({ "query": "x".repeat(201) })).unwrap_err().to_string().contains("0 to 200 characters"));
        assert!(window.call("search.open", json!({})).is_err());
        assert!(window.call("command", json!({ "name": "dance" })).is_err());
        assert!(window.call("credential.get", Value::Null).is_err());
        assert_eq!(window.call("settings.get", Value::Null).unwrap(), json!({ "shortcut": "Alt+Shift+Space" }));
        assert_eq!(
            *notes.lock().unwrap(),
            [Note::Command(Command::Open(Some("/docs/d1".into()))), Note::Command(Command::NewWindow(Some("/docs/d2".into()))), Note::SearchOpen("roadmap".into())]
        );

        assert!(!link.push(json!({ "event": "open" })));
        assert_eq!(window.call("shell.attach", json!({ "pid": 4242 })).unwrap()["server"], "https://folio.example.com");
        assert_eq!(link.pid(), Some(4242));
        assert!(link.push(json!({ "event": "credential" })));
        drop(window);
        for _ in 0..200 {
            if link.pid().is_none() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(link.pid(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
