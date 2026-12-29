import { expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { riderPayReport, loadRiderPayReport } from './rider-pay-report'
import { writeRiderPayWorkbook } from './rider-pay-xlsx'
import { summariseRiderPay, type PayOrderLine } from './rider-pay'

const day = '2026-12-01'
const today = '2026-12-29'
const scope = { today, week: null, contractor: 'c1' }
const time = '2026-11-29T21:00:00Z'  // Monday 30 November in Mauritius
const sample = () => {
  const orders: PayOrderLine[] = []
  const input = {
    customer_name: 'Secret client', contact_1: '50009999', active_date: day, rider_id: 'r1',
    contractor_id: 'c1', sales_type: 'sale',
  }
  const paid = summariseRiderPay({
    contractors: [
      { id:'c1', name:'Rider A', rate_per_delivery:75, monthly_salary:0 },
      { id:'c2', name:'Rider B', rate_per_delivery:0, monthly_salary:6000 },
    ],
    riders: [{ id:'r1', name:'Rider A', contractor_id:'c1' }, { id:'r2', name:'Rider B', contractor_id:'c2' }],
    orders: [
      { ...input, id:'a', order_code:'AK-001', active_date:'2026-11-30' },
      { ...input, id:'b', order_code:'AK-002', contractor_id:null },
      { ...input, id:'c', order_code:'AK-003' },
      { ...input, id:'d', order_code:'AK-004', sales_type:'exchange' },
      { ...input, id:'e', active_date:'2026-12-29' },
      { ...input, id:'z', rider_id:'r2', contractor_id:'c2' },
    ], paidOut:{c1:100}, onOrder: r => orders.push(r),
  })
  const payouts = [{ contractorId:'c1', id:'pay', amount:100, status:'completed', created_at:time, reference_date:'2026-11-30', processed_by:'author' }]
  const settlements = [{
    id:'s1', contractor_id:'c1', payout_transaction_id:'pay', gross_pay:100, cash_due:20, juice_due:5, deducted:25, handed_over:75,
    kind:'payout', created_at:time, pay_through:day, note:'=1+1', created_by:'author', settles_cash:false, settles_juice:false, settles_through:null as string | null,
  }]
  const dues = new Map([['c1', {
    counts:[{date:day, expected:200, counted:150, note:null}], juice:[{date:today,expected:100,sent:0},{date:day,expected:75,sent:50}],
    cash:50, juiceTotal:25, gross:75, settled:25, due:50, days:1, last:day, through:{cash:null,juice:null},
  }]])
  return { contractors:paid.contractors, orders, payouts, settlements, dues, people:new Map([['author','Team member']]) }
}

it('includes the running week, subtracts shortages once and lists every order without customer details', async () => {
  const report = riderPayReport(sample(),scope)!
  const data = (sheet: string) => report.sheets.find(s => s.name===sheet)!.rows
  expect(data('Rider pay')[0].slice(0,10)).toEqual(['Rider A',75,125,50,0,50,50,25,25,5])
  expect(data('Orders').map(row=>row[6]).sort()).toEqual([0,0,75,75,75])
  expect(data('Orders').find(row=>row[3]==='AK-003')?.[5]).toMatch(/Same client/)
  expect(data('Orders').find(row=>row[3]==='AK-004')?.[5]).toBe('Excluded type')
  expect(data('Payouts')[0].slice(0,8)).toEqual(['Rider A','2026-11-30',100,20,5,25,75,'Pay & settle'])
  expect(data('Shortages')[0].slice(-2)).toEqual([0,'Within grace period'])
  expect(JSON.stringify(report)).not.toMatch(/Secret client|50009999|Rider B/)
  const file = await writeRiderPayWorkbook(report.sheets)
  const workbook = XLSX.read(file,{type:'array'})
  expect(workbook.Sheets.Payouts.M5).toMatchObject({t:'s',v:'=1+1'})
  expect(workbook.Sheets.Payouts.M5.f).toBeUndefined()
  expect(workbook.Sheets['Rider pay'].B5).toMatchObject({t:'n',v:75})
  expect(workbook.Sheets.Orders['!autofilter']?.ref).toBe('A4:G9')
  expect(workbook.Sheets.Payouts.B5.w).toBe('30 Nov 2026')
})

it('keeps a cross-month week together, allocates oldest first, and reports earlier arrears separately', () => {
  const data = sample()
  const week = riderPayReport(data,{...scope,week:'2026-11-30'})!
  expect(week.sheets[0].rows[0].slice(1,8)).toEqual([50,0,4,2,75,150,100])
  expect(week.sheets.find(s=>s.name==='Orders')?.rows).toHaveLength(4)
  expect(week.sheets.find(s=>s.name==='Payouts')?.rows).toHaveLength(1)
  const later = riderPayReport(data,{...scope,week:'2026-12-28'})!
  expect(later.sheets[0].rows[0].slice(1,5)).toEqual([75,50,1,1])
  expect(later.sheets.find(s=>s.name==='Payouts')?.rows).toHaveLength(0)
  expect(later.sheets.find(s=>s.name==='Payouts')?.subtitle).toContain('Use All together')
  expect(riderPayReport(data,{...scope,contractor:'wrong'})).toBeNull()
})

it('shows salary as handled by Finance, preserves missing-rate notices and caps deductions at pay owed', () => {
  const data = sample()
  data.dues.get('c1')!.due=250
  const all = riderPayReport(data,{...scope,contractor:null})!
  expect(all.sheets[0].rows.find(row=>row[0]==='Rider A')?.slice(1,5)).toEqual([0,125,125,125])
  expect(all.sheets[0].rows.find(row=>row[0]==='Rider B')?.slice(14,17)).toEqual(['Monthly in Finance',6000,'Standard rate • confirm'])
  expect(all.sheets[0].rows.find(row=>row[0]==='Rider B')?.[1]).toBe(0)
})

it('distinguishes external clearances and wallet-only payouts from store handovers', () => {
  const data = sample()
  Object.assign(data.settlements[0],{kind:'cleared',settles_cash:true,settles_through:day,deducted:0,handed_over:0})
  const outside = riderPayReport(data,scope)!
  expect(outside.sheets.find(s=>s.name==='Payouts')!.rows[0].slice(2,8)).toEqual([100,null,null,null,null,'Paid outside app'])
  expect(outside.sheets.find(s=>s.name==='Clearances')!.rows[0].slice(2,6)).toEqual([day,20,null,100])
  data.settlements[0].contractor_id='c2'
  expect(riderPayReport(data,scope)!.sheets.find(s=>s.name==='Payouts')!.rows[0].slice(2,8)).toEqual([100,null,null,null,null,'Wallet only'])
})

it('keeps an incomplete handover breakdown blank even if null would match a zero amount', () => {
  const data = sample()
  Object.assign(data.settlements[0], {cash_due:25,juice_due:null})
  expect(riderPayReport(data,scope)!.sheets.find(s=>s.name==='Payouts')!.rows[0].slice(2,8))
    .toEqual([100,null,null,null,null,'Check settlement'])
})

it('reads all payout pages including paid contractors and fails on a partial history', async () => {
  let broken=false
  const db={from:(table:string)=>{
    const q={select:()=>q,order:()=>q,eq:()=>q,gte:()=>q,gt:()=>q,range:(a:number,b:number)=>{
      if(table==='contractors') return {data:[{id:'c1',name:'Rider A',rate_per_delivery:75}]}
      if(table!=='payment_transactions') return {data:[]}
      if(broken&&a>0) return {data:null,error:{message:'page error'}}
      return {data:Array.from({length:Math.max(0,Math.min(b+1,1002)-a)},(_,i)=>({
        wallets:{owner_type:'contractor',owner_id:'c1'},amount:-25,id:'p'+(a+i),created_at:time,status:'completed',
        reference_date:null,processed_by:null,
      }))}
    }}
    return q
  }} as unknown as Parameters<typeof loadRiderPayReport>[0]
  const result = (await loadRiderPayReport(db,scope))!
  expect(result.sheets.find(s=>s.name==='Payouts')!.rows).toHaveLength(1002)
  expect(result.sheets[0].rows[0][13]).toBe(25050)
  broken=true
  await expect(loadRiderPayReport(db,scope)).rejects.toThrow(/payouts/)
})
