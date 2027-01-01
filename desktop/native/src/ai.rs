//! The person's Ask AI connection, as Folio keeps it for them (shared/ai.ts `StoredAiKey`): which
//! provider, its API base URL, the key and the model. The window reads it with its session
//! (`GET /api/ai/keys`) and hands it over (`ai.set`), or says there is none (`ai.clear`); it is
//! kept as a secret (secrets.rs) and, like the token, never read back over the socket. Signing
//! out forgets it.
//!
//! The providers are Folio's (frontend/assistant/providers.ts): the workspace gateway and any
//! OpenAI-compatible API (OpenAI's Chat Completions), Anthropic, and Google Gemini, which are
//! gpui's presets `compatible`, `anthropic` and `google`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::secrets::{Secret, Secrets};

/// shared/ai.ts limits.
const KEY_MAX: usize = 512;
const BASE_URL_MAX: usize = 500;
const MODEL_MAX: usize = 200;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Provider {
    /// The workspace's LLM gateway (`workspace-gateway`): OpenAI-compatible at its base URL.
    Gateway,
    /// Any OpenAI-compatible API (`compatible`).
    Compatible,
    Anthropic,
    Google,
}

impl Provider {
    fn of(id: &str) -> Option<Provider> {
        Some(match id {
            "workspace-gateway" => Provider::Gateway,
            "compatible" => Provider::Compatible,
            "anthropic" => Provider::Anthropic,
            "google" => Provider::Google,
            _ => return None,
        })
    }

    /// gpui's preset (`gpui::components::ai::default_providers`) that talks this provider's API.
    pub fn preset(&self) -> &'static str {
        match self {
            Provider::Gateway | Provider::Compatible => "compatible",
            Provider::Anthropic => "anthropic",
            Provider::Google => "google",
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub provider_id: String,
    pub base_url: String,
    pub api_key: String,
    /// Empty: the first model the API lists (OpenAI-compatible), or the preset's.
    pub model: String,
}

impl std::fmt::Debug for Connection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Connection").field("provider_id", &self.provider_id).field("base_url", &self.base_url).field("model", &self.model).finish_non_exhaustive()
    }
}

/// An API base URL Folio accepts (frontend/assistant/probe.ts validateEndpointUrl): HTTPS, or
/// HTTP to this computer, with no credentials in it.
pub fn valid_base_url(url: &str) -> bool {
    let (https, rest) = match (url.strip_prefix("https://"), url.strip_prefix("http://")) {
        (Some(rest), _) => (true, rest),
        (None, Some(rest)) => (false, rest),
        _ => return false,
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') || url.contains(char::is_whitespace) {
        return false;
    }
    let host = if authority.starts_with('[') { authority.split(']').next().map(|h| format!("{h}]")).unwrap_or_default() } else { authority.split(':').next().unwrap_or("").to_string() };
    https || matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]")
}

impl Connection {
    /// `ai.set`'s params, checked as Folio checks what it stores.
    pub fn from_params(params: &Value) -> Result<Connection, String> {
        let field = |name: &str| params.get(name).and_then(Value::as_str).map(str::trim).unwrap_or("").to_string();
        let connection = Connection { provider_id: field("providerId"), base_url: field("baseUrl").trim_end_matches('/').to_string(), api_key: field("apiKey"), model: field("model") };
        let provider = Provider::of(&connection.provider_id).ok_or_else(|| format!("unknown provider {:?}", connection.provider_id))?;
        if !valid_base_url(&connection.base_url) || connection.base_url.len() > BASE_URL_MAX {
            return Err("baseUrl isn't an API address Folio accepts (HTTPS, or HTTP for localhost)".into());
        }
        if connection.api_key.len() > KEY_MAX || connection.model.len() > MODEL_MAX {
            return Err("apiKey or model is too long".into());
        }
        if connection.api_key.is_empty() && provider != Provider::Compatible {
            return Err("apiKey is required".into());
        }
        Ok(connection)
    }

    pub fn provider(&self) -> Provider {
        Provider::of(&self.provider_id).unwrap_or(Provider::Compatible)
    }

    /// The preset's field values for `model` (gpui's `ProviderValues`).
    pub fn values(&self, model: &str) -> BTreeMap<String, String> {
        let mut values = BTreeMap::from([("apiKey".to_string(), self.api_key.clone())]);
        if !model.is_empty() {
            values.insert("model".into(), model.into());
        }
        if self.provider().preset() == "compatible" {
            values.insert("baseURL".into(), self.base_url.clone());
        }
        values
    }
}

/// Of an OpenAI-compatible `GET /models` answer, the model to ask when none was chosen: the
/// first chat model listed, one without a vendor prefix before those with one (the site's
/// `listedModels`).
pub fn first_listed_model(answer: &Value) -> Option<String> {
    let ids: Vec<&str> = answer["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| m["id"].as_str())
        .filter(|id| !["embed", "whisper", "tts", "dall-e", "moderation", "rerank"].iter().any(|not| id.contains(not)))
        .collect();
    ids.iter().find(|id| !id.contains('/')).or(ids.first()).map(|id| id.to_string())
}

/// The connection in use, shared by the socket's threads (which set it) and Ask AI (which reads it).
#[derive(Clone, Default)]
pub struct Ai(Arc<Mutex<Option<Connection>>>);

impl Ai {
    #[cfg(test)]
    pub fn load(secrets: &Secrets) -> Ai {
        let ai = Ai::default();
        ai.reload(secrets);
        ai
    }

    /// The connection `secrets` keep, from now on.
    pub fn reload(&self, secrets: &Secrets) {
        let connection = secrets.load(Secret::Ai).and_then(|blob| serde_json::from_slice(&blob).map_err(|e| log::warn!("the stored AI connection isn't valid: {e}")).ok());
        *self.0.lock().unwrap_or_else(|p| p.into_inner()) = connection;
    }

    pub fn get(&self) -> Option<Connection> {
        self.0.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    /// Keeps `connection` (or forgets it) here and in `secrets`.
    pub fn set(&self, secrets: &Secrets, connection: Option<Connection>) -> anyhow::Result<()> {
        match &connection {
            Some(c) => secrets.save(Secret::Ai, &serde_json::to_vec(c)?)?,
            None => secrets.remove(Secret::Ai),
        }
        *self.0.lock().unwrap_or_else(|p| p.into_inner()) = connection;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn connections_are_checked_as_folio_checks_them() {
        let gateway = Connection::from_params(&json!({ "providerId": "workspace-gateway", "baseUrl": "https://gw.example.com/v1/", "apiKey": "sk-1", "model": "" })).unwrap();
        assert_eq!(gateway.provider(), Provider::Gateway);
        assert_eq!(gateway.base_url, "https://gw.example.com/v1");
        assert_eq!(gateway.values("fast")["baseURL"], "https://gw.example.com/v1");
        assert_eq!(gateway.values("fast")["model"], "fast");

        let local = Connection::from_params(&json!({ "providerId": "compatible", "baseUrl": "http://localhost:11434/v1", "apiKey": "", "model": "llama3.2" })).unwrap();
        assert_eq!(local.provider().preset(), "compatible");
        let claude = Connection::from_params(&json!({ "providerId": "anthropic", "baseUrl": "https://api.anthropic.com", "apiKey": "sk-ant", "model": "claude-sonnet-4-5" })).unwrap();
        assert_eq!(claude.provider().preset(), "anthropic");
        assert!(!claude.values("claude-sonnet-4-5").contains_key("baseURL"));

        for bad in [
            json!({ "providerId": "openai", "baseUrl": "https://api.openai.com/v1", "apiKey": "k", "model": "" }),
            json!({ "providerId": "compatible", "baseUrl": "http://10.0.0.5/v1", "apiKey": "k", "model": "" }),
            json!({ "providerId": "compatible", "baseUrl": "https://me:pw@x.org/v1", "apiKey": "k", "model": "" }),
            json!({ "providerId": "google", "baseUrl": "https://generativelanguage.googleapis.com", "apiKey": "", "model": "" }),
        ] {
            assert!(Connection::from_params(&bad).is_err(), "{bad}");
        }
        assert!(!format!("{gateway:?}").contains("sk-1"), "the key stays out of logs");
    }

    #[test]
    fn an_unchosen_model_is_the_first_chat_model_listed() {
        let answer = json!({ "data": [{ "id": "text-embedding-3-small" }, { "id": "openai/gpt-4o" }, { "id": "fast" }] });
        assert_eq!(first_listed_model(&answer).as_deref(), Some("fast"));
        assert_eq!(first_listed_model(&json!({ "data": [{ "id": "vendor/model" }] })).as_deref(), Some("vendor/model"));
        assert_eq!(first_listed_model(&json!({ "data": [] })), None);
    }

    #[test]
    fn the_connection_is_kept_as_a_secret() {
        let dir = std::env::temp_dir().join(format!("folio-ai-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let secrets = Secrets::in_file(dir.join("credential.json"));
        let ai = Ai::load(&secrets);
        assert!(ai.get().is_none());
        let c = Connection { provider_id: "google".into(), base_url: "https://generativelanguage.googleapis.com".into(), api_key: "AIza".into(), model: String::new() };
        ai.set(&secrets, Some(c.clone())).unwrap();
        assert_eq!(Ai::load(&secrets).get(), Some(c));
        ai.set(&secrets, None).unwrap();
        assert!(Ai::load(&secrets).get().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
