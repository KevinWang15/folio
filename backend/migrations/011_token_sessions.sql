-- A browser session made from a personal access token (POST /api/session/token) keeps that token's
-- permissions and ends with it: revoking or deleting the token deletes its sessions.
ALTER TABLE sessions ADD COLUMN token_id uuid REFERENCES personal_access_tokens (id) ON DELETE CASCADE;
CREATE INDEX sessions_token_id ON sessions (token_id) WHERE token_id IS NOT NULL;
