//! The app window (desktop/shell, Electron showing the person's Folio server): on Windows
//! `Folio Window.exe` beside this executable; on macOS the app nested in this bundle,
//! `Folio.app/Contents/Frameworks/Folio Window.app`, started as its executable with arguments.
//! Once it runs it stays until the app quits: closing the window hides it.
//!
//! A running window is attached to the instance socket, and the app tells it what to show there
//! (`{"event":"open"}`). Otherwise the app starts it with the same request on its command line;
//! a window that is still starting gets that from Electron's single-instance lock.
//!
//! For development, `FOLIO_SHELL` names another executable (an Electron binary) and
//! `FOLIO_SHELL_APP` the app folder to give it (`desktop/shell`).

use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context as _, Result};
use serde_json::{Value, json};

use crate::requests::WindowLink;

/// What the window is asked to do.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ask {
    /// Show a window, at a page of Folio's when given: a new one with `new_window`, else one
    /// showing that page, else the one last used.
    Open { path: Option<String>, new_window: bool },
    /// Show Connect, filled in with a server when given.
    Connect(Option<String>),
    /// Sign in: the site's sign-in, unless the window's session is signed in already (then it
    /// only hands this app a token).
    SignIn,
    /// Revoke this token with the window's session, sign the session out, and show Folio.
    SignOut(Option<String>),
}

impl Ask {
    fn event(&self) -> Value {
        match self {
            Ask::Open { path, new_window } => json!({ "event": "open", "path": path, "newWindow": new_window }),
            Ask::Connect(server) => json!({ "event": "connect", "server": server }),
            Ask::SignIn => json!({ "event": "signIn" }),
            Ask::SignOut(token) => json!({ "event": "signOut", "tokenId": token }),
        }
    }

    /// The window's command line for it, when it isn't running yet.
    fn args(&self) -> Vec<String> {
        match self {
            Ask::Open { path, new_window } => path.iter().map(|p| format!("--open={p}")).chain(new_window.then(|| "--new-window".to_string())).collect(),
            Ask::Connect(Some(server)) => vec![format!("--connect={server}")],
            Ask::Connect(None) => vec!["--connect".into()],
            Ask::SignIn => vec!["--sign-in".into()],
            Ask::SignOut(token) => vec![format!("--sign-out={}", token.as_deref().unwrap_or(""))],
        }
    }
}

/// Where the window's executable is, for this one at `exe`.
pub fn window_exe(exe: &Path) -> PathBuf {
    if cfg!(target_os = "macos") {
        // Folio.app/Contents/MacOS/folio → Folio.app/Contents/Frameworks/Folio Window.app/…
        let contents = exe.parent().and_then(Path::parent).unwrap_or(Path::new("."));
        contents.join("Frameworks/Folio Window.app/Contents/MacOS/Folio Window")
    } else {
        exe.with_file_name("Folio Window.exe")
    }
}

pub struct Shell {
    /// The instance socket's address (instance.rs), as `--native-pipe`.
    address: String,
    /// The window's browser profile, as `--user-data` (its logs go beside it).
    data: PathBuf,
}

impl Shell {
    pub fn new(address: String, data: PathBuf) -> Self {
        Shell { address, data }
    }

    fn command() -> Result<Command> {
        if let Ok(exe) = std::env::var("FOLIO_SHELL") {
            let mut c = Command::new(exe);
            if let Ok(app) = std::env::var("FOLIO_SHELL_APP") {
                c.arg(app);
            }
            return Ok(c);
        }
        let exe = std::env::current_exe().context("finding the app's executable")?;
        let shell = window_exe(&exe);
        anyhow::ensure!(shell.exists(), "the app window isn't installed ({} is missing)", shell.display());
        Ok(Command::new(shell))
    }

    /// The address the window is given as `--native-pipe`: what Node's `net.connect` takes.
    fn pipe(&self) -> String {
        if cfg!(windows) { format!(r"\\.\pipe\{}", self.address) } else { self.address.clone() }
    }

    /// Asks the attached window, or starts one for `server` ("" none yet) that will do it.
    pub fn ask(&self, window: &WindowLink, server: &str, ask: Ask) -> Result<()> {
        if let Some(pid) = window.pid() {
            // This process has the foreground (a shortcut, a click): let the window take it.
            #[cfg(windows)]
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid)
            };
            let _ = pid;
            if window.push(ask.event()) {
                return Ok(());
            }
        }
        log::info!("starting the app window for {ask:?}");
        let mut command = Self::command()?;
        command
            .arg(format!("--native-pipe={}", self.pipe()))
            .arg(format!("--user-data={}", self.data.display()))
            .args((!server.is_empty()).then(|| format!("--server={server}")))
            .args(ask.args());
        command.spawn().context("starting the app window")?;
        Ok(())
    }

    /// Asks a running window to quit with the app.
    pub fn quit(&self, window: &WindowLink) {
        window.push(json!({ "event": "quit" }));
    }

    /// Tells a running window the app's token stopped working, so a signed-in window renews it.
    pub fn token_lapsed(&self, window: &WindowLink) {
        window.push(json!({ "event": "credential" }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_is_beside_or_inside_the_app() {
        let exe = Path::new("/Applications/Folio.app/Contents/MacOS/folio");
        let expected = if cfg!(target_os = "macos") {
            PathBuf::from("/Applications/Folio.app/Contents/Frameworks/Folio Window.app/Contents/MacOS/Folio Window")
        } else {
            PathBuf::from("/Applications/Folio.app/Contents/MacOS/Folio Window.exe")
        };
        assert_eq!(window_exe(exe), expected);
        assert_eq!(Ask::Connect(Some("https://a.org".into())).args(), ["--connect=https://a.org"]);
        assert_eq!(Ask::SignOut(None).event(), json!({ "event": "signOut", "tokenId": null }));
        let new = Ask::Open { path: Some("/docs/d1".into()), new_window: true };
        assert_eq!(new.event(), json!({ "event": "open", "path": "/docs/d1", "newWindow": true }));
        assert_eq!(new.args(), ["--open=/docs/d1", "--new-window"]);
        assert_eq!(Ask::Open { path: None, new_window: false }.event(), json!({ "event": "open", "path": null, "newWindow": false }));
        assert!(Ask::Open { path: None, new_window: false }.args().is_empty());
    }
}
