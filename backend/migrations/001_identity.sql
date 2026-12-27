CREATE TABLE org_nodes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id  uuid REFERENCES org_nodes (id) ON DELETE RESTRICT,
  name       text NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 100),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX org_nodes_single_root ON org_nodes ((true)) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX org_nodes_sibling_name ON org_nodes (parent_id, lower(name)) WHERE parent_id IS NOT NULL;

INSERT INTO org_nodes (parent_id, name) VALUES (NULL, 'Company');

CREATE FUNCTION org_root() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM org_nodes WHERE parent_id IS NULL LIMIT 1
$$;

-- Users, multi-method authentication (OIDC SSO + local scrypt passwords),
-- sliding sessions with admin impersonation, and personal access tokens.

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text NOT NULL CHECK (length(trim(name)) > 0),
  username          text NOT NULL CHECK (length(trim(username)) > 0),
  email             text,
  given_name        text CHECK (given_name IS NULL OR length(trim(given_name)) > 0),
  avatar_id         uuid,
  org_node_id       uuid NOT NULL DEFAULT org_root() REFERENCES org_nodes (id) ON DELETE RESTRICT,
  self_registered   boolean NOT NULL DEFAULT false,
  email_verified_at timestamptz,
  disabled_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_signed_in_at timestamptz,
  last_active_at    timestamptz
);

CREATE INDEX users_org_node_id ON users (org_node_id);
CREATE UNIQUE INDEX users_username_lower ON users (lower(username));

CREATE TABLE user_identities (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider          text NOT NULL CHECK (provider IN ('oidc')),
  tenant_id         uuid NOT NULL,
  object_id         uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_signed_in_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, tenant_id, object_id)
);

CREATE INDEX user_identities_user_id ON user_identities (user_id);

CREATE TABLE user_passwords (
  user_id           uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  login_username    text NOT NULL CHECK (length(trim(login_username)) > 0),
  password_hash     text NOT NULL CHECK (length(password_hash) > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  last_signed_in_at timestamptz
);

CREATE UNIQUE INDEX user_passwords_login_username_lower ON user_passwords (lower(login_username));

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY CHECK (length(token_hash) = 32),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  acting_as  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days')
);

CREATE INDEX sessions_expires_at ON sessions (expires_at);
CREATE INDEX sessions_user_id ON sessions (user_id);

CREATE TABLE personal_access_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 100),
  description  text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  prefix       text NOT NULL,
  secret_hash  bytea NOT NULL UNIQUE CHECK (length(secret_hash) = 32),
  permissions  jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at   timestamptz,
  last_used_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX pat_user_id ON personal_access_tokens (user_id);

CREATE UNIQUE INDEX pat_user_name_lower
  ON personal_access_tokens (user_id, lower(name));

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
