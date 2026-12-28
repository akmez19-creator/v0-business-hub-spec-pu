'use client'

import { useRef, useState } from 'react'
import { ArrowRight, Check, ChevronDown, Download, FlaskConical, LoaderCircle, RefreshCw } from 'lucide-react'
import type { Proposal, Replay } from '@/lib/mega-ai/replay'
import type { Reviews, Approval } from '@/lib/mega-ai/review'
import { LiveChoice, LiveRules, useLiveWording } from './live-wording'
import type { ModelAccess } from '@/lib/mega-ai/access'

const path='/dashboard/mega-ai?view=fixes&tab=wording'
const button='inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-teal-800 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-900 disabled:opacity-50'
const card='min-w-0 rounded-2xl border bg-card p-4 sm:p-5'
const small='text-sm leading-relaxed text-muted-foreground'
const problems:Record<string,string>={
  denied:'Only an approved admin can review changes. Sign in again.',
  stale:'The results changed or expired. Refresh the comparison before continuing.',
  access:'OpenAI did not grant access to GPT-6.3 Astra. Check the project’s model access.',
  credits:'OpenAI reported a billing or usage limit. The comparison is still available.',
  invalid:'The model’s answer could not be verified. No change was approved.',
  unavailable:'The review service is unavailable. Please try again later.',
}
const reasons={
  consistent:'Astra recommends this wording. You can review each phrase separately.',
  limited_history:'Astra needs more history before recommending this change.',
  conflict:'Astra found a conflict. Keep the current behaviour.',
  uncertain:'Astra could not verify the benefit. Keep the current behaviour.',
}
function status(p:Proposal) {
  if (!p.occurrences) return 'Example only'
  if (p.regressions) return 'Conflict'
  return p.supported?'Ready for review':'More evidence needed'
}
function Access({access}:{access:ModelAccess|null}) {
  return access?<p className={card+' text-sm'} role="status">GPT-6.3 Astra · {access==='available'
    ?'OpenAI lists this model for this project. No text was generated. Credits and generation remain untested.'
    :access==='denied'?'Model lookup was denied for this project.':'Model access could not be verified.'}</p>:null
}
function DownloadApproval({approval}:{approval:Approval}) {
  const {patch,...record}=approval
  const name='mega-ai-'+record.decision.id+'-'+record.decision.patchId.slice(0,10)
  return <div className="mt-4 space-y-3 border-t pt-4">
    <p role="status" className="flex items-center gap-2 text-sm font-semibold"><Check size={16}/> Approved for a separate release</p>
    <p className={small}>Save the change and its signed receipt before leaving this page. This receipt is held in this tab only. Download approval has no effect on live rules.</p>
    <div className="flex flex-wrap gap-2">
      <a className={button} download={name+'.patch'} href={'data:text/plain;charset=utf-8,'+encodeURIComponent(patch)}><Download size={16}/> Download patch</a>
      <a className={button} download={name+'.json'} href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(record,null,2))}><Download size={16}/> Save receipt</a>
    </div>
  </div>
}

export function ReviewPanel({report,access,initialId}:{report:Replay|null,access:ModelAccess|null,initialId?:string}) {
  const [index,select]=useState(()=>Math.max(0,report?.candidates.findIndex(p=>p.supported && p.id===initialId)??-1))
  const live=useLiveWording(report?.until)
  const [reviews,setReviews]=useState<Reviews>([])
  const [checked,setChecked]=useState(false)
  const [approved,setApproved]=useState<Approval|null>(null)
  const [busy,setBusy]=useState(false)
  const lock=useRef(false)
  const [error,setError]=useState('')
  if (!report) return <div className="space-y-3">
    <Access access={access}/>
    <section className={card} role="alert"><h1 className="font-semibold">Message history unavailable</h1>
      <p className={small}>No tests ran. Live automation continues independently.</p>
      <div className="mt-3 flex gap-4"><a href={path} className="underline">Try again</a>
        <a href="/dashboard/mega-ai?view=fixes" className="underline">Open full case review</a>
      </div>
    </section>
    <LiveRules controls={live}/>
  </div>
  const p=report.candidates[index]
  const eligible=report.candidates.filter(item=>item.supported).length
  const result=reviews.find(r=>r.id===p?.id)
  const stamp=new Intl.DateTimeFormat('en-GB',{timeZone:'Indian/Mauritius',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(report.until))

  async function submit(action:'review'|'approve') {
    if (!report || lock.current || live.stale || approved || !eligible || (action==='approve' && (!checked || !p?.supported || !result?.proof))) return
    lock.current=true
    setBusy(true)
    setError('')
    const payload={action,version:report.version,until:report.until,...(action==='approve'?{id:p.id,confirmed:true,proof:result?.proof}:{})}
    try {
      const response=await fetch('/api/mega-ai/review',{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',
        body:JSON.stringify(payload),signal:AbortSignal.timeout(45000)})
      const data=await response.json()
      if (!response.ok) setError(problems[data.error]||problems.unavailable)
      else if (action==='review' && Array.isArray(data.reviews)) setReviews(data.reviews)
      else if (action==='approve' && data.approval?.decision?.patchId===p.patchId && data.approval?.patch===p.patch)
        setApproved(data.approval)
      else setError(problems.invalid)
    } catch {setError(problems.unavailable)}
    finally {lock.current=false;setBusy(false)}
  }

  return <main className="space-y-4 pb-10">
    <a className="inline-flex min-h-10 items-center text-sm font-semibold underline" href="/dashboard/mega-ai?view=fixes">← All holds and follow-ups</a>
    <Access access={access}/>
    <header className="rounded-2xl bg-gradient-to-br from-[#102e30] to-[#154d48] p-5 text-white sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Wording changes</h1>
          <p className="mt-1 text-sm text-teal-100">7 days ending {stamp} · Mauritius · Private messages</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a className="inline-flex min-h-11 items-center px-3 text-sm underline" href="#live-wording">Manage live wording</a>
          <a className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/30 px-3 text-sm hover:bg-white/10" href={path}><RefreshCw size={16}/>Refresh comparison</a>
        </div>
      </div>
      <div className="mt-5 grid grid-cols-3 gap-3 border-t border-white/20 pt-4">
        {[[report.sales,'Sales messages'],[report.rider,'Recruitment messages'],[eligible,live.stale?'Previous proposals':'Wording changes ready']].map(([n,title])=>
          <div key={title}><div className="text-2xl font-semibold tabular-nums">{n.toLocaleString('en-GB')}</div><p className="text-xs text-teal-100 sm:text-sm">{title}</p></div>)}
      </div>
    </header>
    <section className={card+' flex flex-wrap items-center justify-between gap-4'}>
      <div className="min-w-0 flex-1 basis-72">
        <h2 className="font-semibold">{live.stale?'Refresh the comparison to test another phrase':eligible?'Review repeated wording with GPT-6.3 Astra':'No wording changes qualify for approval yet'}</h2>
        <p className={small}>{live.stale?'The previous results can no longer activate a phrase. You can still undo active wording below.':eligible?'This optional check sends only approved vocabulary and counts to OpenAI and may use paid credits. For recommended changes, choose Review and activate to check one phrase before confirming.':'Each wording change needs the same phrase in at least two separate held conversations. Other issues appear in the full case review.'}</p>
      </div>
      {live.stale && <a href={path} className={button}>Refresh comparison</a>}
      {!eligible && <a href="/dashboard/mega-ai?view=fixes" className={button}>Open full case review</a>}
      {!!eligible && !live.stale && <button type="button" className={button} disabled={busy||!!reviews.length||!!live.change} onClick={()=>submit('review')}>
        {busy && !reviews.length?<LoaderCircle size={16} className="animate-spin"/>:<FlaskConical size={16}/>}
        {reviews.length?'AI review complete':busy?'Reviewing…':'Review '+eligible+' with Astra'}
      </button>}
    </section>
    {error && <p className={card+' border-amber-500 text-sm'} role="alert">{error}</p>}
    {p && <div className="grid items-start gap-4 lg:grid-cols-[minmax(16rem,0.8fr)_minmax(0,1.35fr)]">
      <nav aria-label="Wording changes" className="min-w-0 space-y-2">
        {report.candidates.map((item,i)=><button key={item.id} type="button" aria-pressed={i===index} disabled={busy||!!live.change||!!live.busy && live.busy!=='list'}
          onClick={()=>{select(i);setChecked(false);live.cancel()}} className={'block w-full rounded-2xl border p-4 text-left text-sm '+(i===index
          ?'border-teal-600 bg-teal-500/10 ring-1 ring-teal-600':'bg-card hover:border-teal-600')}>
          <div className="mb-2 flex flex-wrap justify-between gap-1 text-xs font-medium text-muted-foreground">
            <span>{item.area==='sales'?'Sales':'Recruitment'} · {item.threads} chats</span>
            <span>{live.stale && item.supported?'Refresh required':reviews.find(r=>r.id===item.id)?.proof?'Recommended':status(item)}</span>
          </div>
          <span className="font-medium">{item.title}</span>
        </button>)}
      </nav>
      <article className={card+' space-y-4'} key={p.id}>
        <h2 className="text-lg font-semibold tracking-tight">{p.title}</h2>
        {(live.stale||!p.supported||!result?.proof||!live.view) && <div className="flex flex-wrap gap-2">{p.phrases.map(text=><span key={text} className="rounded-xl bg-muted px-3 py-2 text-sm">“{text}”</span>)}</div>}
        <p className={small}>{p.area==='sales'
          ?'Ask which product the customer means. The existing staff evidence and sending checks still apply. No product or quantity is assumed.'
          :'Ask once whether the person is applying for delivery work. Existing checks for customer issues and interview consent stay in place.'}</p>
        <div className="rounded-xl border px-4 py-3">
          <p className="text-sm font-semibold">Messages matching this rule</p>
          <div className="my-2 flex items-center gap-3 text-lg font-semibold tabular-nums">
            <span>{p.oldMatches} {live.stale?'before':'now'}</span><ArrowRight size={16}/><span>{p.newMatches} proposed</span>
          </div>
          <p className={small}>{p.changed} changed matches · {p.occurrences} matching holds across {p.threads} chats</p>
          <p className={small}>{p.scenarios} additional test cases · {p.regressions} conflicts in total</p>
        </div>
        <p className={small}>These tests check recognition only. A match does not guarantee a reply. No messages are sent, orders changed or interviews booked here.</p>
        <details className="rounded-xl border p-3">
          <summary className="flex min-h-8 cursor-pointer items-center gap-2 text-sm font-medium"><ChevronDown size={16}/>Inspect exact software change</summary>
          <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-3 font-mono text-xs leading-6 text-slate-100">{p.patch}</pre>
          <p className="mt-2 break-all font-mono text-xs text-muted-foreground">SHA-256 · {p.patchId}</p>
        </details>
        <p className="text-sm font-medium" aria-live="polite">{result?reasons[result.reason]:status(p)}</p>
        <LiveChoice controls={live} report={report} p={p} proof={result?.proof}/>
        {!live.stale && !approved && result?.proof && p.supported && <div className="space-y-3 border-t pt-4">
          <h3 className="font-semibold">Optional software download</h3>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={checked}
            disabled={busy} onChange={e=>setChecked(e.target.checked)}/>I checked this group and its tests. Approve a download for a separate software release only.</label>
          <button className={button} type="button" disabled={!checked||busy||!!live.change||!!live.busy} onClick={()=>submit('approve')}>{busy?'Checking results…':'Approve for release review'}</button>
          <p className={small}>Download a patch and signed receipt for this whole group. This does not activate any live phrase.</p>
        </div>}
      </article>
    </div>}
    {approved && <section className={card}><DownloadApproval approval={approved}/></section>}
    <LiveRules controls={live}/>
    <p className={small}>The comparison uses up to 2,000 recent eligible messages per team from Messenger and WhatsApp. It excludes attachments, unverified text and protected conversations. {report.salesLimited||report.riderLimited?'This sample reached the limit for '+[report.salesLimited?'Sales':'',report.riderLimited?'Recruitment':''].filter(Boolean).join(' and ')+'. ':''}Results expire after 30 minutes.</p>
  </main>
}
