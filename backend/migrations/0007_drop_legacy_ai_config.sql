-- Drop obsolete plaintext server-proxy AI config column superseded by browser-direct BYOK keys (`user_ai_keys`).
ALTER TABLE user_settings DROP COLUMN IF EXISTS ai_config;
