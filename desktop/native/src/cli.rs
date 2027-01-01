//! The command line, and what a launch asks the running app for.
//!
//! ```text
//! folio                       start, or show the running app's window
//! folio --background          start in the tray / menu bar (how login starts it)
//! folio toggle                show or hide the search box (bind it to a key elsewhere)
//! folio search                show the search box
//! folio open [PATH]           show the window, at PATH on the server (/docs/…)
//! folio new-window [PATH]     open a new window, at PATH (Home without one)
//! folio sign-out              sign this computer out of Folio
//! folio quit                  quit the running app (the installer uses this)
//! folio folio://open/PATH     what a folio: link opens (folio://search, folio://connect?server=URL)
//! folio --dock-action N       the Windows jump list's task N (jump_list_task)
//! folio --profile=DIR         keep everything under DIR (tests, demos)
//! ```

use std::path::PathBuf;

use anyhow::{Result, bail};
use serde_json::{Value, json};

use crate::config::normalize_server;

/// What a launch asks for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Command {
    /// Plain `folio`: the app window.
    Show,
    /// The search box, or hide it when it's showing.
    Toggle,
    Search,
    /// The app window at a page of Folio's: a window showing it, else the last one used.
    Open(Option<String>),
    /// A new window, at a page of Folio's (Home without one).
    NewWindow(Option<String>),
    /// The app window's Connect page, filled in with this server.
    Connect(Option<String>),
    SignOut,
    Quit,
}

/// The Windows jump list's tasks, in the order app.rs lists them: `--dock-action N` is the Nth,
/// Search, New Window, then Notifications.
pub fn jump_list_task(n: usize) -> Option<Command> {
    match n {
        0 => Some(Command::Search),
        1 => Some(Command::NewWindow(None)),
        2 => Some(Command::Open(Some(crate::results::NOTIFICATIONS_PAGE.into()))),
        _ => None,
    }
}

impl Command {
    /// Its params on the instance socket (`command`): `{name, path?, server?}`.
    pub fn wire(&self) -> Value {
        match self {
            Command::Show => json!({ "name": "show" }),
            Command::Toggle => json!({ "name": "toggle" }),
            Command::Search => json!({ "name": "search" }),
            Command::Open(path) => json!({ "name": "open", "path": path }),
            Command::NewWindow(path) => json!({ "name": "newWindow", "path": path }),
            Command::Connect(server) => json!({ "name": "connect", "server": server }),
            Command::SignOut => json!({ "name": "signOut" }),
            Command::Quit => json!({ "name": "quit" }),
        }
    }

    /// From the socket. A path to open has to be a path on the server, a server a web address;
    /// `open` with `newWindow: true` is `newWindow`.
    pub fn from_wire(params: &Value) -> Option<Command> {
        let text = |key: &str| params.get(key).and_then(Value::as_str).map(str::to_string);
        let path = || text("path").filter(|p| site_path(p));
        Some(match params.get("name").and_then(Value::as_str)? {
            "show" => Command::Show,
            "toggle" => Command::Toggle,
            "search" => Command::Search,
            "open" if params.get("newWindow").and_then(Value::as_bool) == Some(true) => Command::NewWindow(path()),
            "open" => Command::Open(path()),
            "newWindow" => Command::NewWindow(path()),
            "connect" => Command::Connect(text("server").and_then(|s| normalize_server(&s))),
            "signOut" => Command::SignOut,
            "quit" => Command::Quit,
            _ => return None,
        })
    }
}

fn site_path(path: &str) -> bool {
    path.starts_with('/') && !path.starts_with("//") && !path.contains(['\\', '\r', '\n'])
}

/// Decodes `%XX` (and `+`, a space) in a query value.
fn decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => match std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
                Some(b) => {
                    out.push(b);
                    i += 3;
                    continue;
                }
                None => out.push(b'%'),
            },
            b'+' => out.push(b' '),
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A `folio:` link: `folio://open/docs/x?comment=y` is `/docs/x?comment=y`, `folio://search` the
/// search box, `folio://connect?server=URL` the Connect page with that server. Anything else
/// opens the window.
pub fn from_url(url: &str) -> Command {
    let rest = url.strip_prefix("folio:").unwrap_or(url).trim_start_matches('/');
    let (verb, tail) = rest.split_once(['/', '?']).map_or((rest, ""), |(v, _)| (v, &rest[v.len()..]));
    match verb.trim_end_matches('/') {
        "search" => Command::Search,
        "open" => {
            let path = if tail.starts_with('/') { tail.to_string() } else { format!("/{tail}") };
            Command::Open(Some(path).filter(|p| site_path(p) && p != "/"))
        }
        "connect" => {
            let query = tail.trim_start_matches('/').strip_prefix('?').unwrap_or("");
            let server = query.split('&').find_map(|pair| pair.strip_prefix("server=")).map(decode);
            Command::Connect(server.and_then(|s| normalize_server(&s)))
        }
        _ => Command::Open(None),
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Args {
    pub command: Option<Command>,
    pub background: bool,
    pub profile: Option<PathBuf>,
}

pub fn parse(args: impl IntoIterator<Item = String>) -> Result<Args> {
    let mut a = Args::default();
    let mut args = args.into_iter().peekable();
    while let Some(arg) = args.next() {
        if arg.starts_with("folio:") {
            a.command = Some(from_url(&arg));
            continue;
        }
        let (k, v) = arg.split_once('=').unwrap_or((arg.as_str(), ""));
        a.command = Some(match k {
            "--background" => {
                a.background = true;
                continue;
            }
            "--profile" => {
                a.profile = Some(v.into());
                continue;
            }
            "--dock-action" => {
                match args.next().and_then(|n| n.parse::<usize>().ok()).and_then(jump_list_task) {
                    Some(command) => command,
                    None => bail!("unknown jump list task"),
                }
            }
            "show" => Command::Show,
            "toggle" => Command::Toggle,
            "search" => Command::Search,
            "sign-out" => Command::SignOut,
            "quit" => Command::Quit,
            "open" => Command::Open(args.next_if(|p| site_path(p))),
            "new-window" => Command::NewWindow(args.next_if(|p| site_path(p))),
            _ => bail!("unknown argument {arg:?} (try: toggle, search, open /path, new-window /path, sign-out, quit)"),
        });
    }
    Ok(a)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Args {
        parse(list.iter().map(|s| s.to_string())).unwrap()
    }

    #[test]
    fn launches_say_what_they_want() {
        assert_eq!(args(&[]), Args::default());
        assert!(args(&["--background"]).background);
        assert_eq!(args(&["toggle"]).command, Some(Command::Toggle));
        assert_eq!(args(&["open", "/docs/d1"]).command, Some(Command::Open(Some("/docs/d1".into()))));
        assert_eq!(args(&["open"]).command, Some(Command::Open(None)));
        assert_eq!(args(&["--profile=/tmp/x", "quit"]).profile, Some(PathBuf::from("/tmp/x")));
        assert_eq!(args(&["--dock-action", "0"]).command, Some(Command::Search));
        assert_eq!(args(&["--dock-action", "1"]).command, Some(Command::NewWindow(None)));
        assert_eq!(args(&["--dock-action", "2"]).command, Some(Command::Open(Some("/notifications".into()))));
        assert_eq!(args(&["new-window"]).command, Some(Command::NewWindow(None)));
        assert_eq!(args(&["new-window", "/docs/d1"]).command, Some(Command::NewWindow(Some("/docs/d1".into()))));
        assert!(parse(["dance".to_string()]).is_err());
        assert!(parse(["--dock-action".to_string(), "9".to_string()]).is_err());
    }

    #[test]
    fn folio_links_open_folio_pages_only() {
        assert_eq!(from_url("folio://open/docs/d1?comment=c1"), Command::Open(Some("/docs/d1?comment=c1".into())));
        assert_eq!(from_url("folio://open/"), Command::Open(None));
        assert_eq!(from_url("folio://open//evil.org"), Command::Open(None));
        assert_eq!(from_url("folio://search"), Command::Search);
        assert_eq!(from_url("folio://whatever"), Command::Open(None));
        assert_eq!(args(&["folio://open/spaces/s1"]).command, Some(Command::Open(Some("/spaces/s1".into()))));
    }

    #[test]
    fn connect_links_fill_in_a_server() {
        assert_eq!(from_url("folio://connect?server=https%3A%2F%2Fexample.com%2Ffolio%2F"), Command::Connect(Some("https://example.com/folio".into())));
        assert_eq!(from_url("folio://connect/?server=https://folio.example.com"), Command::Connect(Some("https://folio.example.com".into())));
        assert_eq!(from_url("folio://connect?server=javascript%3Aalert(1)"), Command::Connect(None));
        assert_eq!(from_url("folio://connect"), Command::Connect(None));
        assert_eq!(decode("a%2"), "a%2");
    }

    #[test]
    fn the_socket_takes_only_folio_paths_and_servers() {
        let open = |path: &str| Command::from_wire(&json!({ "name": "open", "path": path }));
        assert_eq!(open("/x"), Some(Command::Open(Some("/x".into()))));
        assert_eq!(open("https://evil.org"), Some(Command::Open(None)));
        assert_eq!(open("//evil.org"), Some(Command::Open(None)));
        assert_eq!(Command::from_wire(&json!({ "name": "connect", "server": "nope" })), Some(Command::Connect(None)));
        assert_eq!(Command::from_wire(&json!({ "name": "dance" })), None);
        assert_eq!(Command::from_wire(&json!({ "name": "open", "path": "/x", "newWindow": true })), Some(Command::NewWindow(Some("/x".into()))));
        assert_eq!(Command::from_wire(&json!({ "name": "open", "path": "/x", "newWindow": false })), Some(Command::Open(Some("/x".into()))));
        assert_eq!(Command::from_wire(&json!({ "name": "newWindow" })), Some(Command::NewWindow(None)));
        assert_eq!(Command::from_wire(&json!({ "name": "newWindow", "path": "//evil.org" })), Some(Command::NewWindow(None)));
        for command in [Command::Open(Some("/x".into())), Command::NewWindow(Some("/y".into())), Command::NewWindow(None), Command::Connect(Some("https://a.org".into())), Command::SignOut, Command::Toggle] {
            assert_eq!(Command::from_wire(&command.wire()), Some(command.clone()));
        }
    }
}
