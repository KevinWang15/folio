-- Trash follows the original parent edges and grant exclusions. Ordinary
-- requests traverse only the active tree.
DROP FUNCTION document_scope_ids(uuid, text, uuid[]);
DROP INDEX documents_space_parent;
CREATE INDEX documents_space_parent ON documents (space_id, parent_id, sort_order);

-- The same current tree snapshot drives request checks, lists and search.
-- Keep exact grants cheap, and prune whole excluded branches during traversal.
CREATE FUNCTION document_scope_ids(root_id uuid, coverage text, excluded uuid[], include_trash boolean DEFAULT false)
RETURNS uuid[] LANGUAGE sql STABLE STRICT AS $$
  SELECT CASE WHEN coverage = 'self' THEN ARRAY[root_id] ELSE ARRAY(
    WITH RECURSIVE pages(id, space_id) AS (
      SELECT id, space_id FROM documents
       WHERE id = root_id AND (include_trash OR trashed_at IS NULL)
      UNION
      SELECT d.id, d.space_id FROM documents d
        JOIN pages p ON d.parent_id = p.id AND d.space_id = p.space_id
       WHERE (include_trash OR d.trashed_at IS NULL) AND NOT (d.id = ANY(excluded))
         AND (coverage <> 'children' OR p.id = root_id)
    )
    SELECT id FROM pages WHERE coverage = 'subtree' OR id <> root_id
  ) END
$$;
