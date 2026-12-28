import { msg } from '../i18n/messages.ts'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { withBase } from '../lib/base.ts'

interface Props {
  children: ReactNode
  fallback?: (error: Error, reset: () => void) => ReactNode
  label?: string
}

interface State {
  error: Error | null
}

/**
 * Reusable React error boundary so uncaught render errors in pages, the editor,
 * or plugin render slots fail cleanly instead of white-screening the entire app.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[folio:${this.props.label ?? 'app'}] Uncaught render error:`, error, info.componentStack)
  }

  private reset = () => {
    this.setState({ error: null })
  }

  override render() {
    const { error } = this.state
    if (!error) return this.props.children
    if (this.props.fallback) return this.props.fallback(error, this.reset)

    return (
      <main className="fl-auth-page" role="alert">
        <div className="fl-auth-page__card">
          <h1 style={{ fontSize: '1.2rem', fontWeight: 680 }}>{msg('Something went wrong')}</h1>
          <p className="fl-muted fl-small">
            {error.message || msg('An unexpected rendering error occurred.')}
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="fl-btn fl-btn--primary" onClick={this.reset}>
              {msg('Try again')}</button>
            <button type="button" className="fl-btn" onClick={() => window.location.reload()}>
              {msg('Reload page')}</button>
            <a className="fl-btn fl-btn--ghost" href={withBase('/plugins')}>
              {msg('Plugin safe mode')}</a>
          </div>
        </div>
      </main>
    )
  }
}
