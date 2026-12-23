-- Cascade-delete document attachments when a document or its space is permanently deleted,
-- preventing orphaned `document_id IS NULL` rows from falling back to uploader-owned access.
ALTER TABLE attachments
  DROP CONSTRAINT IF EXISTS attachments_document_id_fkey,
  ADD CONSTRAINT attachments_document_id_fkey
    FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE;
