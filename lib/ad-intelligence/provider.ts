import { APIFY_ACTOR_ID, APIFY_ACTOR_NAME } from './config'

const API = 'https://api.apify.com/v2'
const STATUSES = new Set(['READY', 'RUNNING', 'SUCCEEDED', 'FAILED', 'TIMING-OUT', 'TIMED-OUT', 'ABORTING', 'ABORTED'])
const TERMINAL_STATUSES = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'])
export const PROVIDER_ATTEMPT_MS = 7_000
export const PROVIDER_SEQUENCE_MS = 25_000
const MAX_RESPONSE_BYTES = 12 * 1024 * 1024

export interface ProviderConfiguration {
  token: string
  actorId?: string
  resultsLimit?: number
  maxChargeUsd?: number
  timeoutSecs?: number
  deadlineAt?: number
  fetchImpl?: typeof fetch
}
export interface ProviderRun {
  id: string
  status: string
  datasetId: string | null
  startedAt: string | null
  finishedAt: string | null
  terminal: boolean
}
export interface DatasetPage {
  items: unknown[]
  offset: number
  limit: number
  total: number | null
  nextOffset: number
  hasMore: boolean
}

export class ProviderError extends Error {
  constructor(message: string, public readonly status: number | null, public readonly ambiguous: boolean) {
    super(message)
    this.name = 'ProviderError'
  }
}

function bounded(value: number | undefined, fallback: number, min: number, max: number, integer = false) {
  const result = value ?? fallback
  if (!Number.isFinite(result) || result < min || result > max || (integer && !Number.isInteger(result))) throw new Error('Invalid provider limit.')
  return result
}
function identifier(value: string) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw new Error('Invalid provider identifier.')
  return encodeURIComponent(value)
}
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
function runResponse(value: unknown): ProviderRun {
  const data = record(record(value).data)
  if (typeof data.id !== 'string' || typeof data.status !== 'string' || !STATUSES.has(data.status)) throw new Error('Provider returned an invalid run response.')
  if (data.actId !== undefined && data.actId !== APIFY_ACTOR_ID) throw new Error('Provider run belongs to a different actor.')
  identifier(data.id)
  const datasetId = typeof data.defaultDatasetId === 'string' ? data.defaultDatasetId : null
  if (datasetId) identifier(datasetId)
  return {
    id: data.id, status: data.status, datasetId,
    startedAt: typeof data.startedAt === 'string' ? data.startedAt : null,
    finishedAt: typeof data.finishedAt === 'string' ? data.finishedAt : null,
    terminal: TERMINAL_STATUSES.has(data.status),
  }
}

function validateInputUrl(inputUrl: string) {
  let url: URL
  try { url = new URL(inputUrl) } catch { throw new Error('A valid Meta Ad Library URL is required.') }
  if (url.protocol !== 'https:' || !['www.facebook.com', 'facebook.com'].includes(url.hostname) ||
    url.username || url.password || url.port || url.pathname !== '/ads/library/' ||
    url.searchParams.get('country') !== 'MU' || url.searchParams.get('ad_type') !== 'all') {
    throw new Error('Provider requests must use public Meta Ad Library URLs for ads in MU.')
  }
  const query = url.searchParams.get('q')?.trim()
  const page = url.searchParams.get('view_all_page_id')
  const activeStatus = url.searchParams.get('active_status')
  if (page) {
    if (!/^\d{1,64}$/.test(page) || url.searchParams.get('search_type') !== 'page' || !['active', 'all'].includes(activeStatus ?? '')) throw new Error('Invalid page discovery scope.')
  } else if (!query || query.length > 200 || activeStatus !== 'active' || url.searchParams.get('search_type') !== 'keyword_unordered') {
    throw new Error('Keyword discovery requires active ads and a bounded keyword.')
  }
  return url.toString()
}

async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw new Error('Empty provider response.')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  const abort = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      length += value.byteLength
      if (length > MAX_RESPONSE_BYTES) throw new Error('Provider response exceeds the bounded import size.')
      chunks.push(value)
    }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return JSON.parse(new TextDecoder().decode(bytes))
  } finally {
    signal.removeEventListener('abort', abort)
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

async function request(path: string, config: ProviderConfiguration, body?: object) {
  if (!config.token?.trim()) throw new Error('Apify credentials are not configured.')
  const method = body ? 'POST' : 'GET'
  const maxAttempts = method === 'GET' ? 3 : 1
  const deadlineAt = Math.min(config.deadlineAt ?? Infinity, Date.now() + PROVIDER_SEQUENCE_MS)
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const remaining = deadlineAt - Date.now()
    if (remaining <= 0) break
    const signal = AbortSignal.timeout(Math.max(1, Math.min(PROVIDER_ATTEMPT_MS, remaining)))
    let delay = 250 * 2 ** attempt
    try {
      const response = await (config.fetchImpl ?? fetch)(`${API}${path}`, {
        method, headers: { Authorization: `Bearer ${config.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), cache: 'no-store', redirect: 'error', signal,
      })
      if (response.ok) return { value: await boundedJson(response, signal), headers: response.headers, status: response.status }
      const seconds = Number(response.headers.get('retry-after'))
      if (Number.isFinite(seconds) && seconds > 0) delay = Math.min(seconds * 1000, 2_000)
      await response.body?.cancel()
      // Error bodies can include credentials, URLs or ad text. Never propagate them.
      const retryable = response.status === 429 || response.status >= 500
      if (!retryable || method === 'POST' || attempt + 1 === maxAttempts) {
        throw new ProviderError(`Provider request failed (HTTP ${response.status}).`, response.status, method === 'POST')
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error
      if (method === 'POST' || attempt + 1 === maxAttempts) {
        throw new ProviderError(method === 'POST'
          ? 'Provider launch outcome is unknown. Reconcile the run in Apify before retrying.'
          : 'Provider read failed. Retry the saved checkpoint later.', null, method === 'POST')
      }
    }
    if (Date.now() + delay >= deadlineAt) break
    await new Promise(resolve => setTimeout(resolve, delay))
  }
  throw new ProviderError('Provider time budget exhausted. Resume the saved checkpoint later.', null, method === 'POST')
}

export async function startRun(inputUrl: string, config: ProviderConfiguration): Promise<ProviderRun> {
  const url = validateInputUrl(inputUrl)
  if (config.actorId && ![APIFY_ACTOR_ID, APIFY_ACTOR_NAME, APIFY_ACTOR_NAME.replace('/', '~')].includes(config.actorId)) throw new Error('Only the maintained Apify Facebook Ads Scraper is supported.')
  const resultsLimit = bounded(config.resultsLimit, 50, 1, 10_000, true)
  const query = new URLSearchParams({
    maxTotalChargeUsd: String(bounded(config.maxChargeUsd, 0.5, 0.01, 20)),
    timeout: String(bounded(config.timeoutSecs, 300, 30, 900, true)),
    restartOnError: 'false', waitForFinish: '0',
  })
  const response = await request(`/actors/${APIFY_ACTOR_ID}/runs?${query}`, config, {
    startUrls: [{ url }], resultsLimit, activeStatus: 'active', onlyTotal: false,
    includeAboutPage: false, isDetailsPerAd: false, enrichWithEcommerceData: false,
  })
  try { return runResponse(response.value) } catch {
    throw new ProviderError('Provider launch response was invalid. Reconcile the run in Apify before retrying.', response.status, true)
  }
}

export async function getRun(runId: string, config: ProviderConfiguration): Promise<ProviderRun> {
  const response = await request(`/actor-runs/${identifier(runId)}`, config)
  const run = runResponse(response.value)
  if (run.id !== runId) throw new Error('Provider returned a different run identity.')
  return run
}

export async function getDatasetPage(datasetId: string, offset: number, config: ProviderConfiguration, pageLimit = 500): Promise<DatasetPage> {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid dataset offset.')
  const limit = bounded(pageLimit, 500, 1, 500, true)
  // No clean/skipEmpty: omitted rows otherwise make a short batch look exhaustive.
  const query = new URLSearchParams({ format: 'json', offset: String(offset), limit: String(limit) })
  const response = await request(`/datasets/${identifier(datasetId)}/items?${query}`, config)
  const items = response.value
  if (!Array.isArray(items) || items.length > limit) throw new Error('Provider returned an invalid dataset page.')
  for (const [header, expected] of [['x-apify-pagination-offset', offset], ['x-apify-pagination-count', items.length]] as const) {
    const value = response.headers.get(header)
    if (value !== null && Number(value) !== expected) throw new Error('Provider pagination headers do not match the saved cursor.')
  }
  const rawTotal = response.headers.get('x-apify-pagination-total')
  const parsedTotal = rawTotal === null ? NaN : Number(rawTotal)
  const total = Number.isSafeInteger(parsedTotal) && parsedTotal >= 0 ? parsedTotal : null
  const nextOffset = offset + items.length
  if (total !== null && (nextOffset > total || offset > total)) throw new Error('Provider dataset size is inconsistent.')
  if (items.length === 0 && total !== null && offset < total) throw new Error('Dataset page was empty before the reported end. Checkpoint was not advanced.')
  return { items, offset, limit, total, nextOffset, hasMore: total !== null ? nextOffset < total : items.length >= limit }
}

export function inspectDatasetCompleteness(items: unknown[]) {
  let explicitComplete = false, explicitIncomplete = false, errors = 0
  for (const item of items) {
    const value = record(item)
    const complete = value.isResultComplete ?? value.is_result_complete
    if (complete === true) explicitComplete = true
    if (complete === false) explicitIncomplete = true
    if (value.error || value.errorDescription || value.error_description) errors++
  }
  return { explicitComplete: explicitComplete && !explicitIncomplete && errors === 0, explicitIncomplete, errors }
}
