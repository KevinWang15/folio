//! Everything the app keeps in this user's registry (HKCU), each start pointing at this executable.
//! The uninstaller removes the same three:
//!
//! - `Software\Microsoft\Windows\CurrentVersion\Run` `Folio`: start at login,
//!   `"<exe>" --background` (autostart.rs; the tray menu's toggle).
//! - `Software\Classes\folio`: `folio:` links open here (cli.rs `from_url`).
//! - `Software\Classes\AppUserModelId\<APP_ID>` `IconUri`: the icon Windows notifications show,
//!   `folio.png` beside the executable (gpui registers the key's display name).

use std::path::{Path, PathBuf};

use anyhow::{Context as _, Result};
use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows_sys::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW,
};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_NAME: &str = "Folio";
const PROTOCOL: &str = r"Software\Classes\folio";

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

fn read(key: &str, name: &str) -> Option<String> {
    let (key, name) = (wide(key), wide(name));
    let mut buf = vec![0u16; 2048];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut len)
    };
    (r == ERROR_SUCCESS).then(|| String::from_utf16_lossy(&buf[..(len as usize / 2).saturating_sub(1)]))
}

/// Writes a string value (`name` None: the key's default value).
fn write(key: &str, name: Option<&str>, value: &str) -> Result<()> {
    let (key_w, value_w, name_w) = (wide(key), wide(value), name.map(wide));
    let r = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key_w.as_ptr(),
            name_w.as_ref().map_or(std::ptr::null(), |n| n.as_ptr()),
            REG_SZ,
            value_w.as_ptr().cast(),
            (value_w.len() * 2) as u32,
        )
    };
    anyhow::ensure!(r == ERROR_SUCCESS, "writing HKCU\\{key}: error {r}");
    Ok(())
}

fn exe() -> Result<PathBuf> {
    std::env::current_exe().context("finding the app's executable")
}

/// The executable starting at login starts, if it's on.
fn start_at_login_exe() -> Option<PathBuf> {
    let value = read(RUN, RUN_NAME)?;
    // Stored as `"C:\…\folio.exe" --background`.
    Some(PathBuf::from(value.trim().strip_prefix('"')?.split('"').next()?))
}

pub fn starts_at_login() -> bool {
    start_at_login_exe().is_some()
}

pub fn set_start_at_login(on: bool) -> Result<()> {
    if on {
        return write(RUN, Some(RUN_NAME), &format!("\"{}\" --background", exe()?.display()));
    }
    let (key, name) = (wide(RUN), wide(RUN_NAME));
    let r = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr()) };
    anyhow::ensure!(r == ERROR_SUCCESS || r == ERROR_FILE_NOT_FOUND, "removing the Run value failed ({r})");
    Ok(())
}

/// At each start: whatever is registered points here (an app moved or reinstalled elsewhere).
pub fn refresh(app_id: &str) {
    let result = (|| -> Result<()> {
        let exe = exe()?;
        if start_at_login_exe().is_some_and(|current| current != exe) {
            set_start_at_login(true)?;
        }
        let path = exe.display().to_string();
        write(PROTOCOL, None, "URL:Folio")?;
        write(PROTOCOL, Some("URL Protocol"), "")?;
        write(&format!(r"{PROTOCOL}\DefaultIcon"), None, &format!("\"{path}\",0"))?;
        write(&format!(r"{PROTOCOL}\shell\open\command"), None, &format!("\"{path}\" \"%1\""))?;
        if let Some(icon) = exe.parent().map(|dir| dir.join("folio.png")).filter(|p| Path::exists(p)) {
            write(&format!(r"Software\Classes\AppUserModelId\{app_id}"), Some("IconUri"), &icon.display().to_string())?;
        }
        Ok(())
    })();
    if let Err(e) = result {
        log::warn!("registering the app: {e:#}");
    }
}
