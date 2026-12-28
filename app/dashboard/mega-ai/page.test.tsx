import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import MegaPage from './page'
import { jobSummary } from '@/lib/mega-ai/report'

const {user,profile,snapshot,phone}=vi.hoisted(()=>({user:vi.fn(),profile:vi.fn(),snapshot:vi.fn(),phone:vi.fn()}))
const views=vi.hoisted(()=>({agent:vi.fn(),audit:vi.fn(),detail:vi.fn(),cases:vi.fn(),replay:vi.fn(),access:vi.fn()}))
vi.mock('@/components/dashboard/ai-workspace-views',()=>({AgentView:views.agent,AuditView:views.audit}))
vi.mock('@/components/dashboard/mega-case',()=>({CaseView:views.detail}))
vi.mock('@/lib/mega-ai/case-review',()=>({reviewEveryCase:views.cases,period:()=>undefined}))
vi.mock('@/lib/mega-ai/review',()=>({runReplay:views.replay}))
vi.mock('@/lib/mega-ai/access',()=>({checkModelAccess:views.access}))
vi.mock('next/navigation',()=>({redirect:(url:string)=>{throw Error('redirect '+url)},useRouter:()=>({refresh:vi.fn()})}))
vi.mock('@/lib/admin-account-panel/server',()=>({phoneContext:phone}))
vi.mock('@/lib/mega-ai/load',()=>({loadSnapshot:snapshot}))
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({
  auth:{getUser:user},from:()=>({select:()=>({eq:()=>({single:profile})})})
})}))

beforeEach(()=>{
  vi.resetAllMocks()
  user.mockResolvedValue({data:{user:{id:'test'}}})
  profile.mockResolvedValue({data:{approved:true,role:'admin'}})
  phone.mockResolvedValue(null)
  views.agent.mockResolvedValue(<h1>Agent controls</h1>)
  views.audit.mockResolvedValue(<h1>Staff comparison</h1>)
  views.detail.mockResolvedValue(<h1>Case details</h1>)
  views.replay.mockResolvedValue({until:'2026-12-27T10:00:00Z',sales:13,rider:25,candidates:[],version:'test'})
  views.access.mockResolvedValue('available')
})

it.each(['phone','support','storekeeper','pending','signed out'])('denies %s before reading a snapshot',async kind=>{
  if (kind==='phone') phone.mockResolvedValue({role:'admin'})
  if (kind==='support') user.mockResolvedValue({data:{user:{app_metadata:{support_view:true}}}})
  if (kind==='storekeeper') profile.mockResolvedValue({data:{approved:true,role:kind}})
  if (kind==='pending') profile.mockResolvedValue({data:{approved:false,role:'admin'}})
  if (kind==='signed out') user.mockResolvedValue({data:{user:null}})
  await expect(MegaPage()).rejects.toThrow(/redirect/)
  expect(snapshot).not.toHaveBeenCalled()
})

it('renders admin questions, read-only chat and separate counts, even without optional evidence',async()=>{
  const jobs=jobSummary({role:'admin',revision:1,activity:[],slots:[],
    settings:{location:'',rate:75,invite:true,mode:'automatic',intake:'open',faq:true,collect:true,adIds:[]},
    background:{enabled:true,lastScan:new Date().toISOString(),queued:0,checked:0},
    applicants:[{id:'sample',name:'private-applicant',channel:'messenger',replyState:'review',aiReview:'channel',
      business:'MBM',details:'',stage:'new',slotId:null,owner:null,mine:false,lastAt:new Date().toISOString(),
      messages:[],draft:null,reason:null,canReply:false,sendStatus:null}]},Date.now())
  snapshot.mockResolvedValue({at:'2026-12-27T10:00:00Z',salesScan:null,scanErrors:0,jobs,evidence:null,
    sales:{sent:77,held:3,failed:0,pending:0,matched:2,reasons:[{reason:'unpriced',label:'product has no price',held:3,edited:1,replaced:1,matched:2}],routed:9},
    outcomes:{wa_sent:35,receipts:21,failed:1,questions:5,returned:3,stepped_in:2}})
  const html=renderToStaticMarkup(await MegaPage())
  for (const word of ['?view=fixes','?view=agent&amp;decision=held','?view=audit','Ask Mega AI','Read only','AI vs Agents','Recruitment review','9 Recruitment handoffs',
    'When is the next open interview?','Examples unavailable','Which selling prices','mega-ai-review.txt']) expect(html).toContain(word)
  expect(html).not.toContain('private-applicant')
  expect(html).not.toMatch(/NaN|undefined/)
  expect(snapshot).toHaveBeenCalledWith('test')
})

const page=(view:string,opts:Record<string,string>={})=>MegaPage({searchParams:Promise.resolve({view,...opts})})
it.each(['home','agent','audit','case','fixes'])('blocks managers before loading %s or checking access',async view=>{
  profile.mockResolvedValue({data:{role:'manager',approved:true}})
  await expect(page(view,{check:'access'})).rejects.toThrow('redirect /dashboard')
  for (const load of [snapshot,...Object.values(views)]) expect(load).not.toHaveBeenCalled()
})

it('renders the correct view without side effects on unrelated views',async()=>{
  const html=renderToStaticMarkup(await page('agent',{decision:'held'}))
  expect(html).toContain('Agent controls')
  expect(html).toContain('Admin workspace')
  expect(views.agent).toHaveBeenCalledWith({params:{view:'agent',decision:'held'}})
  expect(views.audit).not.toHaveBeenCalled()
  expect(renderToStaticMarkup(await page('audit',{days:'7'}))).toContain('Staff comparison')
  expect(views.audit).toHaveBeenCalledWith({params:{view:'audit',days:'7'}})
  expect(renderToStaticMarkup(await page('case',{action:'12'}))).toContain('Case details')
  expect(views.detail).toHaveBeenCalledWith({action:'12'})
  for (const load of [views.replay,views.access,snapshot]) expect(load).not.toHaveBeenCalled()
})

it('does not check provider access on routine views, reports limited access honestly',async()=>{
  views.cases.mockResolvedValue(null)
  expect(renderToStaticMarkup(await page('fixes'))).toContain('Case review unavailable')
  expect(views.cases).toHaveBeenCalledWith('test',undefined)
  expect(views.replay).not.toHaveBeenCalled()
  const html=renderToStaticMarkup(await page('fixes',{tab:'wording'}))
  expect(html).toContain('No wording changes qualify')
  expect(html).not.toContain('Approve for release')
  expect(views.access).not.toHaveBeenCalled()
  expect(views.replay).toHaveBeenCalledWith('test')
  const lookup=renderToStaticMarkup(await page('fixes',{check:'access'}))
  expect(views.access).toHaveBeenCalledTimes(1)
  expect(lookup).toContain('Credits and generation remain untested')
  views.replay.mockRejectedValueOnce(Error('offline'))
  expect(renderToStaticMarkup(await page('fixes',{tab:'wording'}))).toContain('No tests ran')
})
it('only offers review links for tested supported proposals, with no provider requests or transcript exposure',async()=>{
  const at='2026-12-27T10:00:00Z'
  views.cases.mockResolvedValue({at,until:at,channelChecks:true,sales:1,applicants:0,threads:1,rows:[],plans:[],recovery:null,jobs:null})
  const fix={id:'buy-one-or-two',title:'Ask about the exact product',area:'sales',threads:3,scenarios:31,
    supported:true,regressions:0,patch:'private-check'}
  views.replay.mockResolvedValueOnce({candidates:[fix,{...fix,id:'unsafe',regressions:1},{...fix,id:'unsupported',supported:false}]})
  const result=renderToStaticMarkup(await page('fixes'))
  expect(result).toContain('Review fix')
  expect(result).toContain('tab=wording&amp;proposal=buy-one-or-two')
  expect(result).toContain('3 separate chats')
  expect(result).not.toMatch(/private-check|unsafe|unsupported/)
  expect(views.access).not.toHaveBeenCalled()
  views.replay.mockRejectedValueOnce(new Error('timeout'))
  const failed=renderToStaticMarkup(await page('fixes'))
  expect(failed).toContain('Case review')
  expect(failed).toContain('comparison is unavailable')
  expect(failed).not.toContain('Review fix')
})
