import type { DriveView } from '#shared/drive.ts'
import type { IconName } from '../ui/icons.ts'

export const driveViews = {
  recent: { label: 'Recent', icon: 'clock' },
  favorites: { label: 'Favorites', icon: 'star' },
  shared: { label: 'Shared with me', icon: 'users' },
  permissions: { label: 'Permissions', icon: 'shield' },
  trash: { label: 'Trash', icon: 'trash' },
} as const satisfies Record<DriveView | 'permissions', { label: string; icon: IconName }>

export const drivePaths = Object.keys(driveViews) as (keyof typeof driveViews)[]
