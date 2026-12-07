import type { StoreCount } from '@/components/contractor/shortage-calendar'
import { coverJuiceWithCashOver, juiceIsDue, juiceShort, loadJuiceDays, type JuiceDay } from './juice-shortage'

type Db = { from: (t: string) => any } // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * WHAT A CONTRACTOR STILL OWES THE STORE (shortages), the one rule shared by Storekeeper > Shortages and
 * Rider pay. Cash = store counted less than the orders said (per round, surpluses not netted); Juice = Juice the
 * orders say was paid that never went into his transfer (a round has until the next day). Settlements made from
 * Rider pay (`contractor_due_settlements.deducted`) are subtracted from the total; the days themselves stay red
 * on the calendar as history.
 */
export type ContractorDues = {
  counts: StoreCount[]
  juice: JuiceDay[]
  cash: number
  juiceTotal: number
  /** cash + juice, before settlements. */
  gross: number
  settled: number
  /** Still owed after settlements, never below 0. */
  due: number
  /** Short round days (cash or juice). */
  days: number
  last: string | null
  /** Admin marked every shortage on or before these days as settled outside the app (null = none). */
  through: SettledThrough
}

/** Last round day whose cash / Juice shortages an admin marked as settled outside the app. */
export type SettledThrough = { cash: string | null; juice: string | null }

export async function loadContractorDues(db: Db, today: string, contractorId?: string): Promise<Map<string, ContractorDues>> {
  const rows: { contractor_id: string | null; collection_date: string; expected_cash: number | string | null; collected_cash: number | string | null; notes: string | null }[] = []
  for (let from = 0; ; from += 1000) {
    let q = db.from('cash_collection_sessions').select('contractor_id, collection_date, expected_cash, collected_cash, notes')
    if (contractorId) q = q.eq('contractor_id', contractorId)
    const { data, error } = await q.order('collection_date').order('id').range(from, from + 999)
    if (error) throw new Error('Could not read the store cash counts')
    rows.push(...(data ?? []))
    if ((data?.length ?? 0) < 1000) break
  }
  const settledOf = new Map<string, number>()
  const throughOf = new Map<string, SettledThrough>()
  for (let from = 0; ; from += 1000) {
    let q = db.from('contractor_due_settlements').select('contractor_id, deducted, kind, settles_through, settles_cash, settles_juice')
    if (contractorId) q = q.eq('contractor_id', contractorId)
    const { data, error } = await q.order('id').range(from, from + 999)
    if (error) throw new Error('Could not read the settlements')
    for (const s of data ?? []) {
      if (s.kind === 'cleared') {
        const t = throughOf.get(s.contractor_id) ?? { cash: null, juice: null }
        if (s.settles_cash && (!t.cash || s.settles_through > t.cash)) t.cash = s.settles_through
        if (s.settles_juice && (!t.juice || s.settles_through > t.juice)) t.juice = s.settles_through
        throughOf.set(s.contractor_id, t)
      } else settledOf.set(s.contractor_id, (settledOf.get(s.contractor_id) ?? 0) + Number(s.deducted || 0))
    }
    if ((data?.length ?? 0) < 1000) break
  }

  const byContractor = new Map<string, StoreCount[]>()
  for (const r of rows) {
    if (!r.contractor_id) continue
    const list = byContractor.get(r.contractor_id) ?? []
    list.push({ date: r.collection_date, expected: Number(r.expected_cash || 0), counted: Number(r.collected_cash || 0), note: r.notes })
    byContractor.set(r.contractor_id, list)
  }
  const juiceOf = await loadJuiceDays(db, contractorId)
  const out = new Map<string, ContractorDues>()
  for (const id of new Set([...byContractor.keys(), ...juiceOf.keys(), ...settledOf.keys(), ...throughOf.keys()])) {
    const counts = byContractor.get(id) ?? []
    const juice = coverJuiceWithCashOver(juiceOf.get(id) ?? [], counts)
    const through = throughOf.get(id) ?? { cash: null, juice: null }
    const cashShort = new Map(counts.filter((x) => x.counted < x.expected && !(through.cash && x.date <= through.cash)).map((x) => [x.date, x.expected - x.counted]))
    const juiceDue = new Map(juice.filter((j) => juiceIsDue(j.date, today) && juiceShort(j) > 0 && !(through.juice && j.date <= through.juice)).map((j) => [j.date, juiceShort(j)]))
    const shortDays = [...new Set([...cashShort.keys(), ...juiceDue.keys()])].sort()
    const cash = [...cashShort.values()].reduce((s, n) => s + n, 0)
    const juiceTotal = [...juiceDue.values()].reduce((s, n) => s + n, 0)
    const settled = settledOf.get(id) ?? 0
    out.set(id, { counts, juice, cash, juiceTotal, gross: cash + juiceTotal, settled, due: Math.max(0, cash + juiceTotal - settled), days: shortDays.length, last: shortDays.at(-1) ?? null, through })
  }
  return out
}
