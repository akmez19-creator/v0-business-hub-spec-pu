'use server'

import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { loadContractorDues } from '@/lib/contractor-dues'
import { muToday } from '@/lib/business-date'
import { loadRiderPay } from '@/lib/rider-pay'

/**
 * ADMIN: "everything up to this day was settled outside the app" (owner, 8 Dec: Thierry's cash and Juice before
 * 18 Nov were settled and counted by hand). Writes one `cleared` row in contractor_due_settlements; the dues rule
 * (lib/contractor-dues.ts) then ignores every cash / Juice shortage on or before `through`. The store counts and
 * the orders are not touched, so the history stays visible; undoing = deleting that row.
 */
export async function clearShortagesThrough(input: { contractorId: string; through: string; cash: boolean; juice: boolean; pay?: boolean; note: string }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['admin', 'manager'].includes(profile.role)) return { error: 'Only an admin can mark shortages as settled' }

  const today = muToday()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.through) || input.through >= today) return { error: 'Pick a day before today' }
  if (!input.cash && !input.juice && !input.pay) return { error: 'Choose cash, Juice or pay' }
  const note = input.note.trim()
  if (note.length < 3) return { error: 'Write how it was settled (e.g. "cash handed in to the owner on 18 Nov")' }
  const { data: contractor } = await db.from('contractors').select('id').eq('id', input.contractorId).maybeSingle()
  if (!contractor) return { error: 'Contractor not found' }

  // What this clears, for the record (the dues already exclude anything an earlier clearing covered).
  const dues = (await loadContractorDues(db, today, input.contractorId)).get(input.contractorId)
  const cashDue = input.cash ? (dues?.counts ?? []).filter((c) => c.date <= input.through && c.counted < c.expected && !(dues?.through.cash && c.date <= dues.through.cash)).reduce((n, c) => n + c.expected - c.counted, 0) : 0
  const juiceDue = input.juice ? (dues?.juice ?? []).filter((j) => j.date <= input.through && !(dues?.through.juice && j.date <= dues.through.juice)).reduce((n, j) => n + Math.max(0, Math.round(j.expected - j.sent)), 0) : 0

  // PAY ALSO GIVEN (outside the app): his pay for every round day up to `through` not yet covered by a payout is
  // recorded as ONE payout, so Rider pay / Earnings / the header pill stop showing it as owed.
  let payPaid = 0
  let payoutId: string | null = null
  if (input.pay) {
    const pay = await loadRiderPay(db)
    const c = pay.contractors.find((x) => x.contractorId === input.contractorId)
    if (c && c.salary === 0) {
      const earnedThrough = c.payWeeks.flatMap((w) => w.days).filter((d) => d.day <= input.through).reduce((n, d) => n + d.deliveries * c.rate, 0)
      payPaid = Math.max(0, earnedThrough - c.paidOut)
    }
    if (payPaid > 0) {
      let { data: wallet } = await db.from('wallets').select('id, balance, total_paid_out').eq('owner_type', 'contractor').eq('owner_id', input.contractorId).maybeSingle()
      if (!wallet) wallet = (await db.from('wallets').insert({ owner_type: 'contractor', owner_id: input.contractorId, balance: 0, total_earned: 0, total_paid_out: 0 }).select('id, balance, total_paid_out').single()).data
      if (!wallet) return { error: 'Could not open his wallet' }
      const { data: tx, error: txError } = await db.from('payment_transactions').insert({
        wallet_id: wallet.id, transaction_type: 'payout', amount: payPaid,
        description: `Pay up to ${input.through} settled outside the app: ${note}`,
        recipient_id: input.contractorId, recipient_type: 'contractor', payer_type: 'admin', payer_id: user.id,
        status: 'completed', processed_by: user.id, reference_date: today,
      }).select('id').single()
      if (txError) return { error: txError.message }
      payoutId = tx.id
      await db.from('wallets').update({ balance: Number(wallet.balance || 0) - payPaid, total_paid_out: Number(wallet.total_paid_out || 0) + payPaid, updated_at: new Date().toISOString() }).eq('id', wallet.id)
    }
  }

  const { error } = await db.from('contractor_due_settlements').insert({
    contractor_id: input.contractorId, kind: 'cleared', settles_through: input.through, settles_cash: input.cash, settles_juice: input.juice,
    pay_through: input.through, gross_pay: payPaid, cash_due: cashDue, juice_due: juiceDue, deducted: 0, handed_over: 0,
    payout_transaction_id: payoutId, note, created_by: user.id,
  })
  if (error) return { error: error.message }

  for (const p of ['/dashboard/storekeeper/shortages', '/dashboard/storekeeper/rider-pay', '/dashboard/contractors/cash-collection', '/dashboard/contractors/earnings']) revalidatePath(p)
  return { success: true, cashDue, juiceDue, payPaid }
}

/** ADMIN: undo a "settled up to" mark. */
export async function undoClearedShortages(settlementId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['admin', 'manager'].includes(profile.role)) return { error: 'Only an admin can change this' }
  const { data: row } = await db.from('contractor_due_settlements').select('id, contractor_id, gross_pay, payout_transaction_id').eq('id', settlementId).eq('kind', 'cleared').maybeSingle()
  if (!row) return { error: 'Settlement not found' }
  const { error } = await db.from('contractor_due_settlements').delete().eq('id', row.id)
  if (error) return { error: error.message }
  // The pay recorded with it goes too, so his pay shows as owed again.
  if (row.payout_transaction_id) {
    await db.from('payment_transactions').delete().eq('id', row.payout_transaction_id).eq('transaction_type', 'payout')
    const { data: wallet } = await db.from('wallets').select('id, balance, total_paid_out').eq('owner_type', 'contractor').eq('owner_id', row.contractor_id).maybeSingle()
    if (wallet) await db.from('wallets').update({ balance: Number(wallet.balance || 0) + Number(row.gross_pay || 0), total_paid_out: Math.max(0, Number(wallet.total_paid_out || 0) - Number(row.gross_pay || 0)), updated_at: new Date().toISOString() }).eq('id', wallet.id)
  }
  for (const p of ['/dashboard/storekeeper/shortages', '/dashboard/storekeeper/rider-pay', '/dashboard/contractors/cash-collection', '/dashboard/contractors/earnings']) revalidatePath(p)
  return { success: true }
}
