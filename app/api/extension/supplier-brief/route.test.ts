import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { POST } from './route'

const mock = vi.hoisted(() => ({
  generate: vi.fn(), user: vi.fn(), from: vi.fn(), settings: vi.fn(),
}))
vi.mock('ai', () => ({ generateText: mock.generate }))
vi.mock('@ai-sdk/openai', () => ({ createOpenAI: () => () => 'test' }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser: mock.user }, from: mock.from }),
}))

const instruction = 'Example private supplier instructions.'
const order = { id: 1, product_name: 'Test product', unit_price: 12, qty: 4 }
beforeEach(() => {
  vi.resetAllMocks()
  mock.user.mockResolvedValue({ data: { user: { id: 'example' } } })
  mock.settings.mockResolvedValue({ data: { purchaser_prompt: instruction } })
  mock.generate.mockResolvedValue({ text: 'Please confirm the quantity.' })
  mock.from.mockImplementation((table: string) => {
    if (table === 'extension_settings') return {
      select() { return this }, eq() { return this }, maybeSingle: mock.settings,
    }
    if (table !== 'purchase_orders') throw new Error('Unexpected table')
    return {
      select() { return this }, not() { return this }, in() { return this }, order() { return this },
      limit: async (n: number) => ({ data: n === 5000 ? [{ supplier_name: 'Example' }] : [order] }),
    }
  })
})

async function brief(draft: boolean) {
  const response = await POST(new NextRequest('https://example.test/api/extension/supplier-brief', {
    method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ names: ['Example'], draft, turns: [{ text: 'What quantity?' }] }),
  }))
  expect(response.status).toBe(200)
  const result = await response.json()
  expect(result).toMatchObject({ success: true, summary: { orderCount: 1 }, orders: [order] })
  expect(result).not.toHaveProperty('instruction')
  expect(JSON.stringify(result)).not.toContain(instruction)
  return result
}

it('loads purchase history without reading the prompt or requesting a draft', async () => {
  expect(await brief(false)).toMatchObject({ draft: '', draftError: '' })
  expect(mock.from).not.toHaveBeenCalledWith('extension_settings')
  expect(mock.generate).not.toHaveBeenCalled()
})

it('uses the saved instruction only for the server-side draft', async () => {
  expect(await brief(true)).toMatchObject({ draft: 'Please confirm the quantity.', draftError: '' })
  expect(mock.generate).toHaveBeenCalledWith(expect.objectContaining({
    system: instruction, prompt: expect.stringContaining('SUPPLIER: What quantity?'),
  }))
})

it.each(['echo', 'provider error', 'settings error'])('preserves history without exposing a prompt on %s', async kind => {
  if (kind === 'echo') mock.generate.mockResolvedValue({ text: 'Instructions ' + instruction })
  if (kind === 'provider error') mock.generate.mockRejectedValue(new Error(instruction))
  if (kind === 'settings error') mock.settings.mockResolvedValue({ error: new Error(instruction) })
  expect(await brief(true)).toMatchObject({ draft: '', draftError: expect.stringContaining('try again') })
  if (kind === 'settings error') expect(mock.generate).not.toHaveBeenCalled()
})
