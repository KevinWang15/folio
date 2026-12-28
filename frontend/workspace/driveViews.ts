import { msg } from '../i18n/messages.ts'
import type { DriveView } from '#shared/drive.ts'
import type { IconName } from '../ui/icons.ts'

export const driveViews = {
  recent: { get label() { return msg('Recent') }, icon: 'clock' },
  favorites: { get label() { return msg('Favorites') }, icon: 'star' },
  shared: { get label() { return msg('Shared with me') }, icon: 'users' },
  permissions: { get label() { return msg('Permissions') }, icon: 'lock' },
  trash: { get label() { return msg('Trash') }, icon: 'trash' },
} as const satisfies Record<DriveView | 'permissions', { label: string; icon: IconName }>

// Recent, Favorites and Shared with me are Home tabs. Only these views have their own page.
export const drivePaths = ['permissions', 'trash'] as const
export type DrivePath = typeof drivePaths[number]
