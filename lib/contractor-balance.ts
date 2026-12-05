import { SYSTEM_LIVE_FROM } from './business-date'
import { readPaidDeliveries } from './paid-deliveries'
import { STANDARD_RATE } from './rider-pay'

type Db = { from: (t: string) => any } // eslint-disable-line @typescript-eslint/no-explicit-any

export type LastSettlement = { at: string; gross: number; deducted: number; handedOver: number; cash: number; juice: number }

/**
 * WHAT THE STORE STILL OWES A CONTRACTOR - one rule for the header pill (/api/contractor-stats), Earnings and
 * Wallet (owner, 5 Dec: after Pay & settle, Patrice still read Rs 53,820).
 *
 * earned (paid deliveries since SYSTEM_LIVE_FROM x his rate) - every payout made to him + every adjustment entry.
 * Read from the transactions, never from `wallets.balance`: an admin payout ADDED to that column while a
 * withdrawal / rider payout SUBTRACTED from it, so the pill (balance as "adjustments") counted Patrice's payout
 * twice in his favour and KAVISH's withdrawal twice against him.
 */
export async function loadContractorBalance(db: Db, input: { contractorId: string; riderIds: string[]; rate: number | string | null }) {
  const saved = Number(input.rate) || 0
  const rate = saved > 0 ? saved : STANDARD_RATE
  const rows = await readPaidDeliveries(db, { riderIds: input.riderIds, from: SYSTEM_LIVE_FROM })
  const keys = new Set(rows.map((r) => `${(r.customer_name || '').trim().toLowerCase()}|${(r.contact_1 || '').trim()}|${r.delivery_date}|${r.rider_id}`))
  const deliveries = keys.size
  const earned = deliveries * rate

  const tx: { transaction_type: string; amount: number | string | null }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('payment_transactions').select('transaction_type, amount')
      .eq('recipient_type', 'contractor').eq('recipient_id', input.contractorId).in('transaction_type', ['payout', 'adjustment'])
      .order('id').range(from, from + 999)
    if (error) throw new Error(`Could not read payments: ${error.message}`)
    tx.push(...(data ?? []))
    if ((data?.length ?? 0) < 1000) break
  }
  const paidOut = tx.filter((t) => t.transaction_type === 'payout').reduce((s, t) => s + Math.abs(Number(t.amount) || 0), 0)
  const adjustments = tx.filter((t) => t.transaction_type === 'adjustment').reduce((s, t) => s + (Number(t.amount) || 0), 0)

  const { data: last } = await db.from('contractor_due_settlements').select('created_at, gross_pay, deducted, handed_over, cash_due, juice_due')
    .eq('contractor_id', input.contractorId).order('created_at', { ascending: false }).limit(1).maybeSingle()
  const lastSettlement: LastSettlement | null = last
    ? { at: last.created_at, gross: Number(last.gross_pay), deducted: Number(last.deducted), handedOver: Number(last.handed_over), cash: Number(last.cash_due), juice: Number(last.juice_due) }
    : null

  return { rate, deliveries, earned, paidOut, adjustments, balance: earned - paidOut + adjustments, lastSettlement }
}
