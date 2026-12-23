import type { Conversation, ConversationStore } from '@kevinwang15/byok-ai'
import {
  AI_CONVERSATIONS_PATH,
  aiConversationPath,
  type AskConversationsResponse,
  type SaveAskConversation,
} from '#shared/ai.ts'
import { rawFetch } from '../api.ts'

/**
 * Server-backed `@kevinwang15/byok-ai` ConversationStore persisted per signed-in user
 * (`GET / PUT / DELETE /api/ai/conversations`), preserving full branching message trees.
 */
export function createServerConversationStore(): ConversationStore {
  return {
    async load() {
      const response = await rawFetch(AI_CONVERSATIONS_PATH, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body = (await response.json()) as AskConversationsResponse
      return { conversations: body.conversations as unknown as Conversation[] }
    },

    async save(conversation) {
      const payload: SaveAskConversation = {
        title: conversation.title,
        draft: conversation.draft,
        messages: conversation.messages as unknown as SaveAskConversation['messages'],
        headId: conversation.headId,
        updatedAt: Math.trunc(conversation.updatedAt),
      }
      const response = await rawFetch(aiConversationPath(conversation.id), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
    },

    async delete(id) {
      const response = await rawFetch(aiConversationPath(id), { method: 'DELETE' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
    },
  }
}
