import { msg } from '../i18n/messages.ts'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { errorMessage, isAbortError } from '../api.ts'
import { Alert, Button, Modal, type IconName } from '../ui/index.ts'
import { usePendingForm } from '../ui/usePendingAction.ts'

/**
 * A dialog around one form. Enter or the primary button submits it and Cancel closes it. While `submit` runs
 * the fields are inert; if it throws, its message shows above the fields. Mount it while open.
 */
export function FormDialog({ title, submitLabel, submitIcon, actionKey, disabled = false, wide, submit, onClose, children }: {
  title: string
  submitLabel: string
  submitIcon?: IconName
  /** Shared with other controls that start the same operation. */
  actionKey?: string
  disabled?: boolean
  wide?: boolean
  submit: () => Promise<void>
  onClose: () => void
  children: ReactNode
}) {
  const id = useId()
  const form = useRef<HTMLFormElement>(null)
  const [error, setError] = useState('')
  const { busy, onSubmit } = usePendingForm(async () => {
    if (disabled) return
    setError('')
    try {
      await submit()
    } catch (err) {
      if (!isAbortError(err)) setError(errorMessage(err, msg('Could not save changes.')))
    }
  }, actionKey)

  // Focus the first field (not a checkbox) once the native dialog has opened.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('input:not([type="checkbox"], [type="radio"]), select, textarea')?.focus()
  }, [])

  return (
    <Modal open title={title} wide={wide} onClose={() => { if (!busy) onClose() }}
      footer={<>
        <Button disabled={busy} onClick={onClose}>{msg('Cancel')}</Button>
        <Button type="submit" form={id} variant="primary" icon={submitIcon} busy={busy} disabled={disabled}>{submitLabel}</Button>
      </>}>
      <form ref={form} id={id} onSubmit={onSubmit} className="fl-form-dialog" inert={busy}>
        {error && <Alert tone="danger">{error}</Alert>}
        {children}
      </form>
    </Modal>
  )
}
