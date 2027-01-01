//! The personal access token the app uses for search, Ask AI's tools and notifications.
//!
//! The app window makes it with its signed-in session (`POST /api/tokens`, read-only permissions
//! for what the tray and the search box show) and hands it over on the instance socket
//! (`credential.set`); this process checks it with the server before keeping it, as a secret
//! (secrets.rs). It never leaves this process again: nothing on the socket reads it back. The
//! token is the person's to see and revoke in Folio (Settings → Access tokens), named after this
//! computer.

use serde::{Deserialize, Serialize};

use crate::secrets::{Secret, Secrets};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Credential {
    pub token_id: String,
    pub username: String,
    /// ISO 8601, or None: never expires.
    pub expires_at: Option<String>,
    /// What the token may do (shared/tokens.ts TokenPermissions), as the window made it: it
    /// compares them with what it asks for now.
    #[serde(default)]
    pub permissions: serde_json::Value,
    pub secret: String,
}

/// What the app window may know about the credential: everything but the secret.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub token_id: String,
    pub username: String,
    pub expires_at: Option<String>,
    pub permissions: serde_json::Value,
    /// False once the server refused it (revoked, expired): the window makes a new one.
    pub valid: bool,
}

pub fn load(secrets: &Secrets) -> Option<Credential> {
    let blob = secrets.load(Secret::Token)?;
    serde_json::from_slice(&blob).map_err(|e| log::warn!("the stored token isn't valid: {e}")).ok()
}

pub fn save(secrets: &Secrets, credential: &Credential) -> anyhow::Result<()> {
    secrets.save(Secret::Token, &serde_json::to_vec(credential)?)
}

pub fn remove(secrets: &Secrets) {
    secrets.remove(Secret::Token);
}

/// A token's secret as Folio issues them (backend/tokens/secret.ts): `flpat_` and 46 letters and
/// digits (40 random, a 6-character checksum).
pub fn looks_like_secret(secret: &str) -> bool {
    secret.strip_prefix("flpat_").is_some_and(|rest| rest.len() == 46 && rest.bytes().all(|b| b.is_ascii_alphanumeric()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_credential_survives_a_round_trip() {
        let dir = std::env::temp_dir().join(format!("folio-credential-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let secrets = Secrets::in_file(dir.join("credential.json"));
        let credential = Credential {
            token_id: "6f1c2f9e-0000-4000-8000-000000000001".into(),
            username: "ada".into(),
            expires_at: Some("2027-03-31T00:00:00.000Z".into()),
            permissions: serde_json::json!({ "docs": "read" }),
            secret: format!("flpat_{}", "a".repeat(46)),
        };
        save(&secrets, &credential).unwrap();
        assert_eq!(load(&secrets), Some(credential));
        remove(&secrets);
        assert_eq!(load(&secrets), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn secrets_are_recognized() {
        assert!(looks_like_secret(&format!("flpat_{}", "Ab3".repeat(15) + "x")));
        assert!(!looks_like_secret("flpat_short"));
        assert!(!looks_like_secret(&format!("ghp_{}", "a".repeat(46))));
        assert!(!looks_like_secret(&format!("flpat_{}", "-".repeat(46))));
    }
}
