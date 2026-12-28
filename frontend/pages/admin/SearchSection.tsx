import { msg } from '../../i18n/messages.ts'
import { useState } from 'react'
import { SEARCH_PATH } from '#shared/search.ts'
import { api } from '../../api.ts'
import { notify } from '../../lib/notify.ts'
import { useResource } from '../../lib/useResource.ts'
import { Badge, Button } from '../../ui/index.ts'
import { Loaded, PageSection } from '../../workspace/Sections.tsx'

export function SearchSection() {
  const status = useResource<{ configured: boolean; semanticEnabled: boolean }>(`${SEARCH_PATH}/status`)
  const [busy, setBusy] = useState(false)
  const reindex = async () => {
    setBusy(true)
    try {
      await api(`${SEARCH_PATH}/reindex`, { method: 'POST' })
      notify.success(msg('Search index rebuilt'))
      status.reload()
    } catch (err) {
      notify.error(err instanceof Error ? err.message : msg('Reindex failed'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <PageSection title={msg('Search index')} description={msg('Search reads documents, spaces and comments from this index.')}
      actions={<Button size="sm" icon="refresh" busy={busy} onClick={reindex}>{msg('Rebuild index')}</Button>}>
      <Loaded error={status.error} loading={!status.data} retry={status.reload}>{() => (
        <dl className="fl-card fl-facts">
          <div>
            <dt>{msg('Full-text search')}</dt>
            <dd>{status.data!.configured
              ? <Badge tone="success">Meilisearch</Badge>
              : <><Badge tone="warning">{msg('PostgreSQL fallback')}</Badge> <span className="fl-muted fl-small">{msg('Set MEILI_URL to use Meilisearch.')}</span></>}</dd>
          </div>
          <div>
            <dt>{msg('Semantic search')}</dt>
            <dd>{status.data!.semanticEnabled
              ? <Badge tone="success">{msg('On')}</Badge>
              : <><Badge>{msg('Off')}</Badge> <span className="fl-muted fl-small">{msg('Set EMBEDDINGS_URL to match meaning across languages.')}</span></>}</dd>
          </div>
        </dl>
      )}</Loaded>
    </PageSection>
  )
}
