-- Existing links and grants stay on exactly their original page.
ALTER TABLE bindings
  ADD COLUMN document_reach text NOT NULL DEFAULT 'self'
    CHECK (document_reach IN ('self','children','descendants','subtree')),
  ADD COLUMN excluded_ids uuid[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT document_reach_target CHECK (
    (document_id IS NOT NULL AND document_reach <> 'self')
    OR (document_reach = 'self' AND cardinality(excluded_ids) = 0)
  );
-- Grants with different coverage can be revoked independently.
DROP INDEX bindings_unique;
CREATE UNIQUE INDEX bindings_unique ON bindings
  (subject, user_id, group_id, role_id, node_id, reach, space_id, document_id, document_reach, excluded_ids)
  NULLS NOT DISTINCT;

-- Preserve review rights and their original conditions on custom reader roles.
UPDATE roles r SET permissions = permissions || (
  SELECT jsonb_agg(p || '{"capability":"doc.review"}'::jsonb)
    FROM jsonb_array_elements(r.permissions) p WHERE p->>'capability' = 'doc.read'
) WHERE NOT system AND permissions @> '[{"capability":"doc.read"}]'::jsonb;

ALTER TABLE share_links
  ADD COLUMN document_reach text NOT NULL DEFAULT 'self' CHECK (document_reach IN ('self','subtree')),
  ADD COLUMN excluded_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN include_review boolean NOT NULL DEFAULT true;

-- The same current tree snapshot drives request checks, lists and search.
-- Keep exact grants cheap, and prune whole excluded branches during traversal.
CREATE FUNCTION document_scope_ids(root_id uuid, coverage text, excluded uuid[])
RETURNS uuid[] LANGUAGE sql STABLE STRICT AS $$
  SELECT CASE WHEN coverage = 'self' THEN ARRAY[root_id] ELSE ARRAY(
    WITH RECURSIVE pages(id, space_id) AS (
      SELECT id, space_id FROM documents
       WHERE id = root_id AND trashed_at IS NULL
      UNION
      SELECT d.id, d.space_id FROM documents d
        JOIN pages p ON d.parent_id = p.id AND d.space_id = p.space_id
       WHERE d.trashed_at IS NULL AND NOT (d.id = ANY(excluded))
         AND (coverage <> 'children' OR p.id = root_id)
    )
    SELECT id FROM pages WHERE coverage = 'subtree' OR id <> root_id
  ) END
$$;

CREATE TABLE document_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  email text NOT NULL,
  token_hash bytea NOT NULL UNIQUE,
  invited_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('viewer','commenter','editor')),
  document_reach text NOT NULL CHECK (document_reach IN ('self','subtree')),
  excluded_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  closed_at timestamptz,
  accepted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  sent_at timestamptz
);
CREATE UNIQUE INDEX document_invitations_pending ON document_invitations (document_id,email) WHERE closed_at IS NULL;
CREATE INDEX document_invitations_email ON document_invitations (email, created_at);
CREATE INDEX document_invitations_sender ON document_invitations (invited_by, created_at);
