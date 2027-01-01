import { msg } from '../i18n/messages.ts'
import { Link } from 'react-router'
import { inDesktopApp } from '../desktopApp.ts'
import { Alert, Badge, Button, Icon, Switch } from '../ui/index.ts'
import { useDesktopPush } from './useDesktopPush.ts'

interface DesktopPushControlProps {
  /** `card` for Settings; `footer` for the inline switch in the bell popover's footer. */
  variant: 'card' | 'footer'
}

/**
 * Opt-in desktop Web Push notification preference (Edge WNS, Chrome FCM, Safari APNs, Firefox).
 * Permission is only requested when the user explicitly toggles the switch on.
 */
export function DesktopPushControl({ variant }: DesktopPushControlProps) {
  const push = useDesktopPush({ toastErrors: variant === 'footer' })

  // In the desktop app's window the app shows notifications, and Settings → Desktop app controls them.
  if (inDesktopApp) {
    if (variant === 'footer') {
      return (
        <Link className="fl-push-footer" to="/settings/desktop">
          <Icon name="bell" size={13} />
          <span className="fl-push-footer__label">{msg('Alerts from the Folio app')}</span>
        </Link>
      )
    }
    return (
      <div className="fl-push-card fl-push-card--muted">
        <Icon name="bell" size={16} className="fl-faint" />
        <span className="fl-muted fl-small">
          {msg('The Folio app shows notifications on this computer.')}{' '}
          <Link to="/settings/desktop">{msg('Desktop app settings')}</Link>
        </span>
      </div>
    )
  }

  if (push.serverEnabled === false || !push.supported) {
    if (variant === 'footer') return null
    return (
      <div className="fl-push-card fl-push-card--muted">
        <Icon name="bell" size={16} className="fl-faint" />
        <span className="fl-muted fl-small">
          {push.supported
            ? msg('Desktop push notifications are disabled on this server.')
            : msg('Desktop push notifications require a modern browser over HTTPS or localhost.')}
        </span>
      </div>
    )
  }
  if (push.serverEnabled === null) return null

  if (variant === 'footer') {
    if (push.permission === 'denied') {
      return (
        <span
          className="fl-push-footer fl-faint"
          title={msg('Browser notifications are blocked for this site. Allow them in your browser site settings.')}
        >
          <Icon name="bell" size={13} />
          <span>{msg('Desktop alerts blocked')}</span>
        </span>
      )
    }
    return (
      <div className="fl-push-footer">
        <Switch
          size="sm"
          checked={push.subscribed}
          disabled={push.busy}
          label={msg('Desktop alerts')}
          onChange={next => { void push.toggle(next) }}
        />
        <span className="fl-push-footer__label">{msg('Desktop alerts')}</span>
      </div>
    )
  }

  return (
    <div className="fl-push-card" aria-label={msg('Desktop notifications')}>
      <div className="fl-push-card__row">
        <div className="fl-push-card__info">
          <div className={`fl-push-card__icon ${push.subscribed ? 'is-active' : ''}`}>
            <Icon name="bell" size={17} />
          </div>
          <div className="fl-grow">
            <div className="fl-row fl-row--wrap">
              <strong className="fl-push-card__title">{msg('Desktop notifications')}</strong>
              {push.subscribed && push.pushService && (
                <Badge tone="success">{msg('On via {service}', { service: push.pushService })}</Badge>
              )}
              {!push.subscribed && push.permission === 'denied' && (
                <Badge tone="warning">{msg('Blocked in browser')}</Badge>
              )}
            </div>
            <p className="fl-muted fl-small fl-push-card__desc">
              {push.permission === 'denied'
                ? msg('Notifications are blocked for this site. Allow them in your browser address bar or site settings, then reload.')
                : msg('Get OS notifications in Edge, Chrome, Safari, or Firefox even when this tab is closed. External push relays only receive an empty wake-up ping; document titles never leave Folio.')}
            </p>
          </div>
        </div>

        <div className="fl-push-card__controls">
          {push.subscribed && (
            <Button
              size="sm"
              variant="ghost"
              disabled={push.testing || push.busy}
              busy={push.testing}
              onClick={() => void push.sendTest()}
            >
              {msg('Send test')}</Button>
          )}
          <Switch
            checked={push.subscribed}
            disabled={push.busy || push.permission === 'denied'}
            label={msg('Enable desktop notifications')}
            onChange={next => { void push.toggle(next) }}
          />
        </div>
      </div>

      {push.error && <Alert tone="danger">{push.error}</Alert>}
    </div>
  )
}
