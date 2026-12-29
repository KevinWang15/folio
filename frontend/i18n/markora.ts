import type { MarkdownEditorMessageOverrides } from 'markora'
import { createDefaultSlashCommands, type SlashCommandsOptions } from 'markora/slash'
import { msg } from './messages.ts'

export function editorMessages(): MarkdownEditorMessageOverrides {
  return {
    assetUploadFailedLabel: ({ fileName }) => msg('Upload failed: {fileName}', { fileName }),
    assetUploadingLabel: ({ fileName, progress }) => progress === null
      ? msg('Uploading {fileName}…', { fileName })
      : msg('Uploading {fileName}… ({percent}%)', { fileName, percent: Math.round(progress * 100) }),
    codeBlockEditorLabel: msg('Code block editor'),
    codeBlockPlainTextLabel: msg('Plain text'),
    codeBlockEditLanguageLabel: ({ languageLabel }) => msg('Edit code block language: {languageLabel}', { languageLabel }),
    imageBlockedByPolicy: msg('Image blocked by resource policy'),
    imageEmptyAltTextLabel: msg('Image without alternative text'),
    imageFailedToLoad: msg('Could not load this image.'),
    imageLoading: msg('Loading image…'),
    imageMissingUrl: msg('Missing image URL'),
    opaqueEditSource: msg('Edit source'),
    opaqueEditSourceLabel: ({ kindLabel }) => msg('Edit {kindLabel} Markdown source', { kindLabel }),
    opaqueSourceLabel: ({ kindLabel }) => msg('{kindLabel} Markdown source', { kindLabel }),
    opaqueKindLabels: {
      'display-math': msg('Display math'),
      'directive-container': msg('Directive container'),
      'directive-leaf': msg('Directive'),
      frontmatter: msg('Front matter'),
      'html-block': msg('HTML block'),
      'html-comment': msg('HTML comment'),
      'inline-directive': msg('Inline directive'),
      'inline-html': msg('Inline HTML'),
      'reference-definition': msg('Link reference definition'),
      'unknown-fence': msg('Unknown fenced extension'),
    },
    taskFallbackLabel: msg('Task'),
    uploadedFileLabel: msg('Uploaded file'),
  }
}

// Keep command ids, keyboard aliases and implementations owned by Markora.
export function slashCommands(): SlashCommandsOptions {
  const labels: Record<string, string> = {
    'ordered-list': msg('Numbered list'), 'bullet-list': msg('Bullet list'),
    'code-block': msg('Code block'), quote: msg('Quote'), divider: msg('Divider'),
    link: msg('Link'), 'task-list': msg('Task'), table: msg('Table'), image: msg('Image'),
    'heading-1': msg('Heading {heading}', { heading: 1 }),
    'heading-2': msg('Heading {heading}', { heading: 2 }),
    'heading-3': msg('Heading {heading}', { heading: 3 }),
    'callout-note': msg('Note callout'), 'callout-tip': msg('Tip callout'),
    'callout-important': msg('Important callout'), 'callout-warning': msg('Warning callout'),
    'callout-caution': msg('Caution callout'),
  }
  const groups: Record<string, string> = { Common: msg('Common'), Callouts: msg('Callouts') }
  return {
    ariaLabel: msg('Slash commands'),
    placeholder: msg('Type a keyword'),
    emptyMessage: msg('No matching commands'),
    items: createDefaultSlashCommands().map(item => ({
      ...item,
      label: labels[item.id] ?? item.label,
      group: item.group && (groups[item.group] ?? item.group),
      keywords: [item.label, ...typeof item.keywords === 'string' ? [item.keywords] : item.keywords ?? []],
    })),
  }
}
