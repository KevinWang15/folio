//! The app's two secrets, each a blob its owner writes and reads whole: the access token
//! (credential.rs) and the AI connection (ai.rs). Nothing else in the app touches them.
//!
//! - Windows: `%APPDATA%\Folio\credential.json`, `{"token": …, "ai": …}`, each the base64 of the
//!   blob encrypted for this Windows user with DPAPI.
//! - macOS: the login Keychain, generic passwords of service `io.github.kevinwang15.folio`,
//!   accounts `token` and `ai` (a `--profile` run uses a service of its own).
//! - Elsewhere (the tests on Linux): the Windows file, unencrypted.
//!
//! Writes are one at a time (the file is read, changed and replaced whole).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::{Context as _, Result};
use base64::Engine as _;

use crate::paths::Paths;

/// The Keychain service, the macOS bundle id.
#[cfg(target_os = "macos")]
pub const SERVICE: &str = "io.github.kevinwang15.folio";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Secret {
    Token,
    Ai,
}

impl Secret {
    /// Its key in credential.json, and its Keychain account.
    pub fn name(self) -> &'static str {
        match self {
            Secret::Token => "token",
            Secret::Ai => "ai",
        }
    }
}

#[derive(Clone, Debug)]
enum Store {
    /// macOS keeps them in the Keychain; its tests use the file.
    #[cfg_attr(all(target_os = "macos", not(test)), allow(dead_code))]
    File(PathBuf),
    #[cfg(target_os = "macos")]
    Keychain(String),
}

#[derive(Clone, Debug)]
pub struct Secrets {
    store: Store,
    lock: Arc<Mutex<()>>,
}

impl Secrets {
    /// Where this platform keeps them for `paths`.
    pub fn for_paths(paths: &Paths) -> Self {
        #[cfg(target_os = "macos")]
        {
            let service = if paths.profile {
                let hash = paths.config.to_string_lossy().bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3));
                format!("{SERVICE}.profile-{:08x}", hash as u32)
            } else {
                SERVICE.to_string()
            };
            Secrets { store: Store::Keychain(service), lock: Arc::default() }
        }
        #[cfg(not(target_os = "macos"))]
        Secrets::in_file(paths.credential_file())
    }

    /// In `path`, as on Windows (unencrypted off Windows: tests).
    #[cfg_attr(all(target_os = "macos", not(test)), allow(dead_code))]
    pub fn in_file(path: PathBuf) -> Self {
        Secrets { store: Store::File(path), lock: Arc::default() }
    }

    fn guard(&self) -> std::sync::MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn load(&self, secret: Secret) -> Option<Vec<u8>> {
        let _guard = self.guard();
        let result = match &self.store {
            Store::File(path) => file::load(path, secret),
            #[cfg(target_os = "macos")]
            Store::Keychain(service) => keychain::load(service, secret),
        };
        result.map_err(|e| log::warn!("reading the {} secret: {e:#}", secret.name())).ok().flatten()
    }

    pub fn save(&self, secret: Secret, data: &[u8]) -> Result<()> {
        let _guard = self.guard();
        match &self.store {
            Store::File(path) => file::save(path, secret, Some(data)),
            #[cfg(target_os = "macos")]
            Store::Keychain(service) => keychain::save(service, secret, data),
        }
    }

    pub fn remove(&self, secret: Secret) {
        let _guard = self.guard();
        let result = match &self.store {
            Store::File(path) => file::save(path, secret, None),
            #[cfg(target_os = "macos")]
            Store::Keychain(service) => keychain::remove(service, secret),
        };
        if let Err(e) = result {
            log::warn!("removing the {} secret: {e:#}", secret.name());
        }
    }
}

mod file {
    use super::*;

    type Entries = serde_json::Map<String, serde_json::Value>;

    fn read(path: &std::path::Path) -> Result<Entries> {
        match std::fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).with_context(|| format!("{} isn't valid", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Entries::new()),
            Err(e) => Err(e).with_context(|| format!("reading {}", path.display())),
        }
    }

    pub fn load(path: &std::path::Path, secret: Secret) -> Result<Option<Vec<u8>>> {
        let Some(text) = read(path)?.get(secret.name()).and_then(|v| v.as_str()).map(str::to_string) else { return Ok(None) };
        let blob = base64::engine::general_purpose::STANDARD.decode(text)?;
        Ok(Some(dpapi::unprotect(&blob)?))
    }

    /// Writes `data` as `secret`, or removes it (and the file, once it holds nothing).
    pub fn save(path: &std::path::Path, secret: Secret, data: Option<&[u8]>) -> Result<()> {
        let mut entries = read(path).unwrap_or_default();
        match data {
            Some(data) => {
                let sealed = base64::engine::general_purpose::STANDARD.encode(dpapi::protect(data)?);
                entries.insert(secret.name().into(), sealed.into());
            }
            None => {
                entries.remove(secret.name());
            }
        }
        if entries.is_empty() {
            return match std::fs::remove_file(path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e).with_context(|| format!("removing {}", path.display())),
                _ => Ok(()),
            };
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(&entries)? + "\n").with_context(|| format!("writing {}", tmp.display()))?;
        std::fs::rename(&tmp, path).with_context(|| format!("replacing {}", path.display()))
    }
}

#[cfg(windows)]
mod dpapi {
    use anyhow::{Result, bail};
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData};

    const ENTROPY: &[u8] = b"Folio desktop secrets v1";

    fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
    }

    fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        let bytes = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize) }.to_vec();
        unsafe { LocalFree(out.pbData.cast()) };
        bytes
    }

    pub fn protect(data: &[u8]) -> Result<Vec<u8>> {
        let (input, entropy) = (blob(data), blob(ENTROPY));
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        let ok = unsafe { CryptProtectData(&input, std::ptr::null(), &entropy, std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) };
        if ok == 0 {
            bail!("CryptProtectData failed: {}", std::io::Error::last_os_error());
        }
        Ok(take(out))
    }

    pub fn unprotect(data: &[u8]) -> Result<Vec<u8>> {
        let (input, entropy) = (blob(data), blob(ENTROPY));
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        let ok = unsafe { CryptUnprotectData(&input, std::ptr::null_mut(), &entropy, std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) };
        if ok == 0 {
            bail!("CryptUnprotectData failed: {}", std::io::Error::last_os_error());
        }
        Ok(take(out))
    }
}

/// Off Windows the file backend is for the tests: the blobs are kept as they are.
#[cfg(not(windows))]
mod dpapi {
    pub fn protect(data: &[u8]) -> anyhow::Result<Vec<u8>> {
        Ok(data.to_vec())
    }
    pub fn unprotect(data: &[u8]) -> anyhow::Result<Vec<u8>> {
        Ok(data.to_vec())
    }
}

#[cfg(target_os = "macos")]
mod keychain {
    use super::Secret;
    use anyhow::{Context as _, Result};
    use security_framework::passwords::{delete_generic_password, get_generic_password, set_generic_password};

    /// errSecItemNotFound.
    const NOT_FOUND: i32 = -25300;

    pub fn load(service: &str, secret: Secret) -> Result<Option<Vec<u8>>> {
        match get_generic_password(service, secret.name()) {
            Ok(data) => Ok(Some(data)),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(e).context("reading the Keychain"),
        }
    }

    pub fn save(service: &str, secret: Secret, data: &[u8]) -> Result<()> {
        set_generic_password(service, secret.name(), data).context("writing to the Keychain")
    }

    pub fn remove(service: &str, secret: Secret) -> Result<()> {
        match delete_generic_password(service, secret.name()) {
            Err(e) if e.code() != NOT_FOUND => Err(e).context("removing from the Keychain"),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_secret_is_kept_apart_and_the_file_goes_with_the_last() {
        let dir = std::env::temp_dir().join(format!("folio-secrets-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("credential.json");
        let secrets = Secrets::in_file(path.clone());
        assert_eq!(secrets.load(Secret::Token), None);
        secrets.save(Secret::Token, b"token-blob").unwrap();
        secrets.save(Secret::Ai, b"ai-blob").unwrap();
        assert_eq!(secrets.load(Secret::Token).as_deref(), Some(&b"token-blob"[..]));
        assert_eq!(secrets.load(Secret::Ai).as_deref(), Some(&b"ai-blob"[..]));
        secrets.remove(Secret::Token);
        assert_eq!(secrets.load(Secret::Token), None);
        assert!(path.exists());
        secrets.remove(Secret::Ai);
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
