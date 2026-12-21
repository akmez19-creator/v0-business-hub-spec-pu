import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  describeProviderFailure, isStandbyWorthy, standbyNotice, standbyTiersOf,
  withStandbyModel, type StandbyTier,
} from './standby'

// No provider calls. Each callback supplies the exact outcome of that tier.
vi.mock('@ai-sdk/openai', () => ({ createOpenAI: () => ({ chat: () => ({}) }) }))
vi.mock('@ai-sdk/google', () => ({ createGoogleGenerativeAI: () => () => ({}) }))

beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', 'test-only')
  vi.stubEnv('GOOGLE_AI_API_KEY', 'test-only')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const quota = () => ({
  statusCode: 429, message: 'Too Many Requests',
  data: { error: { code: 'insufficient_quota' } },
})

describe('provider notices', () => {
  it.each([
    new Error('A positive credit balance is required'),
    new Error('You have no credits remaining'),
    'You are out of credits',
    new Error('Your prepayment credits are depleted'),
    { statusCode: 402 },
    quota(),
    { name: 'AI_RetryError', lastError: { statusCode: 429, responseBody: '{"error":{"type":"insufficient_quota"}}' } },
  ])('recognises exhausted balances, including SDK-wrapped errors %#', (err) => {
    expect(isStandbyWorthy(err)).toBe(true)
    expect(describeProviderFailure(err)).toContain('out of credits')
  })

  it('keeps per-provider evidence when the detail is missing from the short log message', async () => {
    const err = await withStandbyModel(async (_, tier) => {
      if (tier === 'openai') throw quota()
      if (tier === 'gateway') throw { statusCode: 429, message: 'Too Many Requests' }
      throw new Error('private detail '.repeat(25) + 'no credits left')
    }).catch(error => error)
    expect(standbyTiersOf(err)?.map(t => t.tier)).toEqual(['openai', 'gateway', 'gemini'])
    const notice = describeProviderFailure(err)
    expect(notice).toContain('every provider failed')
    expect(notice).toContain('OpenAI: out of credits')
    expect(notice).toContain('Vercel AI Gateway: at its per-minute limit')
    expect(notice).toContain('Gemini (Google): out of credits')
    expect(notice).not.toMatch(/private detail|Retry in a minute/)
  })

  it('does not advise topping up for rate limits or timeouts', async () => {
    const rate = await withStandbyModel(async () => {
      throw { statusCode: 429, message: 'API key rate limit exceeded', code: 'rate_limit_exceeded' }
    }).catch(err => err)
    expect(describeProviderFailure(rate)).toContain('Retry in a minute')
    expect(describeProviderFailure(rate)).not.toMatch(/credits|balance|top up/)
    const timeout = await withStandbyModel(async () => { throw new Error('timed out') }).catch(err => err)
    expect(describeProviderFailure(timeout)).toContain('did not answer in time')
    expect(describeProviderFailure(timeout)).not.toMatch(/credits|balance|top up/)
  })
})

describe('standby safeguards', () => {
  it('still labels Gemini for review after the primary providers run out of credits', async () => {
    const outcome = await withStandbyModel(async (_, tier) => {
      if (tier !== 'gemini') throw new Error('A positive credit balance is required')
      return 'draft'
    })
    expect(outcome.tier).toBe('gemini')
    expect(standbyNotice(outcome.tier)).toMatch(/standby model .*read it closely/i)
    expect(standbyNotice('openai')).toBeNull()
    expect(standbyNotice('gateway')).toBeNull()
  })

  it('respects the caller’s provider allowlist even on complete credit exhaustion', async () => {
    const calls: StandbyTier[] = []
    const err = await withStandbyModel(async (_, tier) => {
      calls.push(tier)
      throw quota()
    }, { allow: ['openai', 'gateway'] }).catch(error => error)
    expect(calls).toEqual(['openai', 'gateway'])
    expect(describeProviderFailure(err)).toContain('out of credits')
    expect(describeProviderFailure(err)).not.toMatch(/Gemini|Retry in a minute/)
  })

  it.each([
    { statusCode: 401, message: 'Unauthorized' },
    { statusCode: 403, message: 'API key has no access to billing' },
    { statusCode: 400, message: 'Invalid request' },
    { name: 'AI_TypeValidationError', message: 'Invalid output: "no credits"' },
  ])('propagates authentication and invalid-input failures without fallback %#', async err => {
    const run = vi.fn(async () => { throw err })
    await expect(withStandbyModel(run)).rejects.toBe(err)
    expect(run).toHaveBeenCalledTimes(1)
    expect(isStandbyWorthy(err)).toBe(false)
  })
})
