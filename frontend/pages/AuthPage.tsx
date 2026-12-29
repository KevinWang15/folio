import type { ReactNode } from 'react'
import { LanguageSelect } from '../i18n/LanguageSelect.tsx'
import { Backdrop } from '../ui/Backdrop.tsx'
import { FolioMark } from '../ui/index.ts'
import { ThemeToggle } from '../workspace/ThemeToggle.tsx'

/**
 * A page outside Folio's frame, such as sign-in or an invitation: Folio's mark and the content on one card
 * over the backdrop. `controls` puts a language menu and a theme switch in the corner.
 */
export function AuthPage({ controls = [], children }: {
  controls?: readonly ('language' | 'theme')[]
  children: ReactNode
}) {
  return (
    <main className="fl-auth-page">
      <Backdrop />
      {controls.length > 0 && (
        <div className="fl-auth-page__theme">
          {controls.includes('language') && <LanguageSelect />}
          {controls.includes('theme') && <ThemeToggle size="md" />}
        </div>
      )}
      <div className="fl-auth-page__card">
        <div className="fl-auth-page__brand"><FolioMark size={32} /> Folio</div>
        {children}
      </div>
    </main>
  )
}
