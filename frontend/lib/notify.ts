import { notifyToast } from '../plugins/registry.ts'

export const notify = {
  info: (message: string) => notifyToast(message, 'info'),
  success: (message: string) => notifyToast(message, 'success'),
  warning: (message: string) => notifyToast(message, 'warning'),
  error: (message: string) => notifyToast(message, 'error'),
}
