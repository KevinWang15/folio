-- Organization hierarchy, Wiki & Personal Spaces, nested Documents,
-- and role bindings (global, organization, space, document).

CREATE TABLE roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE CHECK (length(trim(name)) > 0 AND length(name) <= 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  system      boolean NOT NULL DEFAULT false,
  permissions jsonb NOT NULL CHECK (jsonb_typeof(permissions) = 'array' AND jsonb_array_length(permissions) > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE CHECK (length(trim(name)) > 0 AND length(name) <= 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE group_memberships (
  group_id   uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX group_memberships_user ON group_memberships (user_id);

CREATE TABLE group_managers (
  group_id   uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX group_managers_user ON group_managers (user_id);

CREATE TABLE spaces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE CHECK (length(trim(slug)) > 0 AND length(slug) <= 80),
  name        text NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  icon        text NOT NULL DEFAULT 'book-open',
  kind        text NOT NULL CHECK (kind IN ('wiki', 'personal')),
  org_node_id uuid REFERENCES org_nodes (id) ON DELETE RESTRICT,
  owner_id    uuid REFERENCES users (id) ON DELETE CASCADE,
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT spaces_kind_owner CHECK (
    (kind = 'personal' AND owner_id IS NOT NULL AND org_node_id IS NULL)
    OR (kind = 'wiki' AND org_node_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX spaces_personal_owner ON spaces (owner_id) WHERE kind = 'personal';
CREATE INDEX spaces_org_node ON spaces (org_node_id);

CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id    uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  parent_id   uuid REFERENCES documents (id) ON DELETE SET NULL,
  sort_order  double precision NOT NULL DEFAULT 0,
  title       text NOT NULL DEFAULT 'Untitled' CHECK (length(title) <= 240),
  icon        text,
  cover_url   text,
  doc_type    text NOT NULL DEFAULT 'doc' CHECK (doc_type IN ('doc', 'folder')),
  markdown    text NOT NULL DEFAULT '',
  yjs_state   bytea,
  yjs_epoch   integer NOT NULL DEFAULT 1,
  owner_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  word_count  integer NOT NULL DEFAULT 0,
  is_pinned   boolean NOT NULL DEFAULT false,
  trashed_at  timestamptz,
  trashed_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX documents_space_parent ON documents (space_id, parent_id, sort_order) WHERE trashed_at IS NULL;
CREATE INDEX documents_owner ON documents (owner_id);
CREATE INDEX documents_updated ON documents (updated_at DESC);

CREATE TABLE bindings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject     text NOT NULL CHECK (subject IN ('user', 'group', 'anyone')),
  user_id     uuid REFERENCES users (id) ON DELETE CASCADE,
  group_id    uuid REFERENCES groups (id) ON DELETE RESTRICT,
  role_id     uuid NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  node_id     uuid REFERENCES org_nodes (id) ON DELETE RESTRICT,
  reach       text CHECK (reach IN ('self', 'descendants', 'ancestors')),
  space_id    uuid REFERENCES spaces (id) ON DELETE CASCADE,
  document_id uuid REFERENCES documents (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),

  document_reach text NOT NULL DEFAULT 'self' CHECK (document_reach IN ('self','children','descendants','subtree')),
  excluded_ids uuid[] NOT NULL DEFAULT '{}',
  CONSTRAINT document_reach_target CHECK (
    (document_id IS NOT NULL AND document_reach <> 'self')
    OR (document_reach = 'self' AND cardinality(excluded_ids) = 0)
  ),
  CONSTRAINT bindings_subject CHECK (
    (subject = 'user') = (user_id IS NOT NULL)
    AND (subject = 'group') = (group_id IS NOT NULL)
  ),
  CONSTRAINT bindings_one_place CHECK (num_nonnulls(node_id, space_id, document_id) <= 1),
  CONSTRAINT bindings_org_reach CHECK ((node_id IS NULL) = (reach IS NULL))
);

CREATE UNIQUE INDEX bindings_unique
  ON bindings (subject, user_id, group_id, role_id, node_id, reach, space_id, document_id, document_reach, excluded_ids)
  NULLS NOT DISTINCT;
CREATE INDEX bindings_user ON bindings (user_id);
CREATE INDEX bindings_group ON bindings (group_id);
CREATE INDEX bindings_node ON bindings (node_id);
CREATE INDEX bindings_space ON bindings (space_id);
CREATE INDEX bindings_document ON bindings (document_id);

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
