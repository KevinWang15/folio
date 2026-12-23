import type { Conversation, ConversationStore } from '@kevinwang15/byok-ai'
import {
  AI_CONVERSATIONS_PATH,
  aiConversationPath,
  type AskConversationsResponse,
  type SaveAskConversation,
} from '#shared/ai.ts'
import { api } from '../api.ts'

/**
 * Server-backed `@kevinwang15/byok-ai` ConversationStore persisted per signed-in user
 * (`GET / PUT / DELETE /api/ai/conversations`), preserving full branching message trees.
 */
export function createServerConversationStore(): ConversationStore {
  return {
    async load() {
      const body = await api<AskConversationsResponse>(AI_CONVERSATIONS_PATH, { cache: 'no-store' })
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
      await api<void>(aiConversationPath(conversation.id), {
        method: 'PUT',
        body: payload,
      })
    },

    async delete(id) {
      await api<void>(aiConversationPath(id), { method: 'DELETE' })
    },
  }
}
