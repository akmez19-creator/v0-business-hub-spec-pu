import assert from 'node:assert/strict'
import { buildRiderSheetPdf, type RiderSheetRow } from '../lib/rider-sheet-pdf'
import { buildChangesPdf } from '../lib/rider-changes-pdf'
import { hasUsableDeliveryPin, verifiedAddress } from '../lib/delivery-address'

async function main() {
  const address = 'Lot 5, opposite the community hall, last blue gate after the second bus stop, ask for the entrance by the old school gate at the end of the lane'
  const line = ['Client Test', '50000000', '', 'Forest Side', '1', 'Test Parcel', '500', 'cash', 'SALES', 'Call before arrival', 'TEST']
  const rows: RiderSheetRow[] = Array.from({ length: 36 }, (_, n) => ({ line, rider: 'Test Rider', contractor: 'Test Contractor', qty: 1, amount: 500, product: 'Test Parcel', fromVan: false, address, vanQty: n === 0 ? 1 : 0 }))
  const bytes = await buildRiderSheetPdf({ date: '2026-11-23', day: 'Monday, 23 November', rows })
  const pdf = Buffer.from(bytes).toString('latin1')
  assert.match(pdf, /Notes \/ address/)
  assert.match(pdf, /Address: Lot 5/)
  assert.match(pdf, /end of the lane/)
  assert.match(pdf, /STOCK TO LOAD/)
  assert.match(pdf, /36 units/)
  assert.equal(pdf.match(/Address: Lot 5/g)?.length, 36)
  const before = { id: 'root', code: null, customer: 'Client Test', product: 'Test Parcel', qty: 1, amount: 500, locality: 'Forest Side' }
  const changes = Buffer.from(buildChangesPdf({ day: 'Monday', changes: [{ riderId: 'rider', rider: 'Test Rider', contractor: '', issuedAt: '2026-11-22T01:00:00Z', issueNo: 1, added: [], removed: [], changed: [], addresses: [{ before, after: { ...before, address } }], net: [] }] })).toString('latin1')
  assert.match(changes, /ADDRESS \/ LOCALITY CHANGES/)
  assert.match(changes, /Address not recorded on old sheet/)
  assert.doesNotMatch(changes, /LOAD ADJUSTMENT/)
  const relation = { detail: address, locality: 'Forest Side', verified_at: '2026-11-22T01:00:00Z' }
  assert.equal(verifiedAddress({ locality: 'Forest Side', delivery_verified_addresses: relation }), relation)
  assert.equal(verifiedAddress({ locality: 'Curepipe', delivery_verified_addresses: relation }), null)
  assert.equal(hasUsableDeliveryPin({ client_lat: -20.3 }), false)
  assert.equal(hasUsableDeliveryPin({ client_lat: -20.3, client_lng: 57.5, address_pin_recheck: true }), false)
  assert.equal(hasUsableDeliveryPin({ client_lat: -20.3, client_lng: 57.5, location_source: 'approximate' }), false)
  assert.equal(hasUsableDeliveryPin({ client_lat: -20.3, client_lng: 57.5 }), true)
  console.log('Wrapped rider sheets, unchanged stock totals, address correction exports and pin validation passed.')
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
