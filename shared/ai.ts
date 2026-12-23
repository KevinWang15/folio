export interface AiProviderConfig {
  apiUrl: string
  apiKey: string
  model: string
}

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

export interface InlineAiRequest {
  action: InlineAiAction
  documentId?: string
  documentTitle?: string
  selectedText: string
  surroundingText?: string
  customPrompt?: string
  overrideConfig?: Partial<AiProviderConfig>
}

export interface AiStatusResponse {
  serverConfigured: boolean
  serverModel: string | null
  userConfigured: boolean
  userModel: string | null
  ready: boolean
}

export type InlineAiStreamEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'error'; error: string }
  | { type: 'done'; text: string }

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

export const ASK_CONVERSATION_ID_PATTERN = '^[A-Za-z0-9_-]{1,64}$'
export const ASK_CONVERSATION_TITLE_MAX = 200
export const ASK_CONVERSATION_DRAFT_MAX = 20_000
export const ASK_CONVERSATION_LIST_LIMIT = 50
export const ASK_CONVERSATION_MAX_BYTES = 4 * 1024 * 1024

export const AI_PROXY_BASE_PATH = '/api/ai/v1'
export const AI_INLINE_PATH = '/api/ai/inline'
export const AI_STATUS_PATH = '/api/ai/status'
export const AI_CONVERSATIONS_PATH = '/api/ai/conversations'
export const aiConversationPath = (id: string) => `${AI_CONVERSATIONS_PATH}/${encodeURIComponent(id)}`
