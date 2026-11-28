import 'server-only'
import { AGENT_CHANNELS, isBusinessCode, type ActionRow, type AgentChannel, type AgentConfig, type BusinessCode, type Decision, type RunRow, type ThreadControl } from './contract'
import { latestRuns, listActions, listThreadControls, loadConfigs } from './store'
import { computeTiles, type Tiles } from './metrics'
import { aiAgentUserId } from './identity'

export type ConsoleFilters = {
  decision: Decision | null
  business: BusinessCode | null
  channel: AgentChannel | null
  flagged: boolean
}

export type ConsoleData = {
  configs: Record<BusinessCode, AgentConfig>
  runs: RunRow[]
  actions: ActionRow[]
  total: number
  tiles: Tiles
  controls: ThreadControl[]
  aiUserId: string | null
  serverNow: string
}

const DECISIONS: Decision[] = ['sent', 'held', 'watched', 'failed']
const FEED_LIMIT = 150

export function parseConsoleFilters(params: URLSearchParams): ConsoleFilters {
  const decision = params.get('decision')
  const business = params.get('business')
  const channel = params.get('channel')
  return {
    decision: decision && DECISIONS.includes(decision as Decision) ? (decision as Decision) : null,
    business: business && isBusinessCode(business) ? business : null,
    channel: channel && AGENT_CHANNELS.includes(channel as AgentChannel) ? (channel as AgentChannel) : null,
    flagged: params.get('flagged') === '1',
  }
}

/** The page's data in one read: config per business, the last passes, the 7-day feed (filtered), the tiles, paused threads. */
export async function loadConsoleData(filters: ConsoleFilters): Promise<ConsoleData> {
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString()
  const [configs, runs, week, controls, aiUserId] = await Promise.all([
    loadConfigs(),
    latestRuns(3),
    listActions({ sinceIso: weekAgo, limit: 5000 }),
    listThreadControls(),
    aiAgentUserId(),
  ])
  const filtered = week.filter((row) =>
    (!filters.decision || row.decision === filters.decision) &&
    (!filters.business || row.business === filters.business) &&
    (!filters.channel || row.channel === filters.channel) &&
    (!filters.flagged || Boolean(row.flaggedAt)))
  return {
    configs,
    runs,
    actions: filtered.slice(0, FEED_LIMIT),
    total: filtered.length,
    tiles: computeTiles(week),
    controls,
    aiUserId,
    serverNow: new Date().toISOString(),
  }
}
