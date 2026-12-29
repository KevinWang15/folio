import { notify } from '@folio/host'
import { contentsList } from '../stats.js'

function insert(document, markdown) {
  if (!document.insertMarkdown(markdown)) notify('Switch to editing or suggesting to insert text.', 'warning')
}

export function toolbarActions(input, next) {
  const actions = [
    {
      id: 'insert-date', label: 'Insert today’s date', icon: 'clock',
      run: document => insert(document, new Date().toLocaleDateString(undefined, { dateStyle: 'long' })),
    },
    {
      id: 'insert-contents', label: 'Insert table of contents', icon: 'listOrdered',
      run: document => {
        const list = contentsList(document.getMarkdown())
        if (list) insert(document, `**Contents**\n\n${list}\n`)
        else notify('Add headings first; the contents list is built from them.', 'info')
      },
    },
    {
      id: 'insert-note', label: 'Insert note callout', icon: 'info',
      run: document => insert(document, `> [!NOTE]\n> ${document.selectedText() || 'Write the note here.'}\n`),
    },
  ]
  // Only pages you can change get the insert actions.
  return input.document.canWrite || input.document.canSuggest ? [...next(input), ...actions] : next(input)
}
