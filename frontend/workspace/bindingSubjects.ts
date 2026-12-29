import type { BindingView } from '#shared/access.ts'
import { msg } from '../i18n/messages.ts'

/** One key per person, group or the "anyone" audience, for grouping a subject's bindings. */
export const subjectKey = ({ subject }: BindingView) => subject.type === 'anyone' ? 'anyone' : `${subject.type}:${subject.id}`

export const subjectName = ({ subject }: BindingView) => subject.type === 'anyone' ? msg('Anyone') : subject.name
