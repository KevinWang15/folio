import type { FastifyBaseLogger } from 'fastify'
import { loadTree } from '../access/load.ts'
import type { CommentRepository } from '../comments/repository.ts'
import type { Database } from '../db.ts'
import type { DocumentChangeEvent, DocumentRepository } from '../documents/repository.ts'
import type { SpaceRepository } from '../spaces/repository.ts'
import { orgsForIndex, type FolioSearch } from './index.ts'

export interface IndexSync {
  syncDocs(event: DocumentChangeEvent): Promise<void>
  syncSpace(spaceId: string, options?: { deleted?: boolean; cascade?: boolean }): Promise<void>
  syncComments(documentId: string): Promise<void>
  syncOrgs(options?: { deletedIds?: string[]; cascade?: boolean }): Promise<void>
  reindexAll(): Promise<void>
}

/**
 * FIFO serialized search index synchronizer (so concurrent document/space/org edits never apply
 * out of order, and every Meilisearch error is logged instead of silently swallowed).
 */
export function createIndexSync(
  {
    db,
    docs,
    spaces,
    comments,
    search,
  }: {
    db: Database
    docs: DocumentRepository
    spaces: SpaceRepository
    comments: CommentRepository
    search: FolioSearch
  },
  log: FastifyBaseLogger,
): IndexSync {
  let queue = Promise.resolve()

  const enqueue = (work: () => Promise<void>, rethrow = false) => {
    const run = queue.then(work)
    queue = run.catch((error: unknown) => {
      log.warn(error, 'Search index synchronization failed; next update or reindex will reconcile')
    })
    return rethrow ? run : queue
  }

  return {
    syncDocs: event =>
      enqueue(async () => {
        if (event.docIds.length === 0) return
        if (event.deleted) {
          await search.removeDocuments(event.docIds)
          for (const docId of event.docIds) {
            await search.removeCommentsForDocument(docId)
          }
          return
        }
        const indexed = (await Promise.all(event.docIds.map(id => docs.getIndexed(id)))).filter(
          (item): item is NonNullable<typeof item> => item !== null,
        )
        if (indexed.length > 0) await search.putDocuments(indexed)
        if (event.includeComments) {
          for (const docId of event.docIds) {
            await search.removeCommentsForDocument(docId)
            const list = await comments.listForDocumentIndex(docId)
            if (list.length > 0) await search.putComments(list)
          }
        }
      }),

    syncSpace: (spaceId, options = {}) =>
      enqueue(async () => {
        if (options.deleted) {
          await search.removeSpaces([spaceId])
          await search.removeDocumentsForSpace(spaceId)
          await search.removeCommentsForSpace(spaceId)
          return
        }
        const allSpaces = await spaces.listAllForIndex()
        const hit = allSpaces.find(s => s.id === spaceId)
        if (hit) await search.putSpaces([hit])
        if (options.cascade) {
          const spaceDocs = await docs.listForSpaceIndex(spaceId)
          if (spaceDocs.length > 0) await search.putDocuments(spaceDocs)
          await search.removeCommentsForSpace(spaceId)
          const allComments = (await comments.listAllForIndex()).filter(c => c.spaceId === spaceId)
          if (allComments.length > 0) await search.putComments(allComments)
        }
      }),

    syncComments: documentId =>
      enqueue(async () => {
        await search.removeCommentsForDocument(documentId)
        const list = await comments.listForDocumentIndex(documentId)
        if (list.length > 0) await search.putComments(list)
      }),

    syncOrgs: (options = {}) =>
      enqueue(async () => {
        if (options.deletedIds && options.deletedIds.length > 0) {
          await search.removeOrgs(options.deletedIds)
        }
        const tree = await loadTree(db)
        await search.putOrgs(orgsForIndex(tree))
        if (options.cascade) {
          const [allSpaces, allDocs, allComments] = await Promise.all([
            spaces.listAllForIndex(),
            docs.listAllForIndex(),
            comments.listAllForIndex(),
          ])
          if (allSpaces.length > 0) await search.putSpaces(allSpaces)
          if (allDocs.length > 0) await search.putDocuments(allDocs)
          if (allComments.length > 0) await search.putComments(allComments)
        }
      }),

    reindexAll: () =>
      enqueue(async () => {
        const [allDocs, allSpaces, allComments, tree] = await Promise.all([
          docs.listAllForIndex(),
          spaces.listAllForIndex(),
          comments.listAllForIndex(),
          loadTree(db),
        ])
        await search.reindexAll({
          documents: allDocs,
          spaces: allSpaces,
          comments: allComments,
          orgs: orgsForIndex(tree),
        })
      }, true),
  }
}
