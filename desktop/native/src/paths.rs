//! Where the app keeps its files. Resolved once at startup and passed down.
//!
//! | What | Windows | macOS |
//! | --- | --- | --- |
//! | `config.json` | `%APPDATA%\Folio\` | `~/Library/Application Support/Folio/` |
//! | the token and the AI connection | `%APPDATA%\Folio\credential.json` (DPAPI) | the Keychain (secrets.rs) |
//! | `recents.json`, the window's profile (`shell/`) | `%LOCALAPPDATA%\Folio\` | `~/Library/Application Support/Folio/` |
//! | logs: `folio.log` (`.1`: the previous run's), `crash.log`, the window's `shell.log` | `%LOCALAPPDATA%\Folio\logs\` | `~/Library/Logs/Folio/` |
//! | the instance socket (instance.rs) | a named pipe | `~/Library/Application Support/Folio/folio.sock` |
//!
//! `--profile=DIR` keeps all of it under `DIR/config` and `DIR/data` (tests, demos).

use std::path::PathBuf;

use anyhow::{Context as _, Result};

#[derive(Clone, Debug)]
pub struct Paths {
    pub config: PathBuf,
    pub data: PathBuf,
    pub logs: PathBuf,
    /// Set by `--profile`: a test or demo run that keeps everything under one folder.
    pub profile: bool,
}

const DIR: &str = "Folio";

impl Paths {
    /// The OS locations, or `<root>/{config,data}` when `root` is given.
    pub fn resolve(root: Option<PathBuf>) -> Result<Self> {
        let paths = match root {
            Some(r) => Paths { config: r.join("config"), data: r.join("data"), logs: r.join("data").join("logs"), profile: true },
            None => {
                let data = dirs::data_local_dir().context("no data directory")?.join(DIR);
                Paths {
                    config: dirs::config_dir().context("no config directory")?.join(DIR),
                    logs: system_logs().unwrap_or_else(|| data.join("logs")),
                    data,
                    profile: false,
                }
            }
        };
        for dir in [&paths.config, &paths.data, &paths.logs] {
            std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
        }
        Ok(paths)
    }

    pub fn config_file(&self) -> PathBuf {
        self.config.join("config.json")
    }

    /// The secrets' file where the OS keeps no secrets of its own (Windows, and tests).
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn credential_file(&self) -> PathBuf {
        self.config.join("credential.json")
    }

    /// The search box's recents (recents.rs).
    pub fn recents_file(&self) -> PathBuf {
        self.data.join("recents.json")
    }

    /// The app window's browser profile.
    pub fn shell_data(&self) -> PathBuf {
        self.data.join("shell")
    }

    #[cfg(not(windows))]
    /// Where the instance listens where that is a file (macOS, and tests).
    pub fn socket_file(&self) -> PathBuf {
        self.data.join("folio.sock")
    }
}

/// `~/Library/Logs/Folio` on macOS, where Console finds an app's logs.
fn system_logs() -> Option<PathBuf> {
    cfg!(target_os = "macos").then(|| dirs::home_dir().map(|home| home.join("Library/Logs").join(DIR))).flatten()
}
