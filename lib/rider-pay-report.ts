import type { SupabaseClient } from '@supabase/supabase-js'
import { MAURITIUS_TZ, SYSTEM_LIVE_FROM } from './business-date'
import { loadContractorDues, type ContractorDues } from './contractor-dues'
import { juiceIsDue, juiceShort } from './juice-shortage'
import { handoverAmounts, loadRiderPay, mondayOf, monthPay, type ContractorPay, type RiderPayDetail } from './rider-pay'
import type { PaySheet } from './rider-pay-xlsx'
import { fetchAll } from './supabase/fetch-all'

type Scope = { contractor: string | null; week: string | null; today: string }
type Settlement = {
  id: string; contractor_id: string; payout_transaction_id: string | null; created_at: string
  kind: string | null; gross_pay: number; cash_due: number; juice_due: number; deducted: number
  handed_over: number; pay_through: string | null; settles_through: string | null
  settles_cash: boolean; settles_juice: boolean; created_by: string | null; note: string | null
}

type ReportData = RiderPayDetail & {
  contractors: ContractorPay[]
  dues: Map<string, ContractorDues>
  settlements: Settlement[]
  people: Map<string, string>
}
const text = (label: string, width = 24) => ({ label, width })
const money = (label: string) => ({ label, width: Math.max(17, label.length + 4), type: 'money' as const })
const date = (label: string) => ({ label, width: Math.max(16, label.length + 4), type: 'date' as const })
const count = (label: string) => ({ label, width: Math.max(12, label.length + 4), type: 'count' as const })
const owner = text('Contractor', 28)
const formatDay = new Intl.DateTimeFormat('en-CA', { timeZone: MAURITIUS_TZ })
const recordedDay = (timestamp: string) => formatDay.format(new Date(timestamp))
const rupees = (value: number) => 'Rs ' + value.toLocaleString('en-GB', { maximumFractionDigits: 2 })
const key = (contractor: string, transaction: string) => contractor + '/' + transaction

/** The same statement can be built from a saved test fixture, without access to live payouts. */
export function riderPayReport(data: ReportData, scope: Scope) {
  const { contractor, week, today } = scope
  const current = mondayOf(today)
  const inPeriod = (day: string) => !week || mondayOf(day) === week
  const earlier = (c: ContractorPay) => c.payWeeks.reduce((sum, w) => sum + (week && w.monday < week ? w.toPay : 0), 0)
  const selected = data.contractors.filter(c => (!contractor || c.contractorId === contractor) && (week
    ? c.payWeeks.some(w => w.monday === week) || earlier(c) > 0
    : c.orders > 0 || c.paidOut > 0 || (data.dues.get(c.contractorId)?.due ?? 0) > 0))
  if (!selected.length) return null
  const byId = new Map(selected.map(c => [c.contractorId, c]))
  const names = new Set(selected.map(c => c.name))
  const label = (c: ContractorPay) => names.size === selected.length ? c.name : c.name + ' · ' + c.contractorId.slice(-6)
  const who = contractor ? label(selected[0]) : 'All contractors'
  const period = week ? 'Week of ' + week : 'As of ' + today
  const sheets: PaySheet[] = []
  const add = (name: string, subtitle: string, columns: PaySheet['columns'], rows: PaySheet['rows']) => {
    sheets.push({ name, title: 'Made by Moris   /   ' + name + '   /   ' + who + '   /   ' + period, subtitle, columns, rows })
  }
  const rateNote = (c: ContractorPay) => c.rateMissing ? 'Standard rate • confirm' : 'Saved rate'
  const basis = (c: ContractorPay) => c.salary ? 'Monthly in Finance' : 'Per delivery'
  const weeks = selected.flatMap(c => c.payWeeks.filter(w => !week || w.monday === week).map(w => ({ c, w })))
  const lines = selected.map(c => {
    const dues = data.dues.get(c.contractorId)
    return { c, dues, ...handoverAmounts(c, current, dues?.due ?? 0) }
  })
  if (week) {
    const total = weeks.reduce((sum, row) => sum + row.w.toPay, 0)
    add('Weekly pay', rupees(total) + ' to pay for this week. Earlier unpaid amounts are separate. Payments cover the oldest weeks first.',
      [owner, money('To pay'), money('Earlier unpaid'), count('Orders'), count('Paid deliveries'), money('Rate'), money('Value'),
        money('Already paid'), text('Pay basis'), text('Rate source'), money('Monthly salary')],
      selected.map(c => {
        const w = c.payWeeks.find(w => w.monday === week)
        return [label(c), w?.toPay ?? 0, earlier(c), w?.orders ?? 0, w?.deliveries ?? 0, c.rate, w?.value ?? 0,
          c.salary ? null : w?.paid ?? 0, basis(c), rateNote(c), c.salary || null]
      }))
  } else {
    const net = lines.reduce((sum, line) => sum + line.handOver, 0)
    const gross = lines.reduce((sum, line) => sum + line.owed, 0)
    add('Rider pay', rupees(gross) + ' owed  •  ' + rupees(gross - net) + ' to deduct  •  ' + rupees(net) + ' to hand over. Downloading does not record a payment.',
      [owner, money('To hand over'), money('Pay owed'), money('To deduct'), money('Shortage left'), money('Shortage due'),
        money('Cash short'), money('Juice short'), money('Settled from pay'), count('Orders'), count('Paid deliveries'),
        money('Rate'), money('Delivery value'), money('Wallet payouts'), text('Pay basis'), money('Monthly salary'), text('Rate source'), text('Account', 15)],
      lines.sort((a,b) => b.handOver - a.handOver || a.c.name.localeCompare(b.c.name)).map(({ c, dues, owed, handOver, deducted, left }) =>
        [label(c), handOver, owed, deducted, left, dues?.due ?? 0, dues?.cash ?? 0, dues?.juiceTotal ?? 0, dues?.settled ?? 0,
          c.orders, c.deliveries, c.rate, c.value, c.paidOut, basis(c), c.salary || null, rateNote(c), c.active ? 'Active' : 'Inactive']))
  }

  // The wallet transaction is the gross payout. Deduction and handover are its breakdown, never another payout.
  const ownerName = (id: string | null) => id ? data.people.get(id) ?? null : null
  const settlements = data.settlements.filter(s => byId.has(s.contractor_id))
  const linked = new Map<string, Settlement>()
  for (const s of settlements) {
    if (!s.payout_transaction_id) continue
    const link = key(s.contractor_id, s.payout_transaction_id)
    if (linked.has(link)) throw new Error('Duplicate settlement reference')
    linked.set(link, s)
  }
  const payments = data.payouts.filter(p => byId.has(p.contractorId) && inPeriod(recordedDay(p.created_at)))
    .sort((a,b) => b.created_at.localeCompare(a.created_at))
  const paymentScope = week
    ? 'Recorded this week in Mauritius for the listed contractors. Use All together for other payment dates.'
    : 'All payment dates in Mauritius. Gross pay includes deductions.'
  add('Payouts', paymentScope + ' Blank amounts mean no verified handover breakdown.',
    [owner, date('Recorded'), money('Gross payout'), money('Cash deducted'), money('Juice deducted'), money('Total deducted'),
      money('Handed over'), text('Source', 27), date('Paid through'), text('Recorded by'), text('Status', 17), date('Reference date'),
      text('Note', 48), text('Transaction ID', 40)],
    payments.map(p => {
      const s = linked.get(key(p.contractorId, p.id))
      const outside = s?.kind === 'cleared'
      const matched = s && !outside && [s.gross_pay, s.deducted, s.handed_over, s.cash_due, s.juice_due].every(v => v != null) &&
        Number(s.gross_pay) === p.amount &&
        Math.abs(Number(s.deducted) + Number(s.handed_over) - p.amount) < 0.005 &&
        Math.abs(Number(s.cash_due) + Number(s.juice_due) - Number(s.deducted)) < 0.005
      return [label(byId.get(p.contractorId)!), recordedDay(p.created_at), p.amount,
        matched ? Number(s.cash_due) : null, matched ? Number(s.juice_due) : null, matched ? Number(s.deducted) : null,
        matched ? Number(s.handed_over) : null, outside ? 'Paid outside app' : matched ? 'Pay & settle' : s ? 'Check settlement' : 'Wallet only',
        s?.pay_through ?? null, ownerName(s?.created_by ?? p.processed_by), p.status, p.reference_date, s?.note ?? null, p.id]
    }))

  if (!week) {
    add('Weeks', 'Each week stays together across month ends. Payouts cover the oldest unpaid week first. Fixed salaries are settled in Finance.',
      [owner, date('Week starting'), date('First result'), date('Last result'), count('Orders'), count('Paid deliveries'),
        money('Rate'), money('Value'), money('Already paid'), money('To pay'), text('Pay basis')],
      weeks.map(({ c,w }) => [label(c), w.monday, w.from, w.to, w.orders, w.deliveries, c.rate, w.value, c.salary ? null : w.paid, w.toPay, basis(c)]))
    add('Months', 'For monthly salaries, only the delivery value above salary counts as extra pay. Finance handles settlement.',
      [owner, text('Month', 15), count('Orders'), count('Paid deliveries'), money('Value'), money('Salary'), money('Earnings due'),
        money('Allocated paid'), money('To pay'), text('Pay basis')],
      selected.flatMap(c => c.months.map(m => {
        const allocation = monthPay(c, m.month)
        return [label(c), m.month, m.orders, m.deliveries, m.value, c.salary || null, m.due,
          c.salary ? null : allocation.paid, c.salary ? null : allocation.toPay, basis(c)]
      })))
  }
  add('Days', (week ? 'Delivered orders for the selected week.' : 'Delivered orders since ' + SYSTEM_LIVE_FROM + '.') + ' Only eligible deliveries earn a fee.',
    [owner, date('Delivery day'), date('Week starting'), count('Orders'), count('Paid deliveries'), count('Not paid separately'), money('Rate'), money('Value')],
    weeks.flatMap(({ c,w }) => w.days.map(d => [label(c), d.day, w.monday, d.orders, d.deliveries, d.orders - d.deliveries, c.rate, d.deliveries * c.rate])))
  const orders = data.orders.filter(o => byId.has(o.contractorId) && inPeriod(o.day))
  if (orders.length !== weeks.reduce((sum, { w }) => sum + w.orders, 0)) throw new Error('Incomplete list of delivery results')
  add('Orders', 'One fee per customer, rider and day. Excluded order types and additional parcels have zero delivery value.',
    [owner, text('Rider'), date('Delivery day'), text('Order reference'), text('Order type', 17), text('Pay decision', 37), money('Delivery value')],
    orders.sort((a,b) => b.day.localeCompare(a.day) || a.contractorId.localeCompare(b.contractorId)).map(o => {
      const c = byId.get(o.contractorId)!
      return [label(c), o.rider, o.day, o.reference, o.type, o.result, o.result === 'Counted' ? c.rate : 0]
    }))

  const shortages: PaySheet['rows'] = []
  for (const { c, dues } of lines) {
    if (!dues) continue
    const cash = new Map(dues.counts.filter(d => d.counted < d.expected).map(d => [d.date, d]))
    for (const d of cash.values()) {
      if (!inPeriod(d.date)) continue
      const cleared = dues.through.cash && d.date <= dues.through.cash
      shortages.push([label(c), d.date, 'Cash', d.expected, d.counted, cleared ? 0 : d.expected - d.counted, cleared ? 'Cleared outside app' : 'Short'])
    }
    for (const j of dues.juice) {
      if (!inPeriod(j.date) || !juiceShort(j)) continue
      const cleared = dues.through.juice && j.date <= dues.through.juice
      const due = juiceIsDue(j.date, today)
      shortages.push([label(c), j.date, 'Juice', j.expected, j.sent, cleared || !due ? 0 : juiceShort(j),
        cleared ? 'Cleared outside app' : due ? 'Short' : 'Within grace period'])
    }
  }
  add('Shortages', 'Before payout deductions. Juice includes excess cash from that day. Riders have until the next day to transfer Juice.',
    [owner, date('Round day'), text('Method', 15), money('Expected'), money('Covered'), money('Short before pay'), text('Status', 28)],
    shortages.sort((a,b) => String(b[1]).localeCompare(String(a[1]))))
  const outside = settlements.filter(s => s.kind === 'cleared' && inPeriod(recordedDay(s.created_at)))
  if (outside.length) {
    add('Clearances', 'These amounts were settled outside the app. Any pay included here is already in Payouts.',
      [owner, date('Recorded'), date('Through'), money('Cash cleared'), money('Juice cleared'), money('Outside pay'), text('Recorded by'), text('Note', 54)],
      outside.map(s => [label(byId.get(s.contractor_id)!), recordedDay(s.created_at), s.settles_through,
        s.settles_cash ? Number(s.cash_due) : null, s.settles_juice ? Number(s.juice_due) : null, Number(s.gross_pay), ownerName(s.created_by), s.note]))
  }
  const fileWho = contractor ? (who.replace(/[^a-z0-9]+/gi, '-').slice(0, 42) || 'contractor') + '-' + contractor.slice(-6) : 'all'
  return { sheets, filename: 'rider-pay-' + fileWho + (week ? '-week-' + week : '-through-' + today) + '.xlsx' }
}

export async function loadRiderPayReport(db: SupabaseClient, scope: Scope) {
  const detail: RiderPayDetail = { orders: [], payouts: [] }
  const [pay, dues, settlements] = await Promise.all([
    loadRiderPay(db, detail),
    loadContractorDues(db, scope.today, scope.contractor ?? undefined),
    fetchAll<Settlement>((from, to) => {
      let q = db.from('contractor_due_settlements').select(
        'id, contractor_id, payout_transaction_id, created_at, kind, gross_pay, cash_due, juice_due, deducted, handed_over, pay_through, settles_through, settles_cash, settles_juice, created_by, note')
      if (scope.contractor) q = q.eq('contractor_id', scope.contractor)
      return q.order('created_at', { ascending: false }).order('id').range(from, to)
    }),
  ])
  const authors = new Set(settlements.map(s => s.created_by))
  for (const p of detail.payouts) if (!scope.contractor || p.contractorId === scope.contractor) authors.add(p.processed_by)
  const ids = [...authors].filter((id): id is string => !!id)
  const people = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('profiles').select('id, name').in('id', ids.slice(i, i + 100))
    if (error) throw new Error('Could not read payment authors')
    for (const person of data ?? []) people.set(person.id, person.name)
  }
  return riderPayReport({ contractors: pay.contractors, dues, settlements, people, ...detail }, scope)
}
