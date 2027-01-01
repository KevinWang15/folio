//! Who the app is signed in as: the desktop token (credential.rs), whether the server still takes it,
//! and the name to show. Shared by the event loop, the search box, the notification poller and
//! the instance pipe's threads.

use std::sync::{Arc, Mutex};

use crate::credential::{Credential, Status};
use crate::results::Standing;

#[derive(Default)]
struct Inner {
    credential: Option<Credential>,
    /// False once the server refused the token.
    valid: bool,
    /// Their display name, once the server said it.
    name: Option<String>,
}

#[derive(Clone, Default)]
pub struct Account(Arc<Mutex<Inner>>);

impl Account {
    #[cfg(any(test, feature = "capture"))]
    pub fn new(credential: Option<Credential>) -> Self {
        Account(Arc::new(Mutex::new(Inner { valid: credential.is_some(), credential, name: None })))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The token to send, while the server takes it.
    pub fn token(&self) -> Option<String> {
        let inner = self.lock();
        inner.credential.as_ref().filter(|_| inner.valid).map(|c| c.secret.clone())
    }

    pub fn token_id(&self) -> Option<String> {
        self.lock().credential.as_ref().map(|c| c.token_id.clone())
    }

    pub fn standing(&self) -> Standing {
        let inner = self.lock();
        match (&inner.credential, inner.valid) {
            (None, _) => Standing::SignedOut,
            (Some(_), false) => Standing::Lapsed,
            (Some(_), true) => Standing::SignedIn,
        }
    }

    /// The name to show: their display name, or what they sign in with until the server said it.
    pub fn display_name(&self) -> Option<String> {
        let inner = self.lock();
        let credential = inner.credential.as_ref()?;
        Some(inner.name.clone().unwrap_or_else(|| credential.username.clone()))
    }

    pub fn status(&self) -> Option<Status> {
        let inner = self.lock();
        inner.credential.as_ref().map(|c| Status {
            token_id: c.token_id.clone(),
            username: c.username.clone(),
            expires_at: c.expires_at.clone(),
            permissions: c.permissions.clone(),
            valid: inner.valid,
        })
    }

    pub fn set(&self, credential: Option<Credential>, name: Option<String>) {
        let mut inner = self.lock();
        inner.valid = credential.is_some();
        inner.credential = credential;
        inner.name = name;
    }

    pub fn set_name(&self, name: String) {
        self.lock().name = Some(name);
    }

    /// The server refused `secret`: true if that is still the token in use (so this changed it).
    pub fn lapse(&self, secret: &str) -> bool {
        let mut inner = self.lock();
        let current = inner.credential.as_ref().is_some_and(|c| c.secret == secret) && inner.valid;
        if current {
            inner.valid = false;
        }
        current
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn credential(secret: &str) -> Credential {
        Credential { token_id: "t1".into(), username: "ada".into(), expires_at: None, permissions: serde_json::Value::Null, secret: secret.into() }
    }

    #[test]
    fn a_refused_token_lapses_once_and_only_if_it_is_still_the_one() {
        let account = Account::new(Some(credential("a")));
        assert_eq!(account.standing(), Standing::SignedIn);
        assert!(!account.lapse("old"));
        assert!(account.lapse("a"));
        assert!(!account.lapse("a"));
        assert_eq!(account.standing(), Standing::Lapsed);
        assert_eq!(account.token(), None);
        assert!(!account.status().unwrap().valid);
        account.set(Some(credential("b")), Some("Ada Lovelace".into()));
        assert_eq!(account.token().as_deref(), Some("b"));
        assert_eq!(account.display_name().as_deref(), Some("Ada Lovelace"));
        account.set(None, None);
        assert_eq!(account.standing(), Standing::SignedOut);
    }
}
