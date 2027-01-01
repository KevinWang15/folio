//! One app per user, and the line the app window talks over. The first process listens on a
//! named pipe on Windows (`\\.\pipe\folio-<user>`) and on a Unix socket elsewhere (macOS:
//! `~/Library/Application Support/Folio/folio.sock`, for its owner only); a second launch sends
//! its command there and exits, and the app window (desktop/shell) connects to it when it starts.
//!
//! This module only carries lines: newline-delimited JSON, a request
//! `{"id":1,"method":"…","params":{…}}` answered by `{"id":1,"result":…}` or
//! `{"id":1,"error":"…"}`. Every request goes to the app's [`Handler`] with the [`Conn`] it came
//! on, through which the app can push events (`{"event":"…",…}`, no id) to that connection later.
//! What the methods and events are is the app's (requests.rs). Lines over 64 KiB close the
//! connection.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use anyhow::{Context as _, Result, bail};
use interprocess::local_socket::{ListenerOptions, Stream, prelude::*};
use serde_json::{Value, json};

const MAX_LINE: usize = 64 * 1024;

/// Where the app listens for `paths`: on Windows the pipe's name for this user (and, for a
/// `--profile` run, that folder); elsewhere the socket's path. The app window is given it
/// (`--native-pipe`).
pub fn address(paths: &crate::paths::Paths) -> String {
    #[cfg(windows)]
    {
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".into());
        let user: String = user.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '_' }).collect();
        if !paths.profile {
            return format!("folio-{user}");
        }
        let hash = paths.config.to_string_lossy().bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3));
        format!("folio-{user}-{:08x}", hash as u32)
    }
    #[cfg(not(windows))]
    {
        paths.socket_file().display().to_string()
    }
}

fn endpoint(address: &str) -> Result<interprocess::local_socket::Name<'static>> {
    #[cfg(windows)]
    {
        use interprocess::local_socket::GenericNamespaced;
        Ok(address.to_string().to_ns_name::<GenericNamespaced>()?.into_owned())
    }
    #[cfg(not(windows))]
    {
        use interprocess::local_socket::GenericFilePath;
        Ok(std::path::PathBuf::from(address).to_fs_name::<GenericFilePath>()?.into_owned())
    }
}

fn listener(endpoint: interprocess::local_socket::Name<'static>) -> std::io::Result<interprocess::local_socket::Listener> {
    let options = ListenerOptions::new().name(endpoint).try_overwrite(true);
    // Only its owner may connect.
    #[cfg(unix)]
    let options = {
        use interprocess::os::unix::local_socket::ListenerOptionsExt as _;
        options.mode(0o600)
    };
    options.create_sync()
}

/// A request that reached the app.
#[derive(Debug)]
pub struct Request {
    pub method: String,
    pub params: Value,
}

/// What answers requests: the running app.
pub trait Handler: Send + Sync + 'static {
    fn request(&self, conn: &Conn, request: Request) -> Result<Value, String>;
    /// `conn` closed; nothing more can be pushed to it.
    fn closed(&self, _conn: &Conn) {}
}

/// A connection's sending side. The pipe takes a send while a receive waits on another thread
/// (interprocess opens it overlapped); the lock keeps replies and events from interleaving.
struct Out {
    lock: Mutex<()>,
    stream: Arc<Stream>,
}

/// A connection, to push events to while it lasts.
#[derive(Clone)]
pub struct Conn {
    id: u64,
    out: Arc<Out>,
}

impl PartialEq for Conn {
    fn eq(&self, other: &Conn) -> bool {
        self.id == other.id
    }
}

impl Conn {
    fn send(&self, value: &Value) -> std::io::Result<()> {
        let mut line = value.to_string();
        line.push('\n');
        let _guard = self.out.lock.lock().unwrap_or_else(|p| p.into_inner());
        let mut stream = &*self.out.stream;
        stream.write_all(line.as_bytes())?;
        stream.flush()
    }

    /// Sends an event; false when the connection is gone.
    pub fn push(&self, event: Value) -> bool {
        self.send(&event).map_err(|e| log::info!("connection {} didn't take an event: {e}", self.id)).is_ok()
    }
}

pub enum Acquired {
    /// This process is the app; requests arrive at the handler given to [`acquire`].
    Primary,
    /// Another one is running; talk to it with [`Client`].
    Secondary(Client),
}

/// Becomes the running app, or finds the one already running, at `address`.
pub fn acquire(address: &str, handler: Arc<dyn Handler>) -> Result<Acquired> {
    let endpoint = endpoint(address)?;
    if let Ok(stream) = Stream::connect(endpoint.clone()) {
        return Ok(Acquired::Secondary(Client::new(stream)));
    }
    let listener = listener(endpoint).context("listening for the app window and later launches")?;
    thread::Builder::new().name("instance".into()).spawn(move || {
        let ids = AtomicU64::new(1);
        for stream in listener.incoming() {
            match stream {
                Ok(stream) => {
                    let id = ids.fetch_add(1, Ordering::Relaxed);
                    let handler = handler.clone();
                    let _ = thread::Builder::new().name(format!("instance-{id}")).spawn(move || {
                        let stream = Arc::new(stream);
                        let conn = Conn { id, out: Arc::new(Out { lock: Mutex::new(()), stream: stream.clone() }) };
                        if let Err(e) = serve(&conn, &stream, &*handler) {
                            log::debug!("instance connection {id}: {e:#}");
                        }
                        handler.closed(&conn);
                    });
                }
                Err(e) => log::warn!("instance listener: {e}"),
            }
        }
    })?;
    Ok(Acquired::Primary)
}

fn serve(conn: &Conn, stream: &Stream, handler: &dyn Handler) -> Result<()> {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.by_ref().take(MAX_LINE as u64 + 1).read_line(&mut line)?;
        if n == 0 {
            return Ok(());
        }
        if n > MAX_LINE {
            bail!("request too long");
        }
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            conn.send(&json!({ "error": "not JSON" }))?;
            continue;
        };
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let method = message.get("method").and_then(Value::as_str).unwrap_or("").to_string();
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        let reply = match handler.request(conn, Request { method, params }) {
            Ok(result) => json!({ "id": id, "result": result }),
            Err(error) => json!({ "id": id, "error": error }),
        };
        conn.send(&reply)?;
    }
}

/// The calling side: a second launch.
pub struct Client {
    stream: BufReader<Stream>,
    next: u64,
    replies: HashMap<u64, Value>,
}

impl Client {
    fn new(stream: Stream) -> Self {
        Client { stream: BufReader::new(stream), next: 1, replies: HashMap::new() }
    }

    pub fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.next;
        self.next += 1;
        let mut line = json!({ "id": id, "method": method, "params": params }).to_string();
        line.push('\n');
        self.stream.get_mut().write_all(line.as_bytes())?;
        loop {
            if let Some(reply) = self.replies.remove(&id) {
                if let Some(e) = reply.get("error") {
                    bail!("the running app refused: {e}");
                }
                return Ok(reply.get("result").cloned().unwrap_or(Value::Null));
            }
            let mut text = String::new();
            if self.stream.read_line(&mut text)? == 0 {
                bail!("the running app closed the connection");
            }
            let reply: Value = serde_json::from_str(&text)?;
            if let Some(n) = reply.get("id").and_then(Value::as_u64) {
                self.replies.insert(n, reply);
            }
        }
    }

    /// Sends a command (cli.rs `Command::wire`) to the running app. On Windows it first lets that
    /// process take the foreground; without that, it couldn't put its windows in front when asked
    /// by another one.
    pub fn command(mut self, params: Value) -> Result<()> {
        let hello = self.call("hello", Value::Null)?;
        #[cfg(windows)]
        if let Some(pid) = hello.get("pid").and_then(Value::as_u64) {
            unsafe { windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid as u32) };
        }
        let _ = hello;
        self.call("command", params)?;
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::mpsc;

    /// Answers with the method's name, and keeps the last connection to push to it.
    struct Echo {
        seen: Mutex<mpsc::Sender<String>>,
        last: Mutex<Option<Conn>>,
    }

    impl Handler for Echo {
        fn request(&self, conn: &Conn, request: Request) -> Result<Value, String> {
            *self.last.lock().unwrap() = Some(conn.clone());
            self.seen.lock().unwrap().send(request.method.clone()).unwrap();
            if request.method == "bad" { Err("no".into()) } else { Ok(json!({ "method": request.method, "pid": 1 })) }
        }

        fn closed(&self, _: &Conn) {
            self.seen.lock().unwrap().send("closed".into()).unwrap();
        }
    }

    /// An address of its own for a test.
    pub fn test_address(name: &str) -> String {
        #[cfg(windows)]
        return format!("folio-test-{name}-{}", std::process::id());
        #[cfg(not(windows))]
        return std::env::temp_dir().join(format!("folio-test-{name}-{}.sock", std::process::id())).display().to_string();
    }

    #[test]
    fn launches_reach_the_first_and_it_pushes_to_their_connection_between_replies() {
        let name = test_address("instance");
        let (tx, rx) = mpsc::channel();
        let echo = Arc::new(Echo { seen: Mutex::new(tx), last: Mutex::new(None) });
        assert!(matches!(acquire(&name, echo.clone()).unwrap(), Acquired::Primary));

        let Acquired::Secondary(client) = acquire(&name, echo.clone()).unwrap() else { panic!("expected a second") };
        client.command(json!({ "name": "toggle" })).unwrap();
        assert_eq!(rx.recv().unwrap(), "hello");
        assert_eq!(rx.recv().unwrap(), "command");
        assert_eq!(rx.recv().unwrap(), "closed");

        let Acquired::Secondary(mut window) = acquire(&name, echo.clone()).unwrap() else { panic!() };
        assert_eq!(window.call("shell.attach", json!({ "pid": 4242 })).unwrap()["method"], "shell.attach");
        assert!(window.call("bad", Value::Null).unwrap_err().to_string().contains("no"));
        let conn = echo.last.lock().unwrap().clone().unwrap();
        assert!(conn.push(json!({ "event": "open", "path": "/docs/d1" })));
        let mut event = String::new();
        window.stream.read_line(&mut event).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&event).unwrap()["path"], "/docs/d1");
        drop(window);
        while rx.recv().unwrap() != "closed" {}
    }

    #[cfg(unix)]
    #[test]
    fn the_socket_is_its_owners_only() {
        use std::os::unix::fs::PermissionsExt as _;
        let address = test_address("mode");
        struct Nothing;
        impl Handler for Nothing {
            fn request(&self, _: &Conn, _: Request) -> Result<Value, String> {
                Err("unused".into())
            }
        }
        assert!(matches!(acquire(&address, Arc::new(Nothing)).unwrap(), Acquired::Primary));
        assert_eq!(std::fs::metadata(&address).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
