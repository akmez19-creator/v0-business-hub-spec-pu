'use client'
import { useMemo, useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, FlaskConical, RefreshCw } from 'lucide-react'
import type { CaseReport, Check } from '@/lib/mega-ai/case-review'

const labels:Record<Check['state'], string>={
  waiting:'No later reply found',eligible:'Eligible for recheck',later_reply:'Later reply',newer:'Newer message',
  uncertain:'Check delivery',unverified:'Check original',protected:'Protected',closed:'Window or stage closed',paused:'Paused',
}
const checks:Record<Check['automatic'],string>={
  eligible:'Eligible for recheck',blocked:'Automatic reply blocked',held:'Check attempted · no confirmed reply',
  unknown:'Recheck status unavailable',unrecorded:'No recheck recorded',waiting:'Waiting for another check',
  protected:'Checked and skipped',reserved:'Reserved · verify delivery',
}
const base='/dashboard/mega-ai?view=fixes'
const panel='min-w-0 rounded-2xl border bg-card p-4 sm:p-5'
const quiet='text-sm leading-relaxed text-muted-foreground'
const button='inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-medium disabled:opacity-40'
const time=(at:string)=>new Intl.DateTimeFormat('en-GB',{timeZone:'Indian/Mauritius',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(at))
const pageSize=20
const filters=['All','Sales','Recruitment'] as const
type Area=typeof filters[number]
export function filterCases(rows:Check[],area:Area,state:string,plan:string,search:string,automatic='') {
  const q=search.trim().toLowerCase().replace(/^#/,'')
  return rows.filter(r=>(area==='All'||area===r.area) && (!state||state===r.state) && (!plan||r.plan===plan) && (!automatic||automatic===r.automatic) &&
    (!q||[r.id,r.business,r.channel,r.reason,r.detail,labels[r.state],checks[r.automatic],r.checkReason??''].some(value=>value.toLowerCase().includes(q))))
}

type FixOption={id:string,title:string,area:'sales'|'rider',threads:number,scenarios:number}
export function CaseReview({report,fixes}:{report:CaseReport|null,fixes?:FixOption[]|null}) {
  const [area,setArea]=useState<Area>('All')
  const [state,setState]=useState('')
  const [plan,setPlan]=useState('')
  const [automatic,setAutomatic]=useState('')
  const [search,setSearch]=useState('')
  const [page,setPage]=useState(0)
  const summary=useMemo(()=>{
    const rows=report?.rows??[]
    const byPlan=new Map(report?.plans.map(f=>[f.key,f]))
    const tally=new Map<string,number>()
    const progress=new Map<string,number>()
    for(const row of rows) if (area==='All'||row.area===area) {
      tally.set(row.state,(tally.get(row.state)??0)+1)
      progress.set(row.automatic,(progress.get(row.automatic)??0)+1)
    }
    return {byPlan,tally,progress,filtered:filterCases(rows,area,state,plan,search,automatic)}
  },[report,area,plan,state,search,automatic])

  if(!report) return <section role="alert" className={panel}>
    <h1 className="font-semibold">Case review unavailable</h1>
    <p className={quiet}>The full list could not be verified. No cases were cleared. Existing workers run independently.</p>
    <a className="mt-3 inline-block underline" href={base}>Try again</a>
  </section>
  const {rows,plans,sales,applicants,threads,recovery,background,capacity,reviewSent}=report
  const {filtered,tally,progress,byPlan}=summary
  const count=(stage:Check['state'])=>rows.filter(x=>x.state===stage).length
  const total=(status:Check['automatic'],team?:Area)=>rows.filter(r=>r.automatic===status&&(!team||team===r.area)).length
  const first=page*pageSize
  function reset(next:Area='All',group='') {
    setArea(next);setPlan(group);setPage(0);setState('');setSearch('');setAutomatic('')
  }
  const shownPlans=plans.filter(p=>area==='All'||p.area===area)
  const focus=byPlan.get(plan)
  const corrections=shownPlans.filter(group=>group.key.startsWith('wording-'))
  const previous=count('newer')+count('later_reply')
  return <main className="space-y-4 pb-10">
    <header className="space-y-4 rounded-2xl bg-gradient-to-br from-[#102e30] to-[#154d48] p-5 text-white">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Case review</h1>
          <p className="mt-1 text-sm text-teal-100">Sales · 24 hours ending {time(report.until)} · Recruitment and channel checks at {time(report.at)} Mauritius</p>
        </div>
        <a className={button+' border-white/30 hover:bg-white/10'} href={base}><RefreshCw size={16}/>Check latest</a>
      </div>
      <div className="grid grid-cols-2 gap-4 border-y border-white/15 py-4 md:grid-cols-4">
        {[[sales,'Sales holds',threads+' distinct chats'],[applicants,'Recruitment reviews',count('eligible')+' eligible for recheck'],
          [previous,'Later activity',count('later_reply')+' replies · '+count('newer')+' newer messages'],
          [rows.length,'Cases listed',plans.length+' next steps']].map(([n,label,tip])=>
          <div key={label}><div className="text-2xl font-semibold tabular-nums">{n}</div><p className="text-sm">{label}</p><p className="mt-1 text-xs text-teal-100">{tip}</p></div>)}
      </div>
      {report.channelChecks
        ? <p className="text-sm leading-relaxed text-teal-50">Sales can record several holds in one chat. A later message can change the next step without resolving the original request.</p>
        : <p role="alert" className="rounded-xl bg-amber-100 p-3 text-sm text-amber-950">Sales records are listed, but channel checks are unavailable. Later replies and send status are unknown. Check again before acting.</p>}
      <div className="flex flex-wrap gap-2" aria-label="All case results">
        {(Object.keys(labels) as Check['state'][]).map(key=>{
          const n=count(key)
          if (!n) return null
          const active=area==='All' && state===key && !plan && !search
          return <button type="button" key={key} aria-pressed={active}
            onClick={()=>{reset();setState(active?'':key)}}
            className={'min-h-9 rounded-xl border border-white/25 px-3 text-sm '+(active?'bg-white text-teal-950':'hover:bg-white/10')}>
            {labels[key]} · <strong className="tabular-nums">{n}</strong>
          </button>
        })}
      </div>
    </header>
    <section className={panel}>
      <h2 className="font-semibold">Automatic checks</h2>
      <p className={quiet}>Opening this list never sends a reply. Filter by automatic check below to see why a case stayed on hold.</p>
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">Sales · 24-hour period above</h3>
          {reviewSent==null ? <p className={quiet}>Sales recheck totals unavailable</p> : <>
            <p className="text-sm tabular-nums">{total('protected')} checked and skipped · {total('waiting')} waiting for another check · {total('reserved')} reserved</p>
            <p className={quiet}>{total('unrecorded')} without a recorded recheck · {total('unknown','Sales')} unavailable</p>
            <p className={quiet}>{reviewSent} sent after rechecking and no longer listed as holds</p>
          </>}
          <p className={quiet}>Sales checks eligible private messages in batches as capacity allows. Verify delivery before retrying a reserved reply.</p>
        </div>
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">Recruitment · {background?background.enabled?'On':'Off':'Status unavailable'}</h3>
          <p className="text-sm tabular-nums">{total('eligible')} eligible · {total('blocked')} blocked · {total('held')} attempted without a confirmed reply · {total('unknown','Recruitment')} unavailable</p>
          {background&&<p className={quiet}>{background.queued} queued separately for review · {Number.isFinite(Date.parse(background.lastScan))?'Last scan '+time(background.lastScan):'Last scan unavailable'}</p>}
          {capacity&&<p className={quiet}>{capacity.used} of {capacity.limit} reply attempts used in the last hour</p>}
          {report.commentReview&&<p className={quiet}>Job comments · Private replies {report.commentReview.privateSent} · Public notes {report.commentReview.notes} · To verify {report.commentReview.unconfirmed}</p>}
        </div>
      </div>
      <details className="mt-3 border-t pt-3 text-sm">
        <summary className="cursor-pointer font-medium">Other clarifications linked to Sales records</summary>
        <p className={'mt-2 '+quiet}>{report.jobs?'WhatsApp job enquiries · '+report.jobs.sent+' sent · '+report.jobs.other+' without a verified send':'Recruitment clarification totals unavailable'}</p>
        <p className={quiet}>{recovery?'Product questions · '+recovery.sent+' sent · '+recovery.other+' pending or uncertain':'Sales clarification totals unavailable'}</p>
      </details>
    </section>
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="font-semibold">Wording fixes</h2>
          <p className={quiet}>{!fixes?'The comparison is unavailable. Check again before activating a fix.':
            fixes.length?'These changes passed the seven-day comparison. Each needs an AI review and a separate admin decision.':
            'No repeated phrase passed all checks in the seven-day sample. Individual cases still have next steps below.'}</p>
        </div>
        <a href={base+'&tab=wording'} className={button+' border-teal-800 bg-teal-800 text-white hover:bg-teal-900'}><FlaskConical size={16}/>Check for fixes</a>
      </div>
      {fixes?.map(fix=><div key={fix.id} className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <div className="min-w-0 flex-1 basis-64">
          <p className="text-sm font-semibold">{fix.title}</p>
          <p className={quiet}>{fix.area==='sales'?'Sales':'Recruitment'} · {fix.threads} separate chats · {fix.scenarios} test cases</p>
        </div>
        <a className={button+' bg-teal-800 text-white hover:bg-teal-900'} href={base+'&tab=wording&proposal='+encodeURIComponent(fix.id)}>Review fix<ArrowUpRight size={16}/></a>
      </div>)}
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">An admin can activate one tested phrase or undo it. The existing Sales and Recruitment checks still decide whether a reply can go out.</p>
    </section>
    <div className="flex flex-wrap gap-2" aria-label="Teams">
      {filters.map(label=><button key={label} type="button" className={button+(area===label?' border-teal-800 bg-teal-800 text-white':' bg-card')}
        onClick={()=>reset(label)} aria-pressed={area===label}>{label} · {label==='All'?rows.length:label==='Sales'?sales:applicants}</button>)}
    </div>
    {corrections.length>0 && <section className={panel+' border-amber-500/40'}>
      <h2 className="font-semibold">Where the original hold could mislead Sales</h2>
      <p className={quiet}>The latest message changes the recommended action. Choose a group to compare it with the original hold.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {corrections.map(group=><button type="button" key={group.key} aria-pressed={plan===group.key}
          onClick={()=>reset(area,plan===group.key?'':group.key)}
          className={button+(plan===group.key?' border-teal-800 bg-teal-800 text-white':' hover:border-teal-600')}>
          {group.title} · {group.total}
        </button>)}
      </div>
    </section>}
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(250px,0.75fr)_minmax(0,1.6fr)]">
      <section className={panel}>
        <h2 className="font-semibold">Suggested next steps</h2>
        <p className={'mb-3 mt-1 '+quiet}>Select a step to see each case and the evidence behind it.</p>
        <div className="max-h-[45vh] space-y-1.5 overflow-auto lg:max-h-[67vh]">
          {shownPlans.map(group=><button type="button" key={group.key}
            aria-pressed={plan===group.key} onClick={()=>reset(area,plan===group.key?'':group.key)}
            className={'w-full rounded-xl border p-3 text-left hover:border-teal-500 '+(plan===group.key?'border-teal-600 bg-teal-500/10':'')}>
            <span className="flex items-start justify-between gap-2 text-sm font-medium">
              {group.title}<strong className="tabular-nums">{group.total}</strong>
            </span>
            <span className="text-xs text-muted-foreground">{group.area} · {group.threads} {group.threads===1?'chat':'chats'}</span>
          </button>)}
          {!shownPlans.length && <p className={quiet}>No cases in this group.</p>}
        </div>
      </section>
      <section className={panel} aria-label="Case details">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h2 className="font-semibold" aria-live="polite">{filtered.length} {filtered.length===1?'case':'cases'}{focus?' · '+focus.title:''}</h2>
          {(search||plan||state||automatic) && <button className="min-h-9 text-sm underline" onClick={()=>reset(area)}>Clear filters</button>}
        </div>
        {focus && <p className={'mt-1 '+quiet}>{focus.next}</p>}
        <div className="my-3 flex flex-wrap gap-2">
          <input type="search" className="min-h-11 min-w-0 flex-1 basis-44 rounded-xl border bg-background px-3 text-sm" value={search}
            aria-label="Find a case" placeholder="Case ID, reason or channel" onChange={e=>{setSearch(e.target.value);setPage(0)}}/>
          <select aria-label="Filter by result" className="min-h-11 max-w-full rounded-xl border bg-background px-3 text-sm"
            value={state} onChange={e=>{setState(e.target.value);setPage(0)}}>
            <option value="">All results</option>
            {Object.entries(labels).map(([key,label])=>tally.has(key)&&<option key={key} value={key}>{label} ({tally.get(key)})</option>)}
          </select>
          <select aria-label="Filter by automatic check" className="min-h-11 max-w-full rounded-xl border bg-background px-3 text-sm"
            value={automatic} onChange={e=>{setAutomatic(e.target.value);setPage(0)}}>
            <option value="">All automatic checks</option>
            {Object.entries(checks).map(([key,label])=>progress.has(key)&&<option key={key} value={key}>{label} ({progress.get(key)})</option>)}
          </select>
        </div>
        {filtered.length>pageSize && <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
          <span className={quiet}>{first+1}–{Math.min(first+pageSize,filtered.length)} of {filtered.length}</span>
          <div className="flex gap-1">
            <button className={button} disabled={!page} onClick={()=>setPage(page-1)}><ChevronLeft size={14}/>Previous</button>
            <button className={button} disabled={first+pageSize>=filtered.length} onClick={()=>setPage(page+1)}>Next<ChevronRight size={14}/></button>
          </div>
        </div>}
        {!filtered.length&&<p className={quiet}>No matching cases.</p>}
        {filtered.slice(first,first+pageSize).map(r=><article key={r.area+r.id} className="border-t py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="break-all text-xs text-muted-foreground">{r.area} · {r.business} · {r.channel==='messenger'?'Messenger':'WhatsApp'} · {time(r.at)} · #{r.area==='Sales'?r.id:r.id.slice(0,8)}</p>
            <span className="rounded-lg bg-muted px-2 py-1 text-xs font-medium">{labels[r.state]}</span>
          </div>
          <h3 className="mt-2 text-sm font-semibold first-letter:uppercase">{r.reason}</h3>
          <p className={quiet}>{r.detail}</p>
          {r.automatic!=='eligible'&&<p className="mt-1 text-sm font-medium">
            {checks[r.automatic]}{r.checkedAt&&' · '+time(r.checkedAt)}{r.checkReason&&' · '+r.checkReason}
          </p>}
          {!focus&&r.detail!==byPlan.get(r.plan)?.next&&<p className="mt-1 text-sm leading-relaxed">{byPlan.get(r.plan)?.next}</p>}
          {r.area==='Sales' && <a className="mr-4 mt-2 inline-flex min-h-8 items-center gap-1 text-sm font-semibold text-teal-800 hover:underline dark:text-teal-200" href={'/dashboard/inbox?hold='+encodeURIComponent(r.id)} target="_blank" rel="noopener noreferrer">Lead Desk<ArrowUpRight size={15}/></a>}
          <a href={r.href} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-8 items-center gap-1 text-sm font-semibold text-teal-800 hover:underline dark:text-teal-200">{r.area==='Sales'?'Review decision':'View application'}<ArrowUpRight size={15}/></a>
        </article>)}
      </section>
    </div>
  </main>
}
