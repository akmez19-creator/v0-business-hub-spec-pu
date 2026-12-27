import { expect, it, vi } from 'vitest'
import type { Settings, Slot } from './contract'
import { intakeFacts } from './intake'
import { acceptedWindow, invitation } from './invitations'
import { jobQuestion } from './questions'
import { classifyRecruitment, planRecruitmentReply } from './routing'
import { plan, type RecordRow, type Turn } from './store'
import { isWorkApplicationQuestion, workApplicationPrompt } from './work-pattern'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))

const settings:Settings={mode:'automatic',intake:'open',collect:true,faq:true,invite:true,rate:75,location:'Office',adIds:[]}
const slot:Slot={id:'open',autoInvite:true,paused:false,booked:0,capacity:2,start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z'}
const ago=(seconds:number)=>new Date(Date.now()-1000*seconds)
const applicant:RecordRow={id:'id',name:'Applicant',business:'MBM',channel:'whatsapp',contact:'test',stage:'new',
  owner_id:null,owner_name:null,slot_id:null,details:'',updated_at:ago(60)}
function incoming(body:string,age=120):Turn {
  return {body,inbound_id:'in-'+age,received:ago(age),claimed:null,status:null,reply:null,outbound_id:null,
    sent_at:null,reason:null,restricted:false,acknowledged:false,resolved:false}
}
const facts=intakeFacts([])
const ask=(text:string,previous='',controls=settings)=>jobQuestion({text,previous,facts,diary:[slot],settings:controls,acknowledged:false})
const hire='Do u hire part time?'

it.each([hire,'Any part time position available please?','Part time job on weekend if po',
  'Hello, do you hire part-time riders?', 'Part time job on weekends if possible',
  'Do you have any part-time jobs available?', 'Is a part-time position available?'
])('accepts applications without promising work or booking a visit · %s',text=>{
  expect(classifyRecruitment({text,recentJob:false})).toBe('job')
  expect(classifyRecruitment({text,recentJob:false,recentSales:true})).toBe('mixed')
  const result=plan(applicant,[incoming(text)],settings,[slot])
  expect(result).toMatchObject({draft:workApplicationPrompt,automatic:true})
  expect(result.draft).toMatch(/accept applications.*part-time and full-time.*can’t promise.*Saturday, Sunday.*08:00–12:00.*afternoons/)
  expect(result.draft).not.toMatch(/you’re hired|slot|interview|Reply YES|\bRs\b|job is available/i)
  expect(acceptedWindow('YES',result.draft,[slot],settings.location)).toBeNull()
  expect(planRecruitmentReply({name:'Example',details:'',history:[],text,settings,stage:'new',window:slot}).draft).toBe(result.draft)
  expect(intakeFacts([{role:'applicant',text:text.replace('?','')}]).availability).toBeNull()
})

it.each(['Are you hiring full time?', 'Any full time vacancies?', 'Do you hire full-time riders?'])(
  'answers full-time enquiries without requesting a shift or assuming a preference · %s',text=>{
    const result=plan(applicant,[incoming(text)],settings,[slot])
    expect(classifyRecruitment({text,recentJob:false})).toBe('job')
    expect(classifyRecruitment({text,recentJob:false,recentSales:true})).toBe('mixed')
    expect(result.automatic).toBe(true)
    expect(result.draft).toMatch(/accept applications for full-time and part-time.*own vehicle/)
    expect(result.draft).not.toMatch(/shifts|Saturday|Sunday|08:00|interview|booked|hired/i)
    expect(intakeFacts([{role:'applicant',text:text.replace('?','')}]).availability).toBeNull()
    expect(acceptedWindow('YES',result.draft,[slot],settings.location)).toBeNull()
    expect(ask(text,result.draft!)).toBeNull()
    expect(planRecruitmentReply({name:'Example',details:'',history:[],text,settings,stage:'new',window:slot}).draft).toBe(result.draft)
  })

it('answers a greeting followed by a hiring question, then asks only for missing preferences',()=>{
  const draft=plan(applicant,[incoming(hire),incoming('Hello! Can I get more info on this?',140)],settings,[slot]).draft
  expect(draft).toBe(workApplicationPrompt)
  const sent:Turn={...incoming(hire,400),reply:draft,claimed:ago(350),status:'sent',sent_at:ago(349),outbound_id:'out'}
  const period=plan(applicant,[incoming('Saturday and Sunday'),sent],settings,[slot]).draft
  expect(period).toMatch(/08:00–12:00.*afternoons/)
  expect(period).not.toContain('Saturday')
  expect(ask('Morning',period!)).toContain('own vehicle')
  const days=ask('Afternoons',draft!)
  expect(days).toContain('Saturday, Sunday')
  expect(ask('Sunday',days!)).toContain('own vehicle')
  expect(ask('Saturday morning',draft!)).toContain('own vehicle')
  expect(ask('Sat & Sun\nMornings',draft!)).toContain('own vehicle')
  expect(ask('Saturday\nSunday\nAfternoon',draft!)).toContain('own vehicle')
  expect(ask('Sat\nSunday\nCancel my order',draft!)).toBeNull()
  expect(ask('Saturday\nMorning\nBook me',draft!)).toBeNull()
  expect(ask('Yes',draft!)).toBeNull()
  expect(ask('Saturday morning if guaranteed',draft!)).toBeNull()
  expect(ask('Saturday',invitation(slot,settings.location,'en'))).toBeNull()
})

it.each(['Part time','Full time','Part time job','Deliver on Saturday morning','I work part time',
  'Do u hire part time? Cancel my order','Any part time position available please? Call me','Any part time position for a cashier?',
  'Part time job on weekend if possible, order tape','Part time job on weekend if paid Rs 100','Do u hire part time? 55555555',
  'Do u hire part time? Stop', 'Do u hire part time? I do not have a licence','Do u hire part time? 風扇',
])('does not convert uncertain, mixed or ordinary preferences into a hiring enquiry · %s',text=>{
  expect(isWorkApplicationQuestion(text)).toBe(false)
  expect(ask(text)).not.toBe(workApplicationPrompt)
})

it('honours controls, staff activity, existing visits and protected inputs',()=>{
  for (const change of [{mode:'paused'},{intake:'closed'},{intake:'waitlist'},{faq:false},{collect:false}] as const)
    expect(plan(applicant,[incoming(hire)],{...settings,...change},[slot]).draft).not.toBe(workApplicationPrompt)
  expect(plan(applicant,[incoming(hire)],{...settings,mode:'drafts'},[slot]).automatic).toBe(false)
  expect(plan({...applicant,owner_id:'staff'},[incoming(hire)],settings,[slot]).draft).toBeNull()
  expect(plan({...applicant,stage:'scheduled',slot_id:slot.id},[incoming(hire)],settings,[slot]).draft).toBeNull()
  expect(plan(applicant,[{...incoming(hire),restricted:true}],settings,[slot]).draft).toBeNull()
  expect(plan(applicant,[{...incoming(hire),team:{id:'manual',at:ago(50),form:false,delivered:true}}],settings,[slot]).draft).toBeNull()
  expect(ask(hire,workApplicationPrompt)).toBeNull()
  expect(ask(hire,invitation(slot,settings.location,'en'))).toBeNull()
})
