import { msg } from '../i18n/messages.ts'
import { PLUGIN_SAFE_MODE_PARAM } from '#shared/plugins.ts'
import { hasActivePluginsFlag } from '../plugins/registry.ts'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { withBase } from '../lib/base.ts'
import { Button } from './Primitives.tsx'

interface Props {
  children: ReactNode
  label?: string
}

interface State {
  error: Error | null
}

/** Shows a render error in the app or the editor as a message with a way out, instead of a blank page. */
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

    return (
      <main className="fl-auth-page" role="alert">
        <div className="fl-auth-page__card">
          <h1 className="fl-auth-page__title">{msg('Something went wrong')}</h1>
          <p className="fl-muted fl-small fl-selectable">
            {error.message || msg('An unexpected rendering error occurred.')}
          </p>
          <div className="fl-row fl-row--wrap">
            <Button variant="primary" onClick={this.reset}>{msg('Try again')}</Button>
            <Button onClick={() => window.location.reload()}>{msg('Reload page')}</Button>
            {hasActivePluginsFlag() && (
              <a className="fl-btn fl-btn--ghost" href={withBase(`/plugins?${PLUGIN_SAFE_MODE_PARAM}=1`)}>
                {msg('Open plugins in safe mode')}</a>
            )}
          </div>
        </div>
      </main>
    )
  }
}
