import { createContext, useContext, type MouseEvent } from 'react'
import type { ToolSet } from 'ai'
import type { IconName } from '../ui/index.ts'
import type { AssistantProvider } from './providers.ts'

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
  providers?: AssistantProvider[]
  tools?: PageTools
  copy: ChatCopy
  isPage?: (path: string) => boolean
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

/** How far one answer of Ask AI may go: in general, and while co-authoring the open document. */
export const ASK_LIMITS = { maxSteps: 20, maxOutputTokens: 8192, maxToolCalls: 40 } as const
export const COAUTHOR_LIMITS = { maxSteps: 30, maxOutputTokens: 16384, maxToolCalls: 60 } as const
