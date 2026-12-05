'use server'

import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { loadRiderPay, mondayOf } from '@/lib/rider-pay'
import { loadContractorDues } from '@/lib/contractor-dues'
import { muToday } from '@/lib/business-date'

const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`

/**
 * PAY A CONTRACTOR AND SETTLE HIS DUES IN ONE GO (owner, 5 Dec: "as storekeeper, settle all dues with payout").
 * Everything is recomputed here, never taken from the screen: his pay still owed for every week up to `throughMonday`
 * (oldest first, as payouts are always set), his shortages still due (cash + Juice, minus earlier settlements).
 * The dues are taken off the pay; what is left is the money handed over. Recorded as ONE payout of the whole pay
 * (so those weeks read paid) plus a settlement row that lowers his dues everywhere. A second tap finds nothing to pay.
 */
export async function payAndSettle(input: { contractorId: string; throughMonday: string; note?: string }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, name').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) return { error: 'Only the storekeeper or an admin can pay out' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.throughMonday)) return { error: 'Pick a week' }
  const through = mondayOf(input.throughMonday)

  const pay = await loadRiderPay(db)
  const c = pay.contractors.find((x) => x.contractorId === input.contractorId)
  if (!c) return { error: 'Contractor not found' }
  if (c.salary > 0) return { error: `${c.name} has a fixed salary: it is settled by month in Finance, not here` }
  const weeks = c.payWeeks.filter((w) => w.monday <= through && w.toPay > 0)
  const gross = weeks.reduce((n, w) => n + w.toPay, 0)
  const today = muToday()
  const dues = (await loadContractorDues(db, today, c.contractorId)).get(c.contractorId)
  const due = dues?.due ?? 0
  if (gross <= 0) return { error: due > 0 ? `Nothing to pay ${c.name} up to that week, so his ${rs(due)} dues cannot be taken off a payout` : `Nothing to pay ${c.name} up to that week` }

  const deducted = Math.min(due, gross)
  const handedOver = gross - deducted
  // Split what was deducted between cash and Juice, cash first (the store holds the cash count).
  const openCash = Math.max(0, (dues?.cash ?? 0) - (dues?.settled ?? 0))
  const cashPart = Math.min(deducted, openCash)
  const juicePart = deducted - cashPart
  const who = profile.name || user.email || 'storekeeper'
  const first = weeks[weeks.length - 1]?.from ?? through
  const last = weeks[0]?.to ?? through
  const description = deducted > 0
    ? `Rider pay ${first} to ${last}: ${rs(gross)} = ${rs(handedOver)} handed over + ${rs(deducted)} shortages settled (${who})`
    : `Rider pay ${first} to ${last}: ${rs(gross)} handed over (${who})`

  let { data: wallet } = await db.from('wallets').select('id, balance, total_earned').eq('owner_type', 'contractor').eq('owner_id', c.contractorId).maybeSingle()
  if (!wallet) {
    const { data: created, error } = await db.from('wallets').insert({ owner_type: 'contractor', owner_id: c.contractorId, balance: 0, total_earned: 0, total_paid_out: 0 }).select('id, balance, total_earned').single()
    if (error) return { error: error.message }
    wallet = created
  }
  const { data: tx, error: txError } = await db.from('payment_transactions').insert({
    wallet_id: wallet!.id, transaction_type: 'payout', amount: gross, description,
    recipient_id: c.contractorId, recipient_type: 'contractor', payer_type: 'admin', payer_id: user.id,
    status: 'completed', processed_by: user.id, reference_date: today,
  }).select('id').single()
  if (txError) return { error: txError.message }
  // A payout is money OUT of what he is owed (same direction as withdrawals). The screens read the transactions
  // (lib/contractor-balance.ts); this column is kept consistent for anything else that looks at it.
  const { data: w } = await db.from('wallets').select('balance, total_paid_out').eq('id', wallet!.id).single()
  await db.from('wallets').update({ balance: Number(w?.balance || 0) - gross, total_paid_out: Number(w?.total_paid_out || 0) + gross, updated_at: new Date().toISOString() }).eq('id', wallet!.id)

  const { error: sError } = await db.from('contractor_due_settlements').insert({
    contractor_id: c.contractorId, pay_through: last, gross_pay: gross, cash_due: cashPart, juice_due: juicePart,
    deducted, handed_over: handedOver, payout_transaction_id: tx.id, note: input.note?.trim() || null, created_by: user.id,
  })
  if (sError) return { error: `Payout recorded, but the settlement was not saved: ${sError.message}` }

  for (const p of ['/dashboard/storekeeper/rider-pay', '/dashboard/storekeeper/shortages', '/dashboard/contractors/cash-collection', '/dashboard/deliveries/payments', '/dashboard/contractors/earnings', '/dashboard/contractors/wallet', '/dashboard/contractors']) revalidatePath(p)
  return { success: true, gross, deducted, handedOver }
}
