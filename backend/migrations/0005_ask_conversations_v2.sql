-- Upgrade ask_conversations to store full branching conversation trees (matching @kevinwang15/byok-ai ConversationStore).
DROP TABLE IF EXISTS ask_conversations;

CREATE TABLE ask_conversations (
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  id         text NOT NULL CHECK (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  title      text NOT NULL DEFAULT '' CHECK (char_length(title) <= 200),
  draft      text NOT NULL DEFAULT '' CHECK (char_length(draft) <= 20000),
  messages   jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(messages) = 'array'),
  head_id    text,
  updated_at bigint NOT NULL CHECK (updated_at >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

CREATE INDEX ask_conversations_user_recent ON ask_conversations (user_id, updated_at DESC, id DESC);
