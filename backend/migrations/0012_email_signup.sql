-- Preserve the provisioning source independently of later edits to the email.
-- Only verified addresses are login aliases. Existing unverified profile emails
-- can be shared, so a uniqueness constraint over every user would break upgrades.
ALTER TABLE users
  ADD COLUMN self_registered boolean NOT NULL DEFAULT false,
  ADD COLUMN email_verified_at timestamptz;
CREATE UNIQUE INDEX users_verified_email ON users (lower(email)) WHERE email_verified_at IS NOT NULL;
CREATE INDEX users_email_lookup ON users (lower(trim(email))) WHERE email IS NOT NULL;

-- One durable delivery job and one active challenge per normalized address.
-- No account, password, role or session exists until the link is redeemed.
CREATE TABLE signup_requests (
  email text PRIMARY KEY,
  requested_at timestamptz NOT NULL DEFAULT now(),
  window_start timestamptz NOT NULL DEFAULT now(),
  sends integer NOT NULL DEFAULT 1,
  next_attempt_at timestamptz DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  token_hash bytea UNIQUE,
  expires_at timestamptz
);
CREATE INDEX signup_delivery ON signup_requests (next_attempt_at) WHERE next_attempt_at IS NOT NULL;
