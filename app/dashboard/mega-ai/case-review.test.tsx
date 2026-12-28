import { expect, it, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { CaseReview, filterCases } from './case-review'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { classify, period, reviewEveryCase, salesReviews, recoveries } from '@/lib/mega-ai/case-review'
import type { SalesCase } from '@/lib/mega-ai/sales-cases'
import type { Applicant, Desk } from '@/lib/recruitment/contract'
import { linkedApplicant } from '@/components/recruitment/panel'

const m=vi.hoisted(()=>({auth:vi.fn(),read:vi.fn(),sales:vi.fn(),ledger:vi.fn(),summary:vi.fn(),transaction:vi.fn(),query:vi.fn()}))
vi.mock('@/lib/mega-ai/sales-cases',()=>({salesCases:m.sales,ledgerOnly:m.ledger}))
vi.mock('@/lib/mega-ai/sales',()=>({salesSummary:m.summary}))
vi.mock('@/lib/recruitment/store',()=>({transaction:m.transaction,actorFor:m.auth,readDesk:m.read}))
const at='2026-12-27T23:53:00.000Z'
const sample:SalesCase={id:'1',thread:'opaque-no-export',at,business:'MBM',channel:'messenger',
  reason:'sales_offer_unverified',issue:'missing_product',state:'waiting',detail:'Verified with no later reply.'}
const person:Applicant={id:'0f40c800-ad84-45f8-8a23-01ee68685330',name:'Private Person',
  aiReview:'channel',replyState:'review',stage:'new',slotId:null,channel:'messenger',business:'DBM',
  details:'Do not include',owner:null,mine:false,reason:null,canReply:false,sendStatus:null,lastAt:at,
  draft:'Private text',messages:[{direction:'in',text:'secret details',at}],sourceCheck:'quoted'}
const desk=(applicants:Applicant[])=>({role:'admin',applicants,settings:{mode:'automatic'}} as Desk)
beforeEach(()=>{
  vi.clearAllMocks()
  m.transaction.mockImplementation(fn=>fn({query:m.query}))
  m.auth.mockResolvedValue({role:'admin'})
  m.read.mockResolvedValue(desk([person]))
  m.sales.mockResolvedValue([sample])
  m.summary.mockResolvedValue({held:1})
  m.query.mockResolvedValue({rows:[{sent:4,other:1}]})
})

it('accounts for all 367 decisions and 60 flagged applications without counting replies or exposing text',()=>{
  const sales=Array.from({length:367},(_,i)=>({...sample,id:String(i+1),thread:'opaque-'+(i%231)}))
  const jobs=Array.from({length:60},(_,i)=>({...person,id:String(i+1)}))
  const r=classify(sales,desk([...jobs,{...person,replyState:'answered'},{...person,channel:'manual'},{...person,replyState:'queued'}]))
  expect(r).toMatchObject({sales:367,threads:231,applicants:60})
  expect(r.rows).toHaveLength(427)
  expect(r.plans.reduce((sum,p)=>sum+p.total,0)).toBe(427)
  expect(new Set(r.rows.map(x=>x.area+x.id)).size).toBe(427)
  expect(JSON.stringify(r)).not.toMatch(/opaque-|Private Person|Private text|Do not include|secret details/)
  expect(filterCases(r.rows,'Sales','waiting','','#367')).toHaveLength(1)
  expect(filterCases(r.rows,'All','unverified','','quoted')).toHaveLength(0)
  expect(filterCases(r.rows,'Recruitment','unverified','','earlier')).toHaveLength(60)
  expect(filterCases(r.rows,'All','','sales-missing_product','')).toHaveLength(367)
  expect(()=>classify([sample,sample],desk([]))).toThrow('Duplicate')
})

it('prioritises customer corrections over an old product or locality recommendation without assuming a send',()=>{
  const signals=['job','declined','mixed','support','stop'] as const
  const r=classify(signals.map((signal,i)=>({...sample,signal,id:String(i),state:'protected',reason:i?'locality_unmatched':'product_unmatched'})),desk([]))
  expect(r.rows.map(row=>row.plan)).toEqual(signals.map(key=>'wording-'+key))
  expect(r.rows.every(row=>row.state==='protected' && row.detail.includes('Original hold'))).toBe(true)
  expect(r.rows[0].reason).toContain('job enquiry')
  expect(r.rows[1].reason).toContain('Stop the sales')
  expect(r.plans.map(plan=>plan.next).join(' ')).not.toMatch(/doorstep|exact item|clarification/)
  const html=renderToStaticMarkup(<CaseReview report={{...r,at,until:at,recovery:null,jobs:null,channelChecks:true}}/>)
  expect(html).toContain('Where the original hold could mislead Sales')
  expect(html).toContain('Keep the job enquiry out of Sales')
  expect(html).toContain('Stop the sales follow-up')
  expect(html).not.toMatch(/doorstep|exact item|opaque-no-export/)
  const later=classify([{...sample,state:'later_reply',signal:'job'}],desk([]))
  expect(later.rows[0].plan).toBe('sales-later_reply')
})
it('retains a distinct next step per reason and gives later activity and safety blocks priority',()=>{
  const states=['uncertain','later_reply','newer','unverified','protected','closed','waiting'] as const
  const r=classify(states.map((state,i)=>({...sample,id:String(i),state})),desk([
    {...person,id:'a',aiReview:'eligible',sendStatus:'unknown'},
    {...person,id:'b',aiReview:'eligible',owner:'outside'},
    {...person,id:'c',aiReview:'eligible',sourceCheck:undefined},
    {...person,id:'d',aiReview:'channel',sourceCheck:'mixed'},
    {...person,id:'e',aiReview:'channel',sourceCheck:'removed'},
  ]))
  expect(r.rows.filter(row=>row.plan==='sales-missing_product')).toHaveLength(1)
  expect(r.rows.filter(row=>row.state==='uncertain')).toHaveLength(2)
  expect(r.rows.filter(row=>row.state==='protected')).toHaveLength(3)
  expect(r.rows.filter(row=>row.state==='eligible').map(r=>r.id)).toEqual(['c'])
  expect(r.rows.find(row=>row.id==='e')?.reason).toBe('Deleted message')
  expect(r.rows.find(row=>row.state==='later_reply')?.plan).toBe('sales-later_reply')
})

it('uses admin-only read transactions, surfaces incomplete coverage, and accepts a pinned period',async()=>{
  m.auth.mockResolvedValueOnce({role:'storekeeper'})
  await expect(reviewEveryCase('x')).rejects.toThrow('Admin')
  expect(m.sales).not.toHaveBeenCalled()
  m.summary.mockResolvedValueOnce({held:2})
  await expect(reviewEveryCase('x')).rejects.toThrow('Incomplete')
  const report=await reviewEveryCase('x',new Date(at))
  expect(report.until).toBe(at)
  expect(m.transaction.mock.calls.every(c=>c[1]===true)).toBe(true)
  expect(m.sales).toHaveBeenLastCalledWith(expect.anything(),new Date(at))
  const html=renderToStaticMarkup(<CaseReview report={report}/>)
  for(const str of ['2 cases','Sales holds','Recruitment reviews','4 sent','1 without a verified send','1 pending or uncertain','?hold=1',
    '?view=case&amp;action=1','?applicant='+person.id,'Check for fixes']) expect(html).toContain(str)
  expect(html).not.toMatch(/opaque-no-export|Private Person|Private text|secret details/)
})
it('keeps the holds visible on channel failure and never reports missing evidence as no reply',async()=>{
  m.sales.mockRejectedValueOnce(new Error('private data'))
  m.ledger.mockResolvedValueOnce([{...sample,state:'unverified',detail:'No channel data'}])
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{})
  try {
    const report=await reviewEveryCase('admin')
    expect(report.channelChecks).toBe(false)
    expect(report.rows).toHaveLength(2)
    const html=renderToStaticMarkup(<CaseReview report={report}/>)
    expect(html).toContain('channel checks are unavailable')
    expect(html).not.toMatch(/No later reply found|Cases checked|private data/)
    expect(m.query).toHaveBeenCalledWith('rollback to savepoint channel_check')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private data')
  } finally {warn.mockRestore()}
})

it('recognises a fresh overview time only and a single applicant from the authenticated view',()=>{
  const date=Date.parse(at)
  expect(period(at,date+100)).toEqual(new Date(at))
  for(const invalid of [[at],null,'2026-01-01','malformed']) expect(period(invalid,date)).toBeUndefined()
  expect(period(at,date-1)).toBeUndefined()
  expect(period(at,date+49*3600000)).toBeUndefined()
  const q='?applicant='+person.id
  expect(linkedApplicant(desk([person]),q)).toEqual(person)
  expect(linkedApplicant(desk([person]),q+'&applicant='+person.id)).toBeUndefined()
  expect(linkedApplicant(desk([]),q)).toBeUndefined()
  expect(linkedApplicant({...desk([person]),role:'storekeeper'},q)).toBeUndefined()
})

it('keeps Recruitment checks distinct from eligibility, blocked applications and the separate queue',()=>{
  const r=classify([],{
    ...desk([{...person,id:'1',reviewedWithoutReply:true},{...person,id:'2',aiReview:'eligible'},
      {...person,id:'3',aiReview:'protected'},{...person,id:'4',replyState:'queued'}]),
    background:{lastScan:at,enabled:true,queued:1,checked:1},capacity:{used:7,limit:240,queued:3},
  })
  expect(r.applicants).toBe(3)
  expect(filterCases(r.rows,'Recruitment','','','','held').map(row=>row.id)).toEqual(['1'])
  const html=renderToStaticMarkup(<CaseReview report={{...r,at,until:at,recovery:null,jobs:null,channelChecks:true}}/>)
  for (const text of ['1 eligible · 1 blocked · 1 attempted without a confirmed reply','Check attempted · no confirmed reply','1 queued separately for review',
    '7 of 240 reply attempts','Reply to an earlier message','Filter by automatic check']) expect(html).toContain(text)
  expect(html).not.toMatch(/Private Person|Private text|secret details|checked without a reply/i)
})

it('counts only audited sends and keeps missing, inconsistent and private marker data out of successful checks',async()=>{
  const pg=new PGlite()
  const db=pg as unknown as Client
  const end=new Date('2020-01-03T00:00:00Z')
  try {
    await pg.exec(`create table inbox_ai_agent_actions(id bigint,decision text,channel text,created_at timestamptz,assist jsonb,audit_id bigint)`)
    const markers=[
      ['protected','order'],['waiting','capacity'],['reserved','interest'],['sent','product'],
      ['sent','locality'],['protected','private data'],['sent','product'],['sent','attachment'],
    ]
    for (const [i,[status,reason]] of markers.entries()) {
      await pg.query(`insert into inbox_ai_agent_actions values ($1,$2,'whatsapp',$3,$4,$5)`,
        [i+1,[3,4,7].includes(i)?'sent':'held',i===7?'2020-01-04':'2020-01-02T23:00:00Z',
          {heldReview:{status,reason,at:'2020-01-02T23:10:00Z',text:'secret details'}},i===4?null:123])
    }
    await pg.exec(`alter table inbox_ai_agent_actions add provider_message_id text;
      insert into inbox_ai_agent_actions values
        (100,'sent','comment','2020-01-02T23:00:00Z','{"jobComment":true,"publicNoteId":"note"}',1,'private'),
        (101,'held','comment','2020-01-02T23:00:00Z','{"jobComment":true}',null,null),
        (102,'held','comment','2020-01-02T23:00:00Z','{"jobComment":true}',2,'private-two');`)
    const reviews=await salesReviews(db,end)
    expect(reviews.comments).toEqual({privateSent:2,notes:1,unconfirmed:1})
    expect(reviews.sent).toBe(1)
    expect(await recoveries(db,end)).toEqual({sent:0,other:0})
    const r=classify([1,2,3,6,7,9].map(id=>({...sample,id:String(id)})),desk([]),reviews)
    expect(r.rows.find(row=>row.id==='3')?.plan).toBe('sales-uncertain')
    expect([...r.rows].sort((a,b)=>a.id.localeCompare(b.id)).map(row=>row.automatic)).toEqual(['protected','waiting','reserved','unknown','unknown','unrecorded'])
    expect(filterCases(r.rows,'Sales','','','capacity').map(row=>row.id)).toEqual(['2'])
    const html=renderToStaticMarkup(<CaseReview report={{...r,at,until:at,recovery:null,jobs:null,channelChecks:true}}/>)
    expect(html).toContain('1 checked and skipped · 1 waiting for another check · 1 reserved')
    expect(html).toContain('1 sent after rechecking')
    expect(html).toContain('Private replies 2 · Public notes 1 · To verify 1')
    expect(html).not.toMatch(/private data|secret details|opaque-no-export/)
  } finally {await pg.close()}
})
