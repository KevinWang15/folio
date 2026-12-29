import { workspace } from '@folio/host'

export class ShellError extends Error {}

// The folders Folio's data appears in. /spaces holds each space's pages as Markdown files; a page with
// subpages is also a folder of the same name. /recent and /favorites hold links to pages.
export const MOUNTS = [
  ['spaces', 'Your spaces and their pages'],
  ['recent', 'Pages you opened recently'],
  ['favorites', 'Your favorite pages'],
]

/** What this session has read from Folio, so each space is fetched once until refresh. */
export const createCache = () => ({ spaces: null, trees: new Map() })

const split = value => String(value ?? '').split(/\r?\n/)

/** A file or folder name for a title: lowercase words joined by dashes, in any script. */
export function slug(title) {
  return String(title).normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'untitled'
}

// Names in one folder must differ; a repeated title gets a number.
function uniqueNames(items, name) {
  const used = new Map()
  return items.map(item => {
    const base = name(item)
    const count = (used.get(base) ?? 0) + 1
    used.set(base, count)
    return [item, count === 1 ? base : `${base}-${count}`]
  })
}

/** Spaces as folder names. */
export async function spaces(cache) {
  // A personal space's slug carries its owner's id; its name reads better.
  cache.spaces ??= workspace.spaces().then(list => uniqueNames(list, space => slug(space.kind === 'personal' ? space.name : space.slug || space.name))
    .map(([space, name]) => ({ ...space, folder: name })))
  return cache.spaces
}

export async function spaceByFolder(folder, cache) {
  const space = (await spaces(cache)).find(item => item.folder === folder)
  if (!space) throw new ShellError(`no such space: ${folder}`)
  return space
}

/**
 * A space's pages, flattened: each has `path` (from the space folder, without .md), `id`, `title` and
 * `folder` (whether it has subpages). Folders without text of their own (docType folder) have no file.
 */
export async function pages(space, cache) {
  if (!cache.trees.has(space.id)) {
    cache.trees.set(space.id, workspace.tree(space.id).then(tree => {
      const list = []
      const walk = (nodes, prefix) => {
        for (const [node, name] of uniqueNames(nodes, node => slug(node.title))) {
          const path = prefix + name
          list.push({ id: node.id, title: node.title, path, spaceId: space.id, space: space.folder,
            hasFile: node.docType !== 'folder', hasChildren: node.children.length > 0, isFavorite: node.isFavorite })
          walk(node.children, path + '/')
        }
      }
      walk(tree, '')
      return list
    }))
  }
  return cache.trees.get(space.id)
}

/** Where a page lives in the filesystem, or null when its space isn't one of yours. */
export async function pagePath(id, spaceId, cache) {
  const space = (await spaces(cache)).find(item => item.id === spaceId)
  if (!space) return null
  const page = (await pages(space, cache)).find(item => item.id === id)
  return page ? { space, page, file: `/spaces/${space.folder}/${page.path}.md`, dir: `/spaces/${space.folder}/${page.path}` } : null
}

/** The page at a filesystem path such as /spaces/handbook/welcome.md or its folder, or null. */
export async function pageAt(path, cache) {
  const match = /^\/spaces\/([^/]+)\/(.+?)(\.md)?$/.exec(path)
  if (!match) return null
  const space = await spaceByFolder(match[1], cache)
  const page = (await pages(space, cache)).find(item => item.path === match[2])
  return page ? { space, page } : null
}

/** A page as a file: its title as a heading, a blank line, then its Markdown. */
export const pageFileText = doc => `# ${doc.title}\n\n${doc.markdown}`

/** A page's file, as lines. */
export async function pageText(id) {
  return split(pageFileText(await workspace.document(id))).filter((line, i, all) => i < all.length - 1 || line)
}

/**
 * A page file back as the page: a first line "# Title" followed by a blank line sets the title; the rest is
 * the Markdown. Without that heading, the whole text is the Markdown and the title stays.
 */
export function parsePageFile(text, doc) {
  const match = /^# ([^\n]*)\n(?:\n|$)/.exec(text)
  let markdown = match ? text.slice(match[0].length) : text
  // Vim ends every file with a newline; keep the page's own ending.
  if (!doc.markdown.endsWith('\n') && markdown.endsWith('\n')) markdown = markdown.slice(0, -1)
  return { title: match ? match[1].trim() || doc.title : doc.title, markdown }
}

/**
 * Saves an edited page file. `base` is the page as it was opened ({ title, markdown, yjsEpoch }); a page
 * that changed since then is left alone and this throws. Returns the page as saved, the next base.
 */
export async function savePageFile(id, text, base) {
  const now = await workspace.document(id)
  if (now.yjsEpoch !== base.yjsEpoch || now.markdown !== base.markdown || now.title !== base.title) {
    throw new ShellError('E: This page changed in Folio since you opened it. Quit with :q! and open it again.')
  }
  const next = parsePageFile(text, base)
  if (next.markdown === base.markdown && next.title === base.title) return { ...base, unchanged: true }
  const saved = await workspace.savePage(id, { ...next, yjsEpoch: base.yjsEpoch })
  return { ...next, yjsEpoch: saved.yjsEpoch }
}

/** The overview printed when you open a page. */
export function pageInfo(doc, path) {
  return [
    doc.title,
    '',
    `Space      ${doc.spaceName ?? '-'}`,
    `Owner      ${doc.ownerName ?? '-'}`,
    `Updated    ${doc.updatedAt?.slice(0, 16).replace('T', ' ') ?? '-'}${doc.updatedByName ? ` by ${doc.updatedByName}` : ''}`,
    `File       ${path}`,
  ]
}

/** Recent or favorite pages, as links into /spaces. */
export async function linkedPages(view, cache) {
  const list = await workspace.documents(view, 50)
  const entries = []
  for (const [doc, name] of uniqueNames(list, doc => slug(doc.title))) {
    const at = await pagePath(doc.id, doc.spaceId, cache)
    if (at) entries.push({ name: name + '.md', label: doc.title, target: at.file })
  }
  return entries
}

/** Search results as paths, one per line. */
export async function search(query, cache) {
  if (!query.trim()) throw new ShellError('usage: search WORDS')
  if (query.length > 200) throw new ShellError('Search accepts up to 200 characters.')
  const { hits } = await workspace.search(query, { type: 'document', limit: 20 })
  if (!hits.length) throw new ShellError('No matches.')
  const lines = []
  for (const hit of hits) {
    const at = hit.spaceId ? await pagePath(hit.id, hit.spaceId, cache) : null
    lines.push(`${at ? at.file : hit.url}  ${hit.title}`)
  }
  return lines
}

