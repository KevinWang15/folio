import { msg } from '../i18n/messages.ts'
import { useEffect, useState } from 'react'
import { getCurrentConfirm, registerConfirmListener, settleConfirm, type PendingConfirm } from './confirm.ts'
import { Modal } from './Overlays.tsx'
import { Button } from './Primitives.tsx'

export function ConfirmHost() {
  const [pending, setPending] = useState<PendingConfirm | null>(getCurrentConfirm)

  useEffect(() => registerConfirmListener(setPending), [])

  const opts = pending?.options
  return (
    <Modal
      open={Boolean(opts)}
      onClose={() => settleConfirm(false)}
      title={opts?.title ?? msg('Confirm')}
      footer={
        <>
          <Button onClick={() => settleConfirm(false)}>{opts?.cancelLabel ?? msg('Cancel')}</Button>
          <Button
            variant={opts?.tone === 'danger' ? 'danger-solid' : 'primary'}
            onClick={() => settleConfirm(true)}
            autoFocus
          >
            {opts?.confirmLabel ?? msg('Confirm')}
          </Button>
        </>
      }
    >
      <div className="fl-small" style={{ color: 'var(--fl-text)', lineHeight: 1.55 }}>
        {opts?.message}
      </div>
    </Modal>
  )
}
