import { beforeEach, expect, it, vi } from 'vitest'
import { submitClientReply, updateDeliveryLocation } from './delivery-actions'

const { admin, anon, rider } = vi.hoisted(() => ({ admin: vi.fn(), anon: vi.fn(), rider: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: admin, createClient: rider }))
vi.mock('@supabase/supabase-js', () => ({ createClient: anon }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/stock-actions', () => ({}))
vi.mock('@/lib/region-resolver', () => ({}))
vi.mock('@/lib/orders/product-identity', () => ({}))

const pin = { lat: -20.25, lng: 57.48 }
const exact = 'https://www.google.com/maps?q=-20.25,57.48'
const viewport = 'https://www.google.com/maps/@-20.25,57.48,12z'
const writes: { data: Record<string, unknown>; filters: string[] }[] = []
let alreadyPinned = false
let expired = false
const db = {
  from: () => ({
    update(data: Record<string, unknown>) {
      const filters: string[] = []
      writes.push({ data, filters })
      return {
        is(key: string, value: null) { filters.push(key + '=' + value); return this },
        eq(key: string, value: string) { filters.push(key + '=' + value); return this },
        gte(key: string) { filters.push(key); return this },
        select() { return this },
        async maybeSingle() {
          const blocked = (expired && filters.includes('reply_token_created_at')) || alreadyPinned && filters.includes('client_lat=null') && filters.includes('client_lng=null')
          return { data: blocked ? null : { id: 'delivery' }, error: null }
        },
      }
    },
  }),
}
beforeEach(() => {
  vi.clearAllMocks()
  writes.length = 0
  alreadyPinned = false
  expired = false
  admin.mockReturnValue(db)
  anon.mockReturnValue(db)
  rider.mockResolvedValue(db)
})

it.each(['pin', 'gps'] as const)('keeps explicit %s coordinates with a matching map link', async source => {
  expect(await submitClientReply('abcdefgh', 'My gate', exact, pin, source)).toMatchObject({ pinSaved: true })
  expect(writes).toHaveLength(1)
  expect(writes[0].data).toMatchObject({ client_lat: pin.lat, client_lng: pin.lng, location_source: source })
  expect(writes[0].filters).toEqual(['reply_token=abcdefgh','client_lat=null','client_lng=null','reply_token_created_at'])
})

it('keeps the existing customer pin when the rider saved it concurrently', async () => {
  alreadyPinned = true
  expect(await submitClientReply('abcdefgh', 'My gate', exact, pin, 'pin')).toMatchObject({ pinSaved: false })
  expect(writes).toHaveLength(2)
  expect(writes[1].data).toEqual({ client_response: 'My gate\n' + exact, updated_at: expect.any(String) })
})

it.each([
  ['Near the pharmacy', exact], ['For reference only', exact], ['Wrong pin', exact], ['Not my address', exact],
  ['Vacoas', viewport],
  ['Vacoas', 'https://www.google.com/maps/place/Shop/@-20.22,57.49,17z/data=!3d-20.25!4d57.48'],
])('retains only the note when an old form sends raw coordinates for a questionable link (%s, %s)', async (note, url) => {
  expect(await submitClientReply('abcdefgh', note, url, pin, 'manual')).toMatchObject({ pinSaved: false })
  expect(writes).toHaveLength(1)
  expect(writes[0].data).toEqual({ client_response: note + '\n' + url, updated_at: expect.any(String) })
})

it('keeps regular reply links on the ordinary public client and saves exact coordinates only into an empty pin', async () => {
  expect(await submitClientReply('12345678-1234-1234-1234-1234567890ab', '', exact, undefined, 'manual')).toMatchObject({ pinSaved: true })
  expect(admin).not.toHaveBeenCalled()
  expect(writes[0].filters).toContain('client_lat=null')
  expect(writes[0].filters).toContain('client_lng=null')
})

it('requires rider confirmation instead of the old automatic shared or approximate link writes', async () => {
  for (const source of ['shared', 'approximate']) {
    expect(await updateDeliveryLocation('id', pin.lat, pin.lng, source)).toHaveProperty('error')
  }
  expect(writes).toHaveLength(0)
  expect(await updateDeliveryLocation('id', pin.lat, pin.lng, 'manual_pin')).toEqual({ success: true })
  expect(writes[0].data).toMatchObject({ client_lat: pin.lat, client_lng: pin.lng, location_source: 'manual_pin' })
})

it('marks conflicting evidence so a pasted URL cannot become a pin from the customer note', async () => {
  const url = 'https://www.google.com/maps?q=-20.26,57.49'
  expect(await submitClientReply('abcdefgh', 'Vacoas', url, pin, 'manual')).toMatchObject({ pinSaved: false })
  expect(writes).toHaveLength(1)
  expect(writes[0].data.client_response).toBe('Vacoas\n' + url + '\n[Location needs verification]')
})

it.each(['abcdefgh', '12345678-1234-1234-1234-1234567890ab'])('protects both the pin and note fallback when the link has expired (%s)', async token => {
  expired = true
  expect(await submitClientReply(token, 'My gate', exact, pin, 'gps')).toHaveProperty('error')
  expect(await submitClientReply(token, 'My gate')).toHaveProperty('error')
  expect(writes.every(write => write.filters.includes('reply_token_created_at'))).toBe(true)
})
