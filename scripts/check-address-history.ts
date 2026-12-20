/** Offline check: node --import tsx scripts/check-address-history.ts */
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import { mayReuseLastAddress, reusablePastAddress } from '../lib/inbox/address-history'
import { customerOnFile } from '../lib/inbox/customer-on-file'

const ordinary = {
  id: 'last', locality: 'Port Louis', status: 'delivered', notes: null, delivery_notes: 'Blue gate, call before',
  rescheduled_to: null, reschedule_reason: null, location_flagged: false, address_pin_recheck: false,
}
const postponed = { ...ordinary, rescheduled_to: '2026-12-21', reschedule_reason: 'Postponed by team after the round: Call before' }
const moved = { ...postponed, delivery_notes: 'Call before | Region changed Bassin -> Port Louis by staff' }
assert.equal(reusablePastAddress(ordinary), true)
assert.equal(reusablePastAddress(postponed), true)
assert.equal(reusablePastAddress(moved), false)
assert.equal(reusablePastAddress({ ...ordinary, delivery_notes: 'Address changed 19 Dec: was Bassin, now Port Louis - kept with the rider' }), false)
assert.equal(reusablePastAddress({ ...ordinary, location_flagged: true }), false)
assert.equal(reusablePastAddress({ ...ordinary, address_pin_recheck: true }), false)
assert.equal(reusablePastAddress({ ...ordinary, status: 'cms' }), false)
assert.equal(reusablePastAddress({ ...ordinary, status: 'pending' }), false)
assert.equal(reusablePastAddress({ ...ordinary, locality: null }), false)
assert.equal(reusablePastAddress({ ...ordinary, notes: 'Near the post office, call after work' }), true)
for (const notes of ['Please call Monday only', 'Deliver to my home. Call me at work', 'Phone me at the office']) {
  assert.equal(reusablePastAddress({ ...ordinary, notes }), true, notes)
}
assert.equal(reusablePastAddress({ ...ordinary, notes: 'Call me at work. Deliver to my office.' }), false)
for (const notes of ['Monday at work in Port Louis', 'Deliver to my office', 'Livrer au bureau', 'Mo travay Port Louis', 'Temporary address', 'This time only']) {
  assert.equal(reusablePastAddress({ ...ordinary, notes }), false, notes)
}
for (const notes of ['Moved house to Port Louis', 'Adresse permanente', 'Mo finn demenaze']) {
  assert.equal(reusablePastAddress({ ...moved, notes }, true), true, notes)
}
assert.equal(reusablePastAddress({ ...moved, notes: 'Moved house. This time only deliver at work.' }, true), false)

// Fake only the read methods touched by the lookup. No database or network.
type Row = Parameters<typeof reusablePastAddress>[0]
function client(row: Row | null, options: {
  move?: boolean; failed?: string; rpcOffline?: boolean; booking?: string; attempt?: string; reason?: string
} = {}) {
  const db = {
    from(table: string) {
      const query = {
        select: () => query, eq: () => query, ilike: () => query, not: () => query,
        limit: () => ({ data: [{ id: 'last', contact_1: '58000001' }] }),
        in: () => ({ data: [] }),
        maybeSingle: () => ({ data: row, error: null }),
        data: table === 'delivery_change_log' && options.move ? [{ old_value: 'Bassin', new_value: 'Port Louis', reason: options.reason }]
          : table === 'delivery_attempts' && options.attempt ? [{ notes: options.attempt }]
          : table === 'inbox_ai_agent_actions' && options.booking ? [{ region: options.booking }] : [],
        error: table === options.failed ? { message: 'offline' } : null,
      }
      return query
    },
    rpc() {
      if (options.rpcOffline) throw new Error('offline')
      return { data: [ordinary], error: null }
    },
  }
  return db as unknown as SupabaseClient
}
async function run() {
  assert.equal(await mayReuseLastAddress(client(postponed), ordinary), true)
  assert.equal(await mayReuseLastAddress(client(postponed, { move: true }), ordinary), false)
  for (const failed of ['delivery_change_log', 'delivery_attempts', 'inbox_ai_agent_actions']) {
    assert.equal(await mayReuseLastAddress(client(postponed, { failed }), ordinary), false, failed)
  }
  const finished = { ...postponed, delivery_notes: 'Delivered', reschedule_reason: 'Postponed' }
  assert.equal(await mayReuseLastAddress(client(finished, { booking: 'Bassin' }), ordinary), false)
  assert.equal(await mayReuseLastAddress(client(finished, { booking: 'Port Louis' }), ordinary), true)
  assert.equal(await mayReuseLastAddress(client(finished, { attempt: 'Monday only at my office' }), ordinary), false)
  assert.equal(await mayReuseLastAddress(client(finished, { attempt: 'Region changed Bassin -> Port Louis by staff' }), ordinary), false)
  assert.equal(await mayReuseLastAddress(client(finished, { booking: 'Bassin', attempt: 'New home address | Region changed Bassin -> Beau Bassin by staff' }), ordinary), false)
  assert.equal(await mayReuseLastAddress(client({ ...finished, reschedule_reason: 'Moved house to Port Louis' }, { booking: 'Bassin' }), ordinary), true)
  assert.equal(await mayReuseLastAddress(client({ ...ordinary, order_confirmation_calls: { note: 'Customer works Monday in Port Louis' } }), ordinary), false)
  assert.equal(await mayReuseLastAddress(client({ ...ordinary, order_confirmation_calls: [{ note: 'Deliver to my office' }] }), ordinary), false)
  assert.equal(await mayReuseLastAddress(client({ ...ordinary, delivery_verified_addresses: { locality: 'Port Louis', detail: 'My office, 2nd floor' } }), ordinary), false)
  assert.equal(await mayReuseLastAddress(client({ ...ordinary, delivery_verified_addresses: [{ locality: 'Vacoas', detail: 'At work' }] }), ordinary), true)
  assert.equal(await mayReuseLastAddress(client(ordinary, { move: true, reason: 'Monday at work' }), ordinary), false)
  assert.equal(await mayReuseLastAddress(client(ordinary, { move: true, reason: 'Spelling correction on the call' }), ordinary), true)
  assert.equal(await mayReuseLastAddress(client({ ...ordinary, locality: 'Rose Hill' }), ordinary), false)
  assert.deepEqual(await customerOnFile(client(ordinary), 'Test Person'), { phone: '58000001', locality: 'Port Louis' })
  for (const db of [client(moved), client(null), client(null, { rpcOffline: true })]) {
    assert.deepEqual(await customerOnFile(db, 'Test Person'), { phone: '58000001', locality: null, addressNeedsReview: true })
  }
  console.log('Address history checks passed')
}
run().catch((error) => { console.error(error); process.exitCode = 1 })
