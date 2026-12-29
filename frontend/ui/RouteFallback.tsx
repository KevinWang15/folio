import type { ReactNode } from 'react'
import { LoadingStatus } from './Primitives.tsx'

/** What a page shows while it, or what it needs, is still loading. */
export function RouteFallback({ children }: { children: ReactNode }) {
  return (
    <div className="fl-route-loading">
      <LoadingStatus>{children}</LoadingStatus>
    </div>
  )
}
