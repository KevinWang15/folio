import { PEOPLE_PATH, type PersonLookupItem } from '#shared/access.ts'
import { msg } from '../i18n/messages.ts'
import { useResource } from '../lib/useResource.ts'

/**
 * People and groups in the directory matching `query`, as the person types; `null` looks up nothing.
 * `items` belongs to the current query and stays undefined until its answer arrives.
 */
export function usePeopleLookup(query: string | null, options: { excludeGroupId?: string } = {}) {
  const params = new URLSearchParams({ q: query?.trim() ?? '' })
  if (options.excludeGroupId) params.set('excludeGroupId', options.excludeGroupId)
  const { data, error, reload } = useResource<{ items: PersonLookupItem[] }>(query === null ? null : `${PEOPLE_PATH}?${params}`, {
    debounce: 160, failure: msg('Could not load people.'),
  })
  return { items: data?.items, error, reload }
}
