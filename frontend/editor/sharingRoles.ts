import type { SharingRole } from '#shared/documents.ts'
import { msg } from '../i18n/messages.ts'

/** What each sharing role lets someone do, as Folio names it. */
export const SHARING_ROLE_LABELS: Record<SharingRole, string> = {
  get viewer() { return msg('Can view') },
  get reviewer() { return msg('Can review') },
  get commenter() { return msg('Can comment & suggest') },
  get editor() { return msg('Can edit') },
}
