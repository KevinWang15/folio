//! `config.json`: the few settings there are. Written with the defaults on first start so people
//! can find it; read at startup, and written again when the window connects to a server
//! (`server.set`) or the app's Settings (a page of Folio's Settings, in the app window) change
//! the shortcut or notifications, which apply at once.
//!
//! ```json
//! {
//!   "server": "https://folio.example.com",
//!   "shortcut": "Alt+Shift+Space",            (macOS: "Option+Shift+Space")
//!   "notifications": true
//! }
//! ```
//!
//! `server` is the Folio the app uses, with its base path (`https://example.com/folio`); empty
//! until the window's Connect page chooses one. The app speaks the person's Folio language
//! setting (i18n.rs), so there is none here.

use std::path::Path;

use anyhow::{Context as _, Result};
use serde::{Deserialize, Serialize};

/// In `global-hotkey` syntax, modifiers then a `KeyboardEvent.code`, as each platform names its
/// modifiers (Ctrl, Alt, Shift, Super on Windows; Ctrl, Option, Shift, Cmd on macOS).
pub const DEFAULT_SHORTCUT: &str = if cfg!(target_os = "macos") { "Option+Shift+Space" } else { "Alt+Shift+Space" };

/// The modifiers `global-hotkey` reads, as each platform names them.
const MODIFIERS: [&str; 11] = ["Ctrl", "Control", "Alt", "Option", "Shift", "Super", "Cmd", "Command", "Meta", "CmdOrCtrl", "CommandOrControl"];

/// Whether `spec` holds a modifier and a key: a shortcut of nothing but a key would take that key
/// from every app.
pub fn has_modifier(spec: &str) -> bool {
    let parts: Vec<&str> = spec.split('+').map(str::trim).collect();
    parts.len() >= 2 && parts[..parts.len() - 1].iter().all(|p| MODIFIERS.iter().any(|m| m.eq_ignore_ascii_case(p))) && !MODIFIERS.iter().any(|m| m.eq_ignore_ascii_case(parts[parts.len() - 1]))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    /// The Folio server: the window shows it, search asks it. Empty: not chosen yet.
    pub server: String,
    /// The shortcut that opens the search box (DEFAULT_SHORTCUT).
    pub shortcut: String,
    /// OS notifications for new Folio notifications.
    pub notifications: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config { server: String::new(), shortcut: DEFAULT_SHORTCUT.into(), notifications: true }
    }
}

/// A shortcut as people read it on `mac` or Windows: `Ctrl+Alt+K` for `Ctrl+Alt+KeyK` and `Win`
/// for `Super` on Windows; `⌃⌥K`, with `⌘` for `Super`, on macOS.
pub fn display_shortcut(spec: &str, mac: bool) -> String {
    let parts: Vec<String> = spec
        .split('+')
        .map(|part| {
            let part = part.trim();
            let key = part.strip_prefix("Key").or_else(|| part.strip_prefix("Digit")).filter(|rest| rest.len() == 1).unwrap_or(part);
            let modifier = match (part, mac) {
                ("Super" | "Meta" | "Cmd" | "Command" | "CmdOrCtrl", false) => "Win",
                ("Super" | "Meta" | "Cmd" | "Command" | "CmdOrCtrl", true) => "⌘",
                ("Alt" | "Option", true) => "⌥",
                ("Shift", true) => "⇧",
                ("Ctrl" | "Control", true) => "⌃",
                _ => key,
            };
            modifier.to_string()
        })
        .collect();
    if mac {
        let (modifiers, key): (Vec<&String>, Vec<&String>) = parts.iter().partition(|p| matches!(p.as_str(), "⌃" | "⌥" | "⇧" | "⌘"));
        // macOS orders modifiers ⌃⌥⇧⌘, before the key, with nothing between.
        let mut ordered: Vec<&str> = ["⌃", "⌥", "⇧", "⌘"].into_iter().filter(|m| modifiers.iter().any(|p| p.as_str() == *m)).collect();
        ordered.extend(key.iter().map(|k| k.as_str()));
        ordered.concat()
    } else {
        parts.join("+")
    }
}

/// The shortcut as this platform reads it.
pub fn shortcut_text(spec: &str) -> String {
    display_shortcut(spec, cfg!(target_os = "macos"))
}

/// The config, and what was wrong with the file if it couldn't be used as it was.
pub struct Loaded {
    pub config: Config,
    pub problem: Option<String>,
}

/// A Folio address as it is used everywhere: `scheme://host[:port][/base]`, no trailing slash,
/// nothing after the path. None for anything else.
pub fn normalize_server(server: &str) -> Option<String> {
    let server = server.trim().trim_end_matches('/');
    let rest = server.strip_prefix("https://").or_else(|| server.strip_prefix("http://"))?;
    let host = rest.split('/').next().unwrap_or("");
    if host.is_empty() || host.contains('@') || rest.contains(['?', '#', ' ', '\\']) || rest.contains("//") {
        return None;
    }
    Some(server.to_string())
}

pub fn load(path: &Path) -> Loaded {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let config = Config::default();
            if let Err(e) = save(path, &config) {
                log::warn!("writing the default config: {e:#}");
            }
            return Loaded { config, problem: None };
        }
        Err(e) => return Loaded { config: Config::default(), problem: Some(format!("Couldn't read {}: {e}", path.display())) },
    };
    match serde_json::from_str::<Config>(&text) {
        Ok(mut config) => {
            let mut problem = None;
            if !config.server.is_empty() {
                match normalize_server(&config.server) {
                    Some(server) => config.server = server,
                    None => {
                        problem = Some(format!("\"server\" in config.json isn't a web address ({:?}); connect again in the window.", config.server));
                        config.server.clear();
                    }
                }
            }
            Loaded { config, problem }
        }
        Err(e) => Loaded { config: Config::default(), problem: Some(format!("config.json isn't valid ({e}); using the defaults.")) },
    }
}

pub fn save(path: &Path, config: &Config) -> Result<()> {
    let text = serde_json::to_string_pretty(config)? + "\n";
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).with_context(|| format!("writing {}", tmp.display()))?;
    std::fs::rename(&tmp, path).with_context(|| format!("replacing {}", path.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcuts_read_as_each_platform_writes_them() {
        assert_eq!(display_shortcut("Alt+Shift+Space", false), "Alt+Shift+Space");
        assert_eq!(display_shortcut("Ctrl+Alt+KeyK", false), "Ctrl+Alt+K");
        assert_eq!(display_shortcut("Super+Digit1", false), "Win+1");
        assert_eq!(display_shortcut("Alt+Shift+Space", true), "⌥⇧Space");
        assert_eq!(display_shortcut("Shift+Super+Ctrl+KeyF", true), "⌃⇧⌘F");
        assert_eq!(display_shortcut("Option+Shift+Space", true), "⌥⇧Space");
        assert_eq!(display_shortcut("Cmd+Shift+KeyK", true), "⇧⌘K");
    }

    #[test]
    fn a_shortcut_needs_a_modifier_and_a_key() {
        assert!(has_modifier("Alt+Shift+Space") && has_modifier("Option+Shift+Space") && has_modifier("cmd+KeyK"));
        assert!(!has_modifier("KeyK") && !has_modifier("F5") && !has_modifier("Ctrl+Shift") && !has_modifier("Ctrl+Nope+KeyK"));
    }

    #[test]
    fn server_addresses_are_normalized() {
        assert_eq!(normalize_server("https://folio.example.com/").as_deref(), Some("https://folio.example.com"));
        assert_eq!(normalize_server(" http://127.0.0.1:3000 ").as_deref(), Some("http://127.0.0.1:3000"));
        assert_eq!(normalize_server("https://example.com/folio/").as_deref(), Some("https://example.com/folio"));
        assert_eq!(normalize_server("folio.example.com"), None);
        assert_eq!(normalize_server("https://"), None);
        assert_eq!(normalize_server("https://x.org/?a=1"), None);
        assert_eq!(normalize_server("https://me:pw@x.org"), None);
        assert_eq!(normalize_server("https://x.org//y"), None);
    }

    #[test]
    fn a_missing_file_is_written_with_the_defaults() {
        let dir = std::env::temp_dir().join(format!("folio-config-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        let _ = std::fs::remove_file(&path);
        let loaded = load(&path);
        assert_eq!(loaded.config, Config::default());
        assert!(loaded.config.server.is_empty());
        assert!(loaded.problem.is_none());
        assert!(path.exists());

        std::fs::write(&path, r#"{ "server": "nope", "shortcut": "Ctrl+Alt+KeyK" }"#).unwrap();
        let loaded = load(&path);
        assert_eq!(loaded.config.server, "");
        assert_eq!(loaded.config.shortcut, "Ctrl+Alt+KeyK");
        assert!(loaded.config.notifications);
        assert!(loaded.problem.is_some());

        std::fs::write(&path, r#"{ "server": "https://folio.example.com/" }"#).unwrap();
        assert_eq!(load(&path).config.server, "https://folio.example.com");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
