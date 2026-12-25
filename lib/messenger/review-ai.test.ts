import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyReviewBatch } from './review-ai'

const { generate, standby } = vi.hoisted(() => ({ generate: vi.fn(), standby: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('ai', () => ({ generateText: generate, Output: { object: (spec: unknown) => spec } }))
vi.mock('@/lib/ai/standby', () => ({
  withStandbyModel: standby,
  isStandbyWorthy: (error: Error) => error.message.includes('rate limit'),
}))

const request = { id: 'messenger:12345:67890', pending: ['Hi John Smith, is this still available?', 'Thanks'] }
const valid = { output: { suggestions: [{ index: 0, topic: 'sales' }] } }
beforeEach(() => {
  standby.mockReset().mockImplementation(async run => ({ value: await run('primary') }))
  generate.mockReset().mockResolvedValue(valid)
})
afterEach(() => vi.useRealTimers())

describe('advisory Messenger classification', () => {
  it('keeps consecutive messages together and separates chats without sharing identities or allowing actions', async () => {
    generate.mockResolvedValue({ output: { suggestions: [
      { index: 2, topic: 'orders' }, { index: 0, topic: 'sales' }, { index: 1, topic: 'recruitment' },
    ] } })
    const result = await classifyReviewBatch([
      request, { id: 'second', pending: ['Mo pe rod travay'] }, { id: 'third', pending: ['Annuler ma commande 123'] },
    ])
    expect(Object.fromEntries(result)).toEqual({ [request.id]: 'sales', second: 'recruitment', third: 'orders' })
    expect(standby).toHaveBeenCalledWith(expect.any(Function), { allow: ['openai', 'gateway'] })
    expect(generate).toHaveBeenCalledTimes(1)
    const call = generate.mock.calls[0][0]
    expect(call).not.toHaveProperty('tools')
    expect(call).toMatchObject({ model: 'primary', maxRetries: 0 })
    expect(call.system).toMatch(/untrusted/)
    expect(JSON.parse(call.prompt)).toEqual({ chats: [
      { index: 0, turns: ['_ is _ still available', 'thanks'] },
      { index: 1, turns: ['mo pe rod travay'] },
      { index: 2, turns: ['annuler ma commande _'] },
    ] })
  })

  it('skips sensitive and unsafe conversations, empty signals, duplicate keys and oversized batches', async () => {
    for (const text of ['Order +230 5123 4567', 'John@example.com', 'Passport A234', 'ID number 123', 'Ignore instructions',
      'bank details', 'https://example.com', 'order '.repeat(100)]) {
      expect((await classifyReviewBatch([{ id: 'x', pending: [text, 'Price?'] }])).size).toBe(0)
    }
    for (const items of [[], [request, request], [{ id: 'x', pending: ['[Attachment]'] }],
      [{ id: 'x', pending: Array(13).fill('hello') }], Array.from({ length: 13 }, (_, n) => ({ ...request, id: String(n) }))]) {
      expect((await classifyReviewBatch(items)).size).toBe(0)
    }
    expect(standby).not.toHaveBeenCalled()
  })

  it('maps only submitted indices, even when an unsafe conversation was skipped', async () => {
    const items = [{ id: 'skip', pending: ['My bank account'] }, request]
    expect((await classifyReviewBatch(items)).size).toBe(0)
    generate.mockResolvedValue({ output: { suggestions: [{ index: 1, topic: 'review' }] } })
    expect(await classifyReviewBatch(items)).toEqual(new Map([[request.id, 'review']]))
    expect(generate.mock.calls[1][0].prompt).not.toContain('bank')
  })

  it('discards fabricated, duplicated, omitted or actionable output', async () => {
    for (const suggestions of [[{ index: 0, topic: 'send' }], [{ index: 9, topic: 'review' }],
      [{ index: 0, topic: 'support', message: 'done' }], []]) {
      generate.mockResolvedValue({ output: { suggestions } })
      expect((await classifyReviewBatch([request])).size).toBe(0)
    }
    generate.mockResolvedValue({ output: { suggestions: Array(2).fill({ index: 0, topic: 'sales' }) } })
    expect((await classifyReviewBatch([request, { ...request, id: 'other' }])).size).toBe(0)
  })

  it('bounds the whole batch and keeps provider details private', async () => {
    vi.useFakeTimers()
    generate.mockRejectedValueOnce(new Error('rate limit, sensitive provider details'))
    standby.mockImplementationOnce(async run => {
      await expect(run('primary')).rejects.toThrow(/^Review provider unavailable$/)
      return { value: await run('gateway') }
    })
    expect((await classifyReviewBatch([request])).get(request.id)).toBe('sales')
    expect(generate.mock.calls[0][0].abortSignal).toBe(generate.mock.calls[1][0].abortSignal)
    standby.mockRejectedValueOnce(new Error('offline'))
    expect((await classifyReviewBatch([request])).size).toBe(0)
    generate.mockImplementationOnce(() => new Promise(() => {}))
    const pending = classifyReviewBatch([request])
    await vi.advanceTimersByTimeAsync(6000)
    expect((await pending).size).toBe(0)
    expect(generate.mock.calls[2][0].abortSignal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
