-- 006: Zero-data Web Push desktop notifications (RFC 8292 VAPID).
-- Self-generated singleton ECDSA P-256 VAPID keypair and per-browser push endpoints.
-- External push relays only receive an empty wake-up ping; browsers fetch formatted
-- notifications directly from Folio using their authenticated session cookie.

CREATE TABLE web_push_vapid (
  id smallint PRIMARY KEY CHECK (id = 1),
  public_key text NOT NULL,
  private_key_pem text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE CHECK (length(endpoint) > 0 AND length(endpoint) <= 2048),
  user_agent text NOT NULL DEFAULT '' CHECK (length(user_agent) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_pushed_at timestamptz
);

CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (user_id);
