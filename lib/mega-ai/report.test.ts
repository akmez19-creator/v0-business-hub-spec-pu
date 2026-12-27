import { describe, expect, it } from 'vitest'
import type { Applicant, Desk, Slot } from '@/lib/recruitment/contract'
import { brief, decisions, jobSummary, links, minutesAgo, scanAge, type Snapshot } from './report'

const now=Date.parse('2026-12-27T10:00:00.000+04:00')
const at=(minutes=0)=>new Date(now+minutes*60_000).toISOString()
const applicant=(changes:Partial<Applicant>={}):Applicant=>({
  id:'private-id',name:'Private applicant',business:'MBM',channel:'messenger',stage:'new',
  details:'private dossier',owner:'private agent',slotId:null,mine:false,lastAt:at(-5),
  messages:[{direction:'in',at:at(-5),text:'private question',attachmentRef:'private-file'}],
  reason:'private reason',verificationNote:'private note',draft:'private answer',canReply:false,
  replyState:'review',sendStatus:null,...changes,
})
const window=(changes:Partial<Slot>={}):Slot=>({
  id:'private-slot',start:at(61),end:at(181),autoInvite:true,paused:false,capacity:1,booked:1,...changes,
})
const desk=(applicants:Applicant[]=[],slots:Slot[]=[]):Desk=>({
  role:'admin',revision:100,settings:{mode:'automatic',intake:'open',rate:75,
    location:'private venue',adIds:['private-ad'],faq:true,collect:true,invite:true},
  applicants,slots,activity:[{at:at(-4),actor:'private staff',action:'private action'}],
  jobComments:[{id:'private-comment',at:at(-1),business:'MBM',text:'private comment',answered:false,hidden:false}],
  interviews:{invited:50,booked:30,awaiting:20,responded:30,before:0},
  background:{enabled:true,lastScan:at(-7),queued:12,checked:24},capacity:{used:95,limit:240,queued:4},
})
const snapshot=(input:Desk=desk()):Snapshot=>({
  at:at(),jobs:jobSummary(input,now),evidence:null,salesScan:at(-3),scanErrors:0,
  outcomes:{questions:13,returned:8,stepped_in:3,receipts:5,failed:0,wa_sent:10},
  sales:{sent:12,held:0,routed:3,failed:0,pending:0,watched:0,matched:0,edited:0,replaced:0,reasons:[]},
})

describe('Private recruitment summary',()=>{
  it('counts each review reason for private applicants only, independent of queue capacity or public comments',()=>{
    const reasons=['eligible','delivery','channel','protected','paused','closed','unclear',undefined] as const
    const people=[
      ...reasons.map(aiReview=>applicant({aiReview})),
      applicant({channel:'whatsapp',business:'DBM',aiReview:'channel'}),
      applicant({replyState:'finished',aiReview:'protected'}),
      applicant({replyState:'answered',channel:'whatsapp',stage:'scheduled',slotId:'private-slot'}),
      applicant({replyState:'queued',stage:'scheduled',slotId:null}),
      applicant({replyState:'sending'}),applicant({replyState:'other',stage:'missed',slotId:'private-slot'}),
      applicant({replyState:undefined}),
    ]
    const jobs=jobSummary(desk([...people,...people.map(p=>({...p,channel:'manual' as const}))]),now)
    expect(jobs).toMatchObject({review:9,answered:1,completed:1,queued:1,booked:1,
      counts:{eligible:1,delivery:1,channel:2,protected:1,paused:1,closed:1,unclear:2},
      enabled:true,lastScan:at(-7),capacity:{used:95,limit:240,queued:4}})
    expect(Object.values(jobs.counts).reduce((total,v)=>total+v,0)).toBe(jobs.review)
    expect(jobSummary(desk(),now)).toMatchObject({review:0,answered:0,completed:0,queued:0,booked:0})
  })
  it('leaves identities, contacts, messages, drafts, reasons, venue and files out of the summaries and exported brief',()=>{
    const item=applicant({name:'Sample Applicant',details:'55550000',messages:[
      {direction:'in',text:'confidential request',at:at(-2),attachmentRef:'private-file'},
      {direction:'out',text:'confidential reply',at:at(-1)}]})
    const source=desk([item],[window()])
    const s=snapshot(source)
    expect(JSON.stringify(s.jobs)).not.toMatch(/private|Sample Applicant|55550000|confidential/i)
    expect(JSON.stringify(decisions(s))+brief(s)).not.toMatch(/private[- ](?:slot|comment|file|agent|venue|note|reason|answer|ad|id|staff|action)|Sample Applicant|55550000|confidential/i)
    expect(item.messages).toHaveLength(2)
  })
  it('counts only enabled future interview windows starting more than an hour away, regardless of headcount',()=>{
    const slots=[window(),window({start:at(60)}),window({end:undefined}),window({autoInvite:false}),
      window({paused:true}),window({start:at(-150),end:at(-30)}),window({start:'invalid'}),
      window({end:'invalid'}),window({end:at(65),start:at(70)})]
    expect(jobSummary(desk([],slots),now).open).toBe(1)
  })
  it.each([[0,false],[1,true],[9999,true],[10000,false],[75.5,false]] as const)('validates the quote setting %s', (rate,hasRate)=>{
    const input=desk()
    input.settings.rate=rate
    input.settings.location='    '
    expect(jobSummary(input,now)).toMatchObject({hasRate,venue:false,invite:true})
  })
})

describe('Review decisions and timing',()=>{
  it('links only current recruitment setup problems to the interview panel',()=>{
    const input=desk()
    input.settings.location=' '
    input.settings.rate=0
    expect(decisions(snapshot(input)).map(d=>d.href)).toEqual(Array(3).fill('/dashboard/storekeeper/recruitment'))
    input.settings.invite=false
    expect(decisions(snapshot(input))).toMatchObject([{href:links.jobs,title:expect.stringMatching(/rate/i)}])
    input.background!.enabled=false
    expect(decisions(snapshot(input))).toEqual([])
    expect(decisions(snapshot(desk([],[window()])))).toEqual([])
  })
  it('links price, product and pack checks without treating staff replies as verified fixes',()=>{
    const s=snapshot(desk([applicant({aiReview:'delivery'})],[window()]))
    s.sales.reasons=['unpriced','product_unmatched','sales_offer_unverified','other'].map(reason=>
      ({reason,label:'Example hold',held:5,matched:4,edited:1,replaced:2}))
    expect(decisions(s).map(d=>d.href)).toEqual(['/dashboard/product-master','/dashboard/mega-ai?view=agent&decision=held','/dashboard/mega-ai?view=agent&decision=held'])
    expect(decisions(s).every(d=>d.detail.includes('4 possible staff replies'))).toBe(true)
    const text=brief(s)
    expect(text).toContain('3 changes to drafts')
    expect(text).toContain('13 product clarifications sent. 8 have a recorded later inbound signal.')
    expect(text).toContain('explicit consent')
    expect(text).toContain('exact offer')
    expect(text).not.toContain('Reconcile uncertain receipts')
    s.outcomes.failed=1
    expect(brief(s)).toContain('Reconcile uncertain receipts')
  })
  it('distinguishes missing or malformed scans from recent and stale scans',()=>{
    for (const value of [undefined,null,'not a date','']) {
      expect(minutesAgo(value,now)).toBeNull()
      expect(scanAge(value,now)).toBe('unavailable')
    }
    expect(scanAge(at(-0.999),now)).toBe('under 1 min ago')
    expect(scanAge(at(-1),now)).toBe('1 min ago')
    expect(scanAge(at(-91.99),now)).toBe('91 min ago')
    expect(minutesAgo(at(2),now)).toBe(0)
    expect(minutesAgo('2026-12-27T09:53:00+04:00',now)).toBe(7)
  })
})
