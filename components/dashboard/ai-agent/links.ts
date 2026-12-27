import type { ConsoleFilters } from '@/lib/inbox-ai-agent/console-data'

export function filtersToQuery(filters: ConsoleFilters, workspace = false): string {
  const q = new URLSearchParams()
  if (workspace) q.set('view', 'agent')
  if (filters.decision) q.set('decision', filters.decision)
  if (filters.business) q.set('business', filters.business)
  if (filters.channel) q.set('channel', filters.channel)
  if (filters.flagged) q.set('flagged', '1')
  const s = q.toString()
  return s ? `?${s}` : ''
}
