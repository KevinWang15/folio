-- User deactivation lifecycle & targeted operational indexes.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS disabled_at timestamptz;

CREATE INDEX IF NOT EXISTS audit_log_target_idx
  ON audit_log (target_type, target_id, created_at DESC)
  WHERE target_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS documents_trashed_idx
  ON documents (trashed_at DESC)
  WHERE trashed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS notifications_unread_idx
  ON notifications (user_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS attachments_owner_idx
  ON attachments (owner_id);
