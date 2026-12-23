export type InlineAiAction =
  | 'summarize'
  | 'action-items'
  | 'polish'
  | 'fix-grammar'
  | 'shorter'
  | 'longer'
  | 'translate-en'
  | 'translate-zh'
  | 'translate-ja'
  | 'continue'
  | 'outline'
  | 'custom'

export interface AiGatewayPublicConfig {
  name: string
  url: string
  models: string[]
  mcpUrl?: string
}

export interface AiClientConfigResponse {
  gateway: AiGatewayPublicConfig | null
}

/** Per-user server-stored AI connection key; the browser connects directly to the LLM endpoint. */
export interface StoredAiKey {
  providerId: string
  baseUrl: string
  apiKey: string
  model: string | null
  createdAt: string
  updatedAt: string
}

export interface AiKeyResponse {
  key: StoredAiKey | null
}

export interface SaveAiKeyInput {
  providerId: string
  baseUrl: string
  apiKey: string
  model: string
}

export interface UpdateAiKeyModelInput {
  model: string | null
}

/** Branching conversation format persisted on the server for @kevinwang15/byok-ai ConversationStore. */
export interface StoredAskMessage {
  message: Record<string, unknown>
  parentId: string | null
}

export interface StoredAskConversation {
  id: string
  title: string
  draft: string
  messages: StoredAskMessage[]
  headId: string | null
  updatedAt: number
}

export type SaveAskConversation = Omit<StoredAskConversation, 'id'>

export interface AskConversationsResponse {
  conversations: StoredAskConversation[]
}

export const AI_KEY_VALUE_MAX = 512
export const AI_KEY_BASE_URL_MAX = 500
export const AI_KEY_MODEL_MAX = 200
export const ASK_CONVERSATION_ID_PATTERN = '^[A-Za-z0-9_-]{1,64}$'
export const ASK_CONVERSATION_TITLE_MAX = 200
export const ASK_CONVERSATION_DRAFT_MAX = 20_000
export const ASK_CONVERSATION_LIST_LIMIT = 50
export const ASK_CONVERSATION_MAX_BYTES = 4 * 1024 * 1024

export const AI_CONFIG_PATH = '/api/ai/config'
export const AI_KEYS_PATH = '/api/ai/keys'
export const AI_CONVERSATIONS_PATH = '/api/ai/conversations'
export const aiConversationPath = (id: string) => `${AI_CONVERSATIONS_PATH}/${encodeURIComponent(id)}`
