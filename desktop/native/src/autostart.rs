//! Starting at login, in the tray or menu bar (`--background`), on from the first start; the
//! menu and Settings turn it off and on.
//!
//! - Windows: `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, value `Folio` (registry.rs).
//! - macOS: the LaunchAgent `~/Library/LaunchAgents/io.github.kevinwang15.folio.plist`, which
//!   starts the app's executable in its bundle at login.

/// The LaunchAgent's label and file name.
#[cfg(any(test, target_os = "macos"))]
pub const LAUNCH_AGENT: &str = "io.github.kevinwang15.folio";

#[cfg(any(test, target_os = "macos"))]
fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

#[cfg(any(test, target_os = "macos"))]
/// The LaunchAgent that starts `exe --background` at login.
pub fn launch_agent_plist(exe: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{LAUNCH_AGENT}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{}</string>
        <string>--background</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>ProcessType</key>
    <string>Interactive</string>
    <key>LimitLoadToSessionType</key>
    <string>Aqua</string>
</dict>
</plist>
"#,
        escape_xml(exe)
    )
}

#[cfg(any(test, target_os = "macos"))]
/// The executable a LaunchAgent starts, as [`launch_agent_plist`] wrote it.
pub fn launch_agent_exe(plist: &str) -> Option<String> {
    let args = plist.split("<key>ProgramArguments</key>").nth(1)?;
    let first = args.split("<string>").nth(1)?.split("</string>").next()?;
    Some(first.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&"))
}

#[cfg(windows)]
pub use crate::registry::{set_start_at_login as set, starts_at_login as enabled};

#[cfg(target_os = "macos")]
mod mac {
    use std::path::PathBuf;

    use anyhow::{Context as _, Result};

    fn plist_path() -> Result<PathBuf> {
        Ok(dirs::home_dir().context("no home folder")?.join("Library/LaunchAgents").join(format!("{}.plist", super::LAUNCH_AGENT)))
    }

    fn installed() -> Option<String> {
        std::fs::read_to_string(plist_path().ok()?).ok().as_deref().and_then(super::launch_agent_exe)
    }

    pub fn enabled() -> bool {
        installed().is_some()
    }

    pub fn set(on: bool) -> Result<()> {
        let path = plist_path()?;
        if !on {
            return match std::fs::remove_file(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e).with_context(|| format!("removing {}", path.display())),
                _ => Ok(()),
            };
        }
        let exe = std::env::current_exe().context("finding the app's executable")?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(&path, super::launch_agent_plist(&exe.display().to_string())).with_context(|| format!("writing {}", path.display()))
    }

    /// At each start: an agent that is on starts this executable (the app moved or was reinstalled).
    pub fn refresh() {
        let current = std::env::current_exe().ok().map(|e| e.display().to_string());
        if installed().is_some_and(|exe| Some(exe) != current)
            && let Err(e) = set(true)
        {
            log::warn!("start at login: {e:#}");
        }
    }
}

#[cfg(target_os = "macos")]
pub use mac::{enabled, refresh, set};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_launch_agent_starts_the_app_in_the_background() {
        let plist = launch_agent_plist("/Applications/Folio & Co.app/Contents/MacOS/folio");
        assert!(plist.contains("<string>io.github.kevinwang15.folio</string>"));
        assert!(plist.contains("<string>/Applications/Folio &amp; Co.app/Contents/MacOS/folio</string>\n        <string>--background</string>"));
        assert_eq!(launch_agent_exe(&plist).as_deref(), Some("/Applications/Folio & Co.app/Contents/MacOS/folio"));
        assert_eq!(launch_agent_exe("<plist/>"), None);
    }
}
