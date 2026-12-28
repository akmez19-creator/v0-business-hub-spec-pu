'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, LoaderCircle, RefreshCw, Undo2 } from 'lucide-react'
import type { LiveRule, RuleView } from '@/lib/mega-ai/live-wording'
import { allowedPhrase } from '@/lib/mega-ai/suggestions'
import type { Proposal, Replay } from '@/lib/mega-ai/replay'

const endpoint='/api/mega-ai/wording'
const secondary='inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm font-medium hover:border-teal-600 disabled:opacity-50'
const primary='inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-teal-800 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-900 disabled:opacity-50'
const muted='text-sm leading-relaxed text-muted-foreground'
const scope='Applies to MBM and DBM private first enquiries received after activation. Existing sending checks still apply. No orders are changed or interviews booked.'
const existing='This can also send one clarification per verified matching private first enquiry still within its reply window. Sales checks its current queue as capacity allows. Recruitment checks applications already in Recruitment. Already answered chats are skipped. No orders or bookings.'
const undoEffect='Undo stops new and waiting uses of this phrase. Replies already sending can finish.'
const effect=(area:LiveRule['area'])=>area==='sales'
  ? 'Sales can ask which product the customer means.'
  : 'Recruitment can ask whether the person is applying for delivery work.'
const time=new Intl.DateTimeFormat('en-GB',{timeZone:'Indian/Mauritius',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})
const readable=(stamp:string)=>time.format(new Date(stamp))

type Selection={version:string,until:string,id:string,proof:string,phrase:string,revision:string,includeHeld:boolean}
type Change=({action:'activate',ticket:string}&Selection) | {action:'undo',ruleId:string,revision:string}
type Request={action:'list'} | ({action:'prepare'}&Selection) | (Change&{confirmed:true})
type Notice={text:string,error:boolean,position:'rules'|'choice'}
const unavailable='Live wording is unavailable. You can still inspect the comparison.'
const uncertain='The result could not be verified. Reload live wording before trying again.'

// Keep approval bound to one exact tested phrase, comparison and rules revision.
// The server independently checks all of these values under the admin session.
export function selectWording(report:Replay,p:Proposal,proof:string|null|undefined,phrase:string,view:RuleView|null,includeHeld=false):Selection|null {
  if (!view || !proof || !p.supported || !report.candidates.includes(p) || !p.phrases.includes(phrase) ||
      view.active.some(r=>r.phrase===phrase)) return null
  return {version:report.version,until:report.until,id:p.id,proof,phrase,revision:view.revision,includeHeld}
}
function validRule(value:unknown):value is LiveRule {
  const r=value as LiveRule
  return !!r && typeof r.id==='string' && !!r.id && (r.area==='sales'||r.area==='rider') &&
    typeof r.phrase==='string' && allowedPhrase(r.area,r.phrase) && typeof r.activatedAt==='string' && Number.isFinite(Date.parse(r.activatedAt)) &&
    (r.includeHeld===undefined||typeof r.includeHeld==='boolean') &&
    (r.revokedAt==null || typeof r.revokedAt==='string' && Number.isFinite(Date.parse(r.revokedAt)))
}
type Outcome={error:string,stale?:boolean}|{view:RuleView}|{change:Change}
export async function wordingRequest(input:Request,signal:AbortSignal):Promise<Outcome> {
  const writing=input.action==='activate'||input.action==='undo'
  const failure={error:writing?uncertain:unavailable}
  if (writing && input.confirmed!==true) return {error:'Explicit approval is required.'}
  try {
    const response=await fetch(endpoint,{mode:'same-origin',credentials:'same-origin',redirect:'error',cache:'no-store',signal,
      ...(input.action==='list'?{method:'GET'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)})})
    if (response.status===403) return {error:'Only an approved admin can change live wording. Sign in again.'}
    if (response.status===409) return {stale:true,error:'The wording or test results changed. Reload live wording and refresh the comparison before activating a phrase.'}
    if (!response.ok) return failure
    const data=await response.json()
    if (input.action==='prepare') {
      if (typeof data?.ticket!=='string'||!data.ticket.trim()) return failure
      return {change:{...input,action:'activate',ticket:data.ticket}}
    }
    if (!data || typeof data.revision!=='string' || !data.revision || !Array.isArray(data.active) ||
        !Array.isArray(data.recent) || !data.active.every((r:unknown)=>validRule(r) && !r.revokedAt) ||
        !data.recent.every(validRule)) return failure
    const view:RuleView=data
    if (writing && (view.revision===input.revision || (input.action==='undo'
      ? view.active.some(r=>r.id===input.ruleId) : !view.active.some(r=>r.phrase===input.phrase && !!r.includeHeld===input.includeHeld)))) return failure
    return {view}
  } catch {return failure}
}

export function changedSince(until:string|undefined,view:RuleView|null) {
  return !!until && !!view && [...view.active,...view.recent].some(r=>Date.parse(r.revokedAt??r.activatedAt)>=Date.parse(until))
}

export function useLiveWording(until?:string) {
  const [invalidated,setInvalidated]=useState(false)
  const [view,setView]=useState<RuleView|null>(null)
  const [change,setChange]=useState<Change|null>(null)
  const [busy,setBusy]=useState<Request['action']|null>('list')
  const [notice,setNotice]=useState<Notice|null>(null)
  const running=useRef<AbortController|null>(null)
  const run=useCallback(async(input:Request)=>{
    if (running.current) return
    const controller=new AbortController()
    running.current=controller
    setBusy(input.action)
    setNotice(null)
    const timer=setTimeout(()=>controller.abort(),45000)
    const outcome=await wordingRequest(input,controller.signal)
    clearTimeout(timer)
    if (running.current!==controller) return
    running.current=null
    setBusy(null)
    setChange('change' in outcome?outcome.change:null)
    const position=input.action==='activate'||input.action==='prepare'?'choice':'rules'
    if (input.action==='activate'||input.action==='undo'||('error' in outcome&&outcome.stale)) setInvalidated(true)
    if ('error' in outcome) {
      setView(null)
      setNotice({error:true,position,text:outcome.error})
    } else if ('view' in outcome) {
      setView(outcome.view)
      if (input.action==='activate') setNotice({error:false,position,text:'Activated “'+input.phrase+'” for MBM and DBM.'})
      if (input.action==='undo') setNotice({error:false,position,text:'Phrase turned off for MBM and DBM. Replies already sending can finish.'})
    }
  },[])
  useEffect(()=>{
    void run({action:'list'})
    return ()=>{running.current?.abort();running.current=null}
  },[run])
  const cancel=()=>{if (!running.current) {setChange(null);if (!notice?.error) setNotice(null)}}
  return {view,change,busy,notice,run,cancel,stale:invalidated||changedSince(until,view),undo:(rule:LiveRule)=>{
    if (!running.current && !change && view?.active.includes(rule)) {
      setNotice(null)
      setChange({action:'undo',ruleId:rule.id,revision:view.revision})
    }
  }}
}
type Controls=ReturnType<typeof useLiveWording>
function Feedback({controls}:{controls:Controls}) {
  const {notice,run,busy}=controls
  if (!notice) return null
  return <div className="flex flex-wrap items-center justify-between gap-2">
    <p className="text-sm" role={notice.error?'alert':'status'}>{notice.text}</p>
    {notice.error && <button type="button" className={secondary} disabled={!!busy} onClick={()=>run({action:'list'})}>
      <RefreshCw size={15}/>Reload live wording</button>}
  </div>
}

export function LiveRules({controls}:{controls:Controls}) {
  const {view,change,busy,notice,run,undo,cancel}=controls
  const recent=view?.recent.filter(r=>r.revokedAt)
  return <section id="live-wording" className="space-y-3 rounded-2xl border bg-card p-4 sm:p-5" aria-label="Live wording">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 font-semibold">Live wording
        {view && <span className="rounded-full bg-teal-500/10 px-2.5 py-1 text-xs">{view.active.length} active</span>}
      </h2>
      {view && <button className={secondary} type="button" disabled={!!busy||!!change} onClick={()=>run({action:'list'})}>
        <RefreshCw size={15}/>Refresh rules</button>}
    </div>
    {busy==='list' && <p role="status" className={muted}>Checking active phrases…</p>}
    {notice?.position==='rules' && <Feedback controls={controls}/>}
    {!view && notice?.position==='choice' && <button type="button" className={secondary} onClick={()=>run({action:'list'})}>Reload live wording</button>}
    {view && <p className={muted}>{scope}</p>}
    {view?.active.length===0 && <p className="text-sm">No extra phrases are active.</p>}
    {!!view?.active.length && <ul className="max-h-96 divide-y overflow-y-auto">
      {view.active.map(rule=>{
        const selected=change?.action==='undo' && change.ruleId===rule.id && change.revision===view.revision
        return <li key={rule.id} className="py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-xs text-muted-foreground">{rule.area==='sales'?'Sales':'Recruitment'} · Active since {readable(rule.activatedAt)} · Mauritius</p>
              <p className="break-words text-sm font-semibold">“{rule.phrase}”</p>
              <p className={muted}>{effect(rule.area)} {rule.includeHeld?'Existing holds included for review.':'New enquiries only.'}</p>
            </div>
            {!selected && <button type="button" className={secondary} aria-label={'Undo '+rule.phrase}
              disabled={!!change||!!busy} onClick={()=>undo(rule)}><Undo2 size={15}/>Undo</button>}
          </div>
          {selected && <div className="mt-3 space-y-3 rounded-xl border border-amber-500/60 bg-amber-500/5 p-3">
            <p className="text-sm font-semibold">Turn off “{rule.phrase}” for MBM and DBM?</p>
            <p className={muted}>{undoEffect}</p>
            <div className="flex flex-wrap gap-2">
              <button className={primary} type="button" disabled={!!busy} onClick={()=>run({...change,confirmed:true})}>
                {busy==='undo'?'Turning off…':'Confirm undo'}</button>
              <button className={secondary} type="button" disabled={!!busy} onClick={cancel}>Cancel</button>
            </div>
          </div>}
        </li>
      })}
    </ul>}
    {!!recent?.length && <details className="border-t pt-3 text-sm">
      <summary className="cursor-pointer font-medium">Recently turned off</summary>
      <ul className="mt-2 space-y-2">{recent.map(r=><li key={r.id} className="break-words">
        {r.area==='sales'?'Sales':'Recruitment'} · “{r.phrase}” · {readable(r.revokedAt!)} Mauritius
      </li>)}</ul>
    </details>}
  </section>
}

export function RecheckOption({checked,disabled,onChange}:{checked:boolean,disabled:boolean,onChange:(v:boolean)=>void}) {
  return <div className="rounded-xl border bg-card p-3">
    <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm font-semibold">
      <input type="checkbox" className="size-4 shrink-0 accent-teal-700" checked={checked}
        disabled={disabled} onChange={e=>onChange(e.target.checked)} aria-describedby="held-effect"/>
      Recheck existing holds
    </label>
    <p className={muted} id="held-effect">{existing}</p>
  </div>
}

// Unmounting the picker on preparation or cancellation discards any opt-in.
// Changing the exact phrase also starts with future enquiries only.
function PhrasePicker({controls,report,p,proof,view}:{controls:Controls,report:Replay,p:Proposal,proof:string,view:RuleView}) {
  const [picked,pick]=useState<Selection|null>(null)
  const disabled=!!controls.busy||!!controls.change
  const selection=picked && picked.revision===view.revision &&
    selectWording(report,p,proof,picked.phrase,view,picked.includeHeld)
  return <>
    <p className={muted}>Choose one phrase for MBM and DBM. You’ll review its effect before confirming.</p>
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="sr-only">Choose one phrase</legend>
      {p.phrases.map(phrase=>{
        const option=selectWording(report,p,proof,phrase,view)
        return option?<label key={phrase} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border bg-card px-3 py-2 text-sm font-medium has-checked:border-teal-600">
          <input type="radio" name="live-phrase" value={phrase} className="size-4 shrink-0 accent-teal-700"
            checked={!!selection && selection.phrase===phrase} onChange={()=>pick(option)}/>
          <span className="min-w-0 break-words">“{phrase}”</span>
        </label>:<div key={phrase} className="flex min-h-11 flex-wrap items-center justify-between gap-2">
          <span className="break-words text-sm font-medium">“{phrase}”</span>
          <a href="#live-wording" className="inline-flex items-center gap-1 text-sm font-medium underline"><Check size={15}/>Active · Manage</a>
        </div>
      })}
    </fieldset>
    {selection && <RecheckOption checked={selection.includeHeld} disabled={disabled}
      onChange={includeHeld=>pick({...selection,includeHeld})}/>}
    <button type="button" className={primary} disabled={disabled||!selection}
      onClick={()=>selection && controls.run({...selection,action:'prepare'})}>
      {controls.busy==='prepare'?'Checking phrase…':'Review and activate'}
    </button>
  </>
}

export function LiveChoice({controls,report,p,proof}:{controls:Controls,report:Replay,p:Proposal,proof?:string|null}) {
  const {view,change,busy,notice,run,cancel}=controls
  if (!p.supported || !proof) return null
  if (controls.stale) return <div className="space-y-3 rounded-xl border p-3">
    {notice?.position==='choice' && <Feedback controls={controls}/>}
    <p className={muted}>This comparison has expired. Refresh it to test another phrase.</p>
    <div className="flex flex-wrap gap-3">
      <a href="/dashboard/mega-ai?view=fixes&tab=wording" className={secondary}>Refresh comparison</a>
      <a href="#live-wording" className={secondary}>Manage live wording</a>
    </div>
  </div>
  if (!view && notice?.error && notice.position==='choice') return <Feedback controls={controls}/>
  if (!view) return notice?.error?<a className="text-sm underline" href="#live-wording">Live wording unavailable · Check status</a>:null
  const prepared=change?.action==='activate' && change.id===p.id && change.proof===proof &&
    change.version===report.version && change.until===report.until && change.revision===view.revision &&
    selectWording(report,p,proof,change.phrase,view,change.includeHeld)
  return <section className="space-y-3 rounded-xl border border-teal-600/50 bg-teal-500/5 p-4" aria-label="Activate one phrase">
    <h3 className="text-sm font-semibold">{prepared?'Confirm live change':'Activate one tested phrase'}</h3>
    {notice?.position==='choice' && <Feedback controls={controls}/>}
    {prepared && change?.action==='activate'?<>
      <p className="break-words font-semibold">“{change.phrase}”</p>
      <p className="text-sm">{effect(p.area)} {scope}</p>
      {change.includeHeld?<div className="space-y-1 rounded-xl border border-amber-500/60 bg-amber-500/5 p-3">
        <p className="text-sm font-semibold">Recheck existing holds</p>
        <p className="text-sm">{existing}</p>
      </div>:<p className="text-sm font-semibold">New enquiries only. Existing holds stay unchanged.</p>}
      <p className={muted}>Tests for this group covered {p.occurrences} matching holds across {p.threads} chats and {p.scenarios} extra cases, with {p.regressions} conflicts.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={!!busy} onClick={()=>run({...change,confirmed:true})}>
          {busy==='activate'?<><LoaderCircle className="animate-spin" size={16}/>Activating…</>:'Activate this phrase'}
        </button>
        <button type="button" className={secondary} disabled={!!busy} onClick={cancel}>Cancel</button>
      </div>
    </>:<PhrasePicker key={view.revision} controls={controls} report={report} p={p} proof={proof} view={view}/>}
  </section>
}
