import { createContext, useContext } from 'react'

export interface FieldIds {
  id: string
  describedBy?: string
  invalid?: boolean
}

export const FieldContext = createContext<FieldIds | null>(null)

export function useFieldIds(): FieldIds | null {
  return useContext(FieldContext)
}
