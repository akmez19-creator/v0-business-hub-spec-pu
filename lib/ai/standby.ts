import { createOpenAI } from '@ai-sdk/openai'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import type { LanguageModel } from 'ai'

/**
 * Standby chain for customer-facing text generation.
 *
 * MEASURED 15 Sep 2026: the shop's OpenAI key is on 30,000 tokens per MINUTE.
 * One inbox draft carries the catalogue, business context and 25 turns, so two
 * agents drafting together exhaust the minute in two or three clicks, and the
 * autopilots draw on the same key in the background. A 429 here is therefore
 * routine, not a fault, and the answer is another quota - not a retry loop the
 * agent has to sit through.
 *
 * Order: same model on the shop's key -> the SAME model through Vercel AI
 * Gateway (separate quota, billed to the Vercel account, zero config on Vercel)
 * -> Gemini on the Google key as the last resort. gpt-4.1 was chosen on a real
 * Kreol thread (cheaper models produced fluent nonsense), so the first two
 * tiers keep the exact model; only the last tier changes it, and the caller is
 * told which tier answered so it can be surfaced.
 */
export type StandbyTier = 'openai' | 'gateway' | 'gemini'

const OPENAI_MODEL = 'gpt-4.1'
const GATEWAY_MODEL = 'openai/gpt-4.1'
const GEMINI_MODEL = 'gemini-2.5-flash'

function tiers(): { tier: StandbyTier; model: LanguageModel }[] {
  const list: { tier: StandbyTier; model: LanguageModel }[] = []
  if (process.env.OPENAI_API_KEY) {
    // `.chat()` = the Chat Completions endpoint, not the SDK's default Responses
    // endpoint. MEASURED 22 Oct 2026 on this key with the real 3.4k-token rules
    // prefix: Responses returned cached_tokens 0 on every call (spaced, with
    // prompt_cache_key, structured or plain); Chat Completions cached 3,200 of
    // 3,427 input tokens from the second call on, billed at a quarter of the
    // price. Same model, same prompt, same JSON output.
    list.push({ tier: 'openai', model: createOpenAI({ apiKey: process.env.OPENAI_API_KEY }).chat(OPENAI_MODEL) })
  }
  // A plain "provider/model" string routes through AI Gateway; the Vercel
  // runtime supplies its credentials.
  list.push({ tier: 'gateway', model: GATEWAY_MODEL })
  if (process.env.GOOGLE_AI_API_KEY) {
    list.push({ tier: 'gemini', model: createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_AI_API_KEY })(GEMINI_MODEL) })
  }
  return list
}

type ProviderIssue = 'credits' | 'rate' | 'credentials' | 'timeout' | 'unavailable'
type ProviderError = {
  statusCode?: number; name?: string; message?: string; code?: string; type?: string
  data?: { error?: { code?: string; type?: string; message?: string } }
  responseBody?: string; lastError?: ProviderError
}

// OpenAI uses 429 for exhausted credit AND temporary limits. Classify before
// truncating the provider's message for logs, including SDK-wrapped errors.
function providerIssue(err: unknown): ProviderIssue | null {
  const outer = typeof err === 'string' ? { message: err } : err as ProviderError | null
  const e = outer?.lastError ?? outer
  if (!e || /NoObjectGenerated|JSONParse|TypeValidation|InvalidResponseData/i.test(e.name ?? '')) return null
  let detail = e.data?.error
  if (!detail && typeof e.responseBody === 'string' && e.responseBody.length <= 8192) {
    try { detail = JSON.parse(e.responseBody)?.error } catch { /* Not a provider JSON response. */ }
  }
  const status = e.statusCode
  const codes = [e.code, e.type, detail?.code, detail?.type].join(' ')
  const message = [e.message, detail?.message, e === outer ? null : outer?.message].join(' ')
  if (status === 401 || status === 403) return 'credentials'
  if (status === 402 || /insufficient_quota|billing_hard_limit|insufficient_credits/i.test(codes)) return 'credits'
  if (/no credits?|out of credits?|insufficient[_ ](?:credits?|quota)|credit balance|credits? (?:are )?(?:depleted|exhausted)|prepayment|exceeded your current quota|billing[_ ](?:hard[_ ]limit|quota)/i.test(message)) return 'credits'
  if (status === 429 || /rate_limit_exceeded/i.test(codes) || /rate.?limit|quota|too many requests/i.test(message)) return 'rate'
  if (/api key|unauthori[sz]ed/i.test(message)) return 'credentials'
  if (status === 408 || e.name === 'AbortError' || e.name === 'TimeoutError' || /timeout|timed out|AbortError|ECONNRESET|fetch failed|network/i.test(message)) return 'timeout'
  if ((status ?? 0) >= 500 || /overloaded|capacity|billing/i.test(message)) return 'unavailable'
  return null
}

/** Credentials and malformed responses still stop the chain. */
export function isStandbyWorthy(err: unknown): boolean {
  const issue = providerIssue(err)
  return issue !== null && issue !== 'credentials'
}

export type StandbySkip = { tier: StandbyTier; reason: string; statusCode?: number; issue?: ProviderIssue }
export type StandbyOutcome<T> = { value: T; tier: StandbyTier; skipped: StandbySkip[] }

/**
 * Attached to the error thrown when EVERY tier failed, so the caller can say
 * which provider failed for which reason. Without it the last tier's error is
 * all that survives: on 7 Oct the agents were told "the OpenAI account has no
 * credits" when the 402 was Gemini's and the Gateway's - OpenAI had only
 * tripped its per-minute limit and was fine a moment later.
 */
export type StandbyExhausted = { standbyTiers: StandbySkip[] }

export function standbyTiersOf(err: unknown): StandbySkip[] | null {
  const tiers = (err as Partial<StandbyExhausted> | null)?.standbyTiers
  return Array.isArray(tiers) && tiers.length ? tiers : null
}

export const STANDBY_TIER_NAMES: Record<StandbyTier, string> = {
  openai: 'OpenAI',
  gateway: 'Vercel AI Gateway',
  gemini: 'Gemini (Google)',
}

function skipIssue(skip: StandbySkip) {
  return skip.issue ?? providerIssue({ message: skip.reason, statusCode: skip.statusCode })
}

const issueLabels: Record<ProviderIssue, string> = {
  credits: 'out of credits',
  rate: 'at its per-minute limit',
  credentials: 'rejected our key',
  timeout: 'did not answer in time',
  unavailable: 'provider error',
}

export function describeStandbySkip(skip: StandbySkip): string {
  const issue = skipIssue(skip)
  return STANDBY_TIER_NAMES[skip.tier] + ': ' + (issue ? issueLabels[issue] : 'failed')
}

/** Never infer billing from a 429 alone or blame the last provider for the others. */
export function describeProviderFailure(err: unknown): string | null {
  const tiers = standbyTiersOf(err)
  if (tiers) {
    const issues = tiers.map(skipIssue)
    const advice = issues.includes('credits')
      ? 'Reply manually and ask the admin to check the affected balances.'
      : issues.every(issue => issue === 'rate')
        ? 'Retry in a minute.'
        : 'Try again shortly or reply manually.'
    return 'AI drafting is unavailable - every provider failed. ' + tiers.map(describeStandbySkip).join(' · ') + '. ' + advice
  }
  switch (providerIssue(err)) {
    case 'credits': return 'An AI provider is out of credits. Reply manually and ask the admin to check the balance.'
    case 'rate': return 'An AI provider reached its rate limit. Retry in a minute.'
    case 'credentials': return 'The AI service rejected our credentials. Tell the admin.'
    case 'timeout': return 'The AI service did not answer in time. Retry AI assistance.'
    default: return null
  }
}

/**
 * Call `run` with each tier's model in turn. Callers MUST pass `maxRetries: 0`
 * to generateText so a 429 falls through immediately instead of provider
 * back-off stacking up in front of the agent. Errors that are NOT capacity
 * problems (schema failures, bad request) propagate at once - another
 * provider would not fix them.
 */
export async function withStandbyModel<T>(
  run: (model: LanguageModel, tier: StandbyTier) => Promise<T>,
  options: { allow?: StandbyTier[] } = {},
): Promise<StandbyOutcome<T>> {
  const skipped: StandbySkip[] = []
  const candidates = tiers().filter((t) => !options.allow || options.allow.includes(t.tier))
  if (!candidates.length) throw new Error('No AI provider is configured.')
  let lastError: unknown
  for (const candidate of candidates) {
    try {
      const value = await run(candidate.model, candidate.tier)
      if (skipped.length) console.warn('[ai-standby] served by', candidate.tier, 'after', skipped.map((s) => `${s.tier}: ${s.reason}`).join(' | '))
      return { value, tier: candidate.tier, skipped }
    } catch (err) {
      lastError = typeof err === 'string' ? new Error(err) : err
      const issue = providerIssue(err)
      if (!issue || issue === 'credentials') throw err
      const e = lastError as ProviderError
      skipped.push({ tier: candidate.tier, issue, statusCode: e?.statusCode, reason: `${e?.statusCode ?? ''} ${(e?.message ?? '').slice(0, 120)}`.trim() })
    }
  }
  // Every tier refused. The last error keeps its name/status for callers that
  // inspect them; the per-tier reasons ride along so nobody blames the wrong
  // provider, and they are logged here because no later tier will.
  console.error('[ai-standby] every tier failed', skipped.map((s) => `${s.tier}: ${s.reason}`).join(' | '))
  if (lastError && typeof lastError === 'object') Object.assign(lastError, { standbyTiers: skipped })
  throw lastError
}

/** One line for the agent when a draft came from the last-resort model. */
export function standbyNotice(tier: StandbyTier): string | null {
  return tier === 'gemini' ? 'Drafted by the standby model (Gemini) because the main AI is unavailable. Read it closely before sending.' : null
}
