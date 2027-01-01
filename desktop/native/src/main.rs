//! Folio's desktop app, the native part: the tray (Windows) or menu bar (macOS), the search box
//! (gpui) with its Ask AI, OS notifications, `folio:` links, start at login, and the app window's
//! launcher. The app window itself is desktop/shell (Electron showing the person's Folio server).
//! See desktop/README.md.

#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
// Elsewhere only the platform-neutral modules build, for their tests.
#![cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]

/// The app's identity: the macOS bundle id, and on Windows the AppUserModelID the app window
/// (desktop/shell), the Start menu shortcut and notifications share, so all of them are one app.
pub const APP_ID: &str = "io.github.kevinwang15.folio";

mod account;
mod ai;
mod ask;
mod autostart;
mod cli;
mod config;
mod credential;
mod folio;
mod glyphs;
mod i18n;
mod inbox;
mod instance;
mod list;
mod paths;
mod recents;
mod requests;
mod results;
mod secrets;
mod shell;
mod window;

#[cfg(any(windows, target_os = "macos"))]
mod app;
#[cfg(any(windows, target_os = "macos"))]
mod hotkey;
#[cfg(windows)]
mod registry;
#[cfg(search_box)]
mod search;
#[cfg(any(windows, target_os = "macos"))]
mod tray;

#[cfg(test)]
mod live_tests;

/// `--capture=DIR`: draw the search box's states into DIR (search/capture.rs).
#[cfg(captures)]
fn capture_dir() -> Option<std::path::PathBuf> {
    std::env::args().find_map(|a| a.strip_prefix("--capture=").map(std::path::PathBuf::from))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn main() -> anyhow::Result<()> {
    #[cfg(captures)]
    if let Some(dir) = capture_dir() {
        return search::capture::run(dir);
    }
    anyhow::bail!("Folio's desktop app runs on Windows and macOS")
}

#[cfg(any(windows, target_os = "macos"))]
fn main() -> anyhow::Result<()> {
    use anyhow::Context as _;

    use crate::account::Account;
    use crate::cli::Command;
    use crate::folio::Folio;
    use crate::instance::Acquired;
    use crate::paths::Paths;
    use crate::requests::{Note, Requests, WindowLink};
    use crate::secrets::Secrets;

    #[cfg(captures)]
    if let Some(dir) = capture_dir() {
        return search::capture::run(dir);
    }
    let args = cli::parse(std::env::args().skip(1))?;
    let paths = Paths::resolve(args.profile.clone())?;
    let first_start = !paths.config_file().exists();
    let loaded = config::load(&paths.config_file());
    let address = instance::address(&paths);
    let folio = Folio::new(&loaded.config.server);
    let secrets = Secrets::for_paths(&paths);
    // Filled from the secrets once this is the running app: a second launch never reads them.
    let account = Account::default();
    let ai = ai::Ai::default();

    let (tx, rx) = futures::channel::mpsc::unbounded();
    let notes = tx.clone();
    let calls = tx.clone();
    let window = WindowLink::default();
    let requests = Requests {
        folio: folio.clone(),
        account: account.clone(),
        ai: ai.clone(),
        secrets: secrets.clone(),
        window: window.clone(),
        notify: Box::new(move |note| {
            let _ = notes.unbounded_send(match note {
                Note::Command(command) => app::Event::Command(command),
                Note::AccountChanged => app::Event::AccountChanged,
                Note::NotificationsChanged => app::Event::NotificationsChanged,
                Note::SearchOpen(query) => app::Event::SearchOpen(query),
            });
        }),
        // Answered on the app's thread, which has the shortcut, the tray and config.json.
        app: Box::new(move |call| {
            let (reply, answer) = std::sync::mpsc::sync_channel(1);
            calls.unbounded_send(app::Event::Call(call, reply)).map_err(|_| "the app is stopping".to_string())?;
            answer.recv_timeout(std::time::Duration::from_secs(10)).map_err(|_| "the app didn't answer".to_string())?
        }),
        changes: std::sync::Mutex::new(()),
    };

    if let Acquired::Secondary(client) = instance::acquire(&address, std::sync::Arc::new(requests))? {
        // Already running: pass the command on (plain `folio` shows its window).
        let command = args.command.unwrap_or(Command::Show);
        return client.command(command.wire()).context("talking to the running app");
    }
    // Before the window is started, the only one to ask for them.
    account.set(credential::load(&secrets), None);
    ai.reload(&secrets);
    logging::init(&paths.logs);
    if matches!(args.command, Some(Command::Quit)) {
        return Ok(());
    }
    log::info!("Folio {} starting for {:?}; settings in {}", env!("CARGO_PKG_VERSION"), loaded.config.server, paths.config.display());
    // Installed to be at hand: from its first start it starts at login (the menu turns that off).
    if first_start
        && !paths.profile
        && let Err(e) = autostart::set(true)
    {
        log::warn!("start at login: {e:#}");
    }
    app::run(
        app::Startup {
            config: loaded.config,
            notice: loaded.problem,
            paths,
            folio,
            account,
            ai,
            secrets,
            window,
            address,
            background: args.background,
            command: args.command,
        },
        tx,
        rx,
    )
}

#[cfg(any(windows, target_os = "macos"))]
mod logging {
    use std::fs::{File, OpenOptions};
    use std::io::Write as _;
    use std::path::Path;

    /// Logs to `<logs>/folio.log` (the previous run's is `folio.log.1`), and panics, with a
    /// backtrace, to `<logs>/crash.log`.
    pub fn init(logs: &Path) {
        let path = logs.join("folio.log");
        let _ = std::fs::rename(&path, logs.join("folio.log.1"));
        let mut builder = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info,naga=warn,wgpu=warn"));
        if let Ok(file) = File::create(&path) {
            builder.target(env_logger::Target::Pipe(Box::new(file)));
        }
        builder.init();

        let crash = logs.join("crash.log");
        let default = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&crash) {
                let _ = writeln!(f, "--- {} Folio {}\n{info}\n{}", chrono::Local::now().to_rfc3339(), env!("CARGO_PKG_VERSION"), std::backtrace::Backtrace::force_capture());
            }
            default(info);
        }));
    }
}
