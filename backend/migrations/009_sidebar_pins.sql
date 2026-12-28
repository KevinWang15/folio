-- Personal shortcuts are independent of shared space ordering and favorites.
CREATE TABLE sidebar_pins (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, document_id)
);
CREATE INDEX sidebar_pins_document ON sidebar_pins(document_id);
