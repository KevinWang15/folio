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

export interface AiProviderConfig {
  apiUrl: string
  apiKey: string
  model: string
}

export interface AiStatusResponse {
  serverConfigured: boolean
  serverModel: string | null
  userConfigured: boolean
  userModel: string | null
  ready: boolean
}

export interface AskToolCallTrace {
  id: string
  name: string
  input: unknown
  output?: unknown
  error?: string
}

export interface AskCitation {
  documentId: string
  title: string
  spaceName: string
  excerpt?: string
}

export interface AskPatchProposal {
  documentId: string
  title: string
  patch: string
  summary: string
}

export interface AskMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
  toolCalls?: AskToolCallTrace[]
  citations?: AskCitation[]
  patches?: AskPatchProposal[]
}

export interface AskConversation {
  id: string
  documentId: string | null
  title: string
  messages: AskMessage[]
  updatedAt: string
}

export interface AskChatRequest {
  conversationId?: string
  prompt: string
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
  scope?: 'all' | 'space' | 'document'
  documentId?: string
  spaceId?: string
  systemPromptExtra?: string
  overrideConfig?: Partial<AiProviderConfig>
}

export interface InlineAiRequest {
  action: InlineAiAction
  documentId?: string
  documentTitle?: string
  selectedText?: string
  surroundingText?: string
  customPrompt?: string
  overrideConfig?: Partial<AiProviderConfig>
}

export type AiStreamEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-start'; id: string; name: string; input: unknown }
  | { type: 'tool-end'; id: string; name: string; output?: unknown; error?: string }
  | { type: 'citation'; citation: AskCitation }
  | { type: 'patch'; patch: AskPatchProposal }
  | { type: 'done'; text: string }
  | { type: 'error'; error: string }

export const AI_STATUS_PATH = '/api/ai/status'
export const AI_CHAT_PATH = '/api/ai/chat'
export const AI_INLINE_PATH = '/api/ai/inline'
export const AI_CONVERSATIONS_PATH = '/api/ai/conversations'
