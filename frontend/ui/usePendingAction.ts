import { msg } from '../i18n/messages.ts'
import { useCallback, useId, useSyncExternalStore, type FormEvent } from 'react'
import { isAbortError } from '../api.ts'
import { notify } from '../lib/notify.ts'
import { PendingActions } from '../lib/pendingActions.ts'

// Named actions survive closing a menu or changing routes within this tab.
// Ordinary controls get a unique key and only subscribe to their own updates.
const actions = new PendingActions()

export function usePendingAction(actionKey?: string) {
  const id = useId()
  const key = actionKey ?? id
  const subscribe = useCallback((listener: () => void) => actions.subscribe(key, listener), [key])
  const owner = useSyncExternalStore(subscribe, () => actions.owner(key))
  const run = useCallback((action: () => unknown) => {
    return actions.run(key, action, id).catch(err => {
      if (isAbortError(err)) return
      notify.error(err instanceof Error ? err.message : msg('Action failed. Please try again.'))
    })
  }, [key, id])
  return { busy: owner !== undefined, initiatedHere: owner === id, run }
}

/** Covers both native Enter submission and the submit button. */
export function usePendingForm(submit: (event: FormEvent<HTMLFormElement>) => Promise<void>, actionKey?: string) {
  const { busy, run } = usePendingAction(actionKey)
  return {
    busy,
    onSubmit(event: FormEvent<HTMLFormElement>) {
      event.preventDefault()
      run(() => submit(event))
    },
  }
}
