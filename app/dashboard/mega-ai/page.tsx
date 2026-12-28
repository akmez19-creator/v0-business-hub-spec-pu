import { redirect } from 'next/navigation'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { createClient } from '@/lib/supabase/server'
import { loadSnapshot } from '@/lib/mega-ai/load'
import { MegaConsole } from './console'
import { Activity, GitCompareArrows, LayoutDashboard, Network, FlaskConical } from 'lucide-react'
import { AgentView, AuditView } from '@/components/dashboard/ai-workspace-views'
import { CaseView } from '@/components/dashboard/mega-case'
import { runReplay } from '@/lib/mega-ai/review'
import { checkModelAccess } from '@/lib/mega-ai/access'
import { ReviewPanel } from './review-panel'
import { period, reviewEveryCase } from '@/lib/mega-ai/case-review'
import { CaseReview } from './case-review'

export const dynamic='force-dynamic'
export const runtime='nodejs'
export const metadata={title:'Mega AI | Made by Moris'}

type Params=Record<string,string|string[]|undefined>
const base='/dashboard/mega-ai'
const views=[
  ['home','Overview',LayoutDashboard], ['agent','AI Agent',Activity],
  ['audit','AI vs Agents',GitCompareArrows], ['fixes','Proposed fixes',FlaskConical],
] as const

export default async function MegaPage({searchParams}:{searchParams?:Promise<Params>}={}) {
  if (await phoneContext()) redirect('/dashboard')
  const auth=await createClient()
  const {data:{user},error}=await auth.auth.getUser()
  if (error || !user?.id) redirect('/auth/login')
  if (user.app_metadata?.support_view) redirect('/dashboard')
  const {data,error:profileError}=await auth.from('profiles').select('role,approved').eq('id',user.id).single()
  if (profileError || data?.approved!==true || data.role!=='admin') redirect('/dashboard')
  const params:Params=await searchParams??{}
  const active=params.view==='case'?'agent':views.find(([key])=>key===params.view)?.[0]??'home'
  const content=await viewContent(user.id,params)
  return <div className="mx-auto w-full min-w-0 max-w-[1400px] space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 border-b pb-3">
      <div className="flex items-center gap-2.5">
        <span className="grid size-10 place-items-center rounded-xl bg-teal-900 text-teal-100"><Network size={22}/></span>
        <div><div className="text-lg font-semibold leading-tight tracking-tight">Mega AI</div>
          <div className="text-xs text-muted-foreground">Admin workspace</div></div>
      </div>
      <nav aria-label="Mega AI" className="grid w-full grid-cols-2 gap-1 rounded-2xl bg-muted p-1 sm:w-auto sm:grid-cols-4">
        {views.map(([key,label,Icon])=><a key={key} aria-current={active===key?'page':undefined}
          href={key==='home'?base:base+'?view='+key}
          className={'flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-2 text-sm font-medium '+(active===key
            ?'bg-card text-teal-900 shadow-sm dark:text-teal-200':'text-muted-foreground hover:text-foreground')}>
          <Icon size={16} aria-hidden="true"/>{label}
        </a>)}
      </nav>
    </div>
    {content}
  </div>
}

async function viewContent(userId:string,params:Params) {
  if (params.view==='agent') return AgentView({params})
  if (params.view==='audit') return AuditView({params})
  if (params.view==='case') return CaseView({action:typeof params.action==='string'?params.action:''})
  if (params.view==='fixes' && params.tab!=='wording' && params.check!=='access') {
    const report=await reviewEveryCase(userId,period(params.until)).catch(error=>{
      const code=(error as {code?:string})?.code
      console.error('[mega-ai] Case review unavailable',typeof code==='string' && /^[0-9A-Z]{5}$/.test(code)?code:'unknown')
      return null
    })
    // Local comparison only. Never start a paid review from a page load.
    const fixes=report?.channelChecks ? await runReplay(userId)
      .then(r=>r.candidates.filter(p=>p.supported && !p.regressions).map(({id,title,area,threads,scenarios})=>
        ({id,title,area,threads,scenarios}))).catch(()=>null) : null
    return <CaseReview report={report} fixes={fixes} key={report?.at}/>
  }
  if (params.view==='fixes') {
    const [report,access]=await Promise.all([
      runReplay(userId).catch(()=>null),
      params.check==='access'?checkModelAccess():null,
    ])
    const initialId=typeof params.proposal==='string'?params.proposal:undefined
    return <ReviewPanel key={report?.version} initialId={initialId} report={report} access={access}/>
  }
  const snapshot=await loadSnapshot(userId).catch(()=>{
    console.error('[mega-ai] Read-only summary unavailable')
    return null
  })
  if (!snapshot) return <div role="alert" className="mx-auto mt-10 max-w-lg rounded-2xl border bg-card p-6">
    <h1 className="font-semibold">Mega AI couldn’t verify the current figures</h1>
    <p className="mt-2 text-sm text-muted-foreground">The Sales and Recruitment workers run independently of this page.</p>
    <a href="/dashboard/mega-ai" className="mt-4 inline-block underline">Try again</a>
  </div>
  return <MegaConsole key={snapshot.at} snapshot={snapshot}/>
}
