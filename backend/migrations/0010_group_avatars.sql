-- 0010: Group avatars and 64-bit attachment sizes for streaming uploads up to 500 MB.

ALTER TABLE groups
  ADD COLUMN IF NOT EXISTS avatar_id uuid REFERENCES attachments (id) ON DELETE SET NULL;

ALTER TABLE attachments
  ALTER COLUMN size_bytes TYPE bigint;
