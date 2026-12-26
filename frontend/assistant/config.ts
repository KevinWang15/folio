import { createContext, useContext, type MouseEvent } from 'react'
import type { ToolSet } from 'ai'
import type { IconName } from '../ui/icons.ts'
import type { AssistantProvider } from './gateway.ts'

export interface PageTool {
  tool: ToolSet[string]
  label: string
  edits?: boolean
}

export type PageTools = Readonly<Record<string, PageTool>>

interface ChatCopy {
  heading: string
  intro: string
  placeholder: string
  suggestions: readonly { icon: IconName; label: string; prompt: string }[]
  history?: { title: string; description: string; empty: string }
}

export interface AssistantConfig {
  id: string
  storagePrefix: string
  title: string
  subtitle?: string
  systemPrompt: string
  providers?: AssistantProvider[]
  tools?: PageTools
  workspace?: boolean
  images?: boolean
  addFromPage?: boolean
  maxSteps?: number
  maxOutputTokens?: number
  maxToolCalls?: number
  copy: ChatCopy
  isPage?: (path: string) => boolean
  basePath?: string
  onOpenLink?: (href: string, event: MouseEvent<HTMLElement>) => void
}

interface AssistantContextValue {
  config: AssistantConfig
  providers: AssistantProvider[]
  navigated: () => void
}

export const AssistantContext = createContext<AssistantContextValue | null>(null)

export function useAssistant(): AssistantContextValue {
  const value = useContext(AssistantContext)
  if (!value) throw new Error('useAssistant must be used inside AssistantContext')
  return value
}

export const ASK_LIMITS = { maxSteps: 20, maxOutputTokens: 8192, maxToolCalls: 40 } as const
export const BUILD_LIMITS = { maxSteps: 30, maxOutputTokens: 16384, maxToolCalls: 60 } as const
