import 'server-only'
import type { Client } from 'pg'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { readOpenOrders } from './order-source'
import { orderSignals } from './order-signals'
import { reviewKey, summarySchema } from './order-summary'
import type { OrderAlert, OrderReport, ScanOrder } from './order-contract'

export function summariseOrders(orders:ScanOrder[],overflow:boolean,now:Date):OrderReport {
  const alerts:OrderAlert[]=[]
  const report:OrderReport={at:now.toISOString(),open:orders.length,linked:0,unlinked:0,ambiguous:0,confirmed:0,
    flagged:0,issuedFlags:0,afterConfirmation:0,incomplete:0,overflow,alerts}
  const seen=new Set<string>()
  for (const o of orders) {
    if (seen.has(o.id)) throw Error('Ambiguous list')
    seen.add(o.id)
    report[o.link]++
    if (o.confirmedAt) report.confirmed++
    if (o.incomplete) report.incomplete++
    const findings=orderSignals(o)
    if (!findings.length && o.link==='linked' && !o.incomplete) continue
    const times=findings.map(f=>Date.parse(f.at))
    const latest=times.length?Math.max(...times):null
    const afterConfirmation=!!o.confirmedAt && latest!==null && latest>Date.parse(o.confirmedAt)
    if (findings.length) {
      report.flagged++
      if (o.issued) report.issuedFlags++
      if (afterConfirmation) report.afterConfirmation++
    }
    alerts.push({id:o.id,code:o.code && /^AK-\d{1,14}$/.test(o.code)?o.code:null,day:o.day,issued:o.issued,
      multi:o.multi,confirmed:!!o.confirmedAt,afterConfirmation,link:o.link,incomplete:o.incomplete,
      signals:findings.map(f=>f.signal),latest:latest===null?null:new Date(latest).toISOString()})
  }
  const score=(a:OrderAlert)=>Number(!!a.signals.length)*8 + Number(a.signals.includes('cancellation'))*4 +
    Number(a.issued)*2+Number(a.afterConfirmation)
  alerts.sort((a,b)=>score(b)-score(a) || (a.day??'z').localeCompare(b.day??'z') || (b.latest??'').localeCompare(a.latest??''))
  return summarySchema.parse(report)
}

// This transaction touches only a private summary. No calls to drafting,
// payments, message senders, stock routines or delivery mutations.
export async function checkOrders(db:Client,now:Date) {
  const {rows}=await db.query<{ready:boolean}>(`select pg_try_advisory_xact_lock(hashtext($1)) and not exists (
    select 1 from public.inbox_sync_state where key=$1 and last_ok_at is not null
      and last_run_at >= $2::timestamptz-interval '12 minutes') as ready`,[reviewKey,now])
  if (rows[0]?.ready!==true) return 'skipped'
  const {orders,overflow}=await readOpenOrders(db,now)
  const report=summariseOrders(orders,overflow,now)
  const result=await db.query(`insert into public.inbox_sync_state as current_report
    (key,cursor,last_run_at,last_ok_at,updated_at) values ($1,$2,$3,clock_timestamp(),clock_timestamp())
    on conflict(key) do update set cursor=excluded.cursor,last_run_at=excluded.last_run_at,
      last_ok_at=excluded.last_ok_at,last_error=null,updated_at=excluded.updated_at
    where current_report.last_run_at is null or current_report.last_run_at < excluded.last_run_at`,
    [reviewKey, JSON.stringify(report),now])
  return result.rowCount===1?'saved':'skipped'
}

export async function runOrderReview() {
  const db=await connectInboxDatabase()
  try {
    await db.query('begin isolation level repeatable read')
    await db.query("set local lock_timeout='2s'")
    await db.query("set local statement_timeout='8s'")
    const status=await checkOrders(db,new Date())
    await db.query('commit')
    return status
  } catch(error) {
    await db.query('rollback').catch(()=>{})
    throw error
  } finally {await db.end().catch(()=>{})}
}
