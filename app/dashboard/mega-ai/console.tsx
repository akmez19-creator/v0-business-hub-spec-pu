'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Activity, ArrowUp, ArrowUpRight, Download, MessageSquareText, RefreshCw } from 'lucide-react'
import { brief, decisions, links, minutesAgo, scanAge, type Snapshot } from '@/lib/mega-ai/report'
import { answer, localTopic, topics } from '@/lib/mega-ai/answers'
import { OrderChecks } from './order-checks'
import type { ChatTopic } from '@/lib/mega-ai/chat-topic'

const panel='min-w-0 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5'
const link='inline-flex items-center gap-1 text-sm font-semibold text-teal-800 hover:underline dark:text-teal-300'
const prompts=['Why are Sales held?', 'Any order changes after confirmation?', 'Why is Recruitment waiting?', 'What did staff correct?', 'Did replies reach customers?', 'What needs my decision?']
type Turn={question:string,topic:ChatTopic}

function Ask({s}:{s:Snapshot}) {
  const [turns,setTurns]=useState<Turn[]>([])
  const [text,setText]=useState('')
  const [busy,setBusy]=useState(false)
  const transcript=useRef<HTMLDivElement>(null)
  const asking=useRef(false)
  useEffect(()=>{const el=transcript.current;if(el) el.scrollTop=el.scrollHeight},[turns,busy])
  async function submit(question:string) {
    question=question.trim()
    if (!question || asking.current) return
    asking.current=true
    setBusy(true)
    setText('')
    const previous=turns.at(-1)?.topic
    let topic=localTopic(question,previous)
    try {
      if (!topic) {
        const result=await fetch('/api/mega-ai/topic',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({question,previous}),signal:AbortSignal.timeout(9000),cache:'no-store'})
        if (result.ok) {
          const data=await result.json()
          if (topics.includes(data?.topic)) topic=data.topic
        }
      }
    } catch { /* Unsupported input or a timeout falls back to the local guide. */ }
    finally {
      setTurns(old=>[...old.slice(-9),{question,topic:topic??'unknown'}])
      asking.current=false
      setBusy(false)
    }
  }
  return <section aria-label="Admin chat" className={panel}>
    <div className="flex items-center gap-2"><MessageSquareText size={19}/><h2 className="font-semibold">Ask Mega AI</h2>
      <span className="ml-auto rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground">Read only</span>
    </div>
    <p className="mt-2 text-sm text-muted-foreground">Answers use this snapshot. For questions outside the shortcuts, GPT-6.3 Astra can help identify the topic from category labels. Refresh to clear the chat.</p>
    <div ref={transcript} role="log" aria-live="polite" className="mt-4 max-h-80 space-y-3 overflow-y-auto text-sm leading-relaxed">
      {turns.map(({question,topic},i)=>{
        const reply=answer(s,topic)
        return <div key={i} className="space-y-2">
          <div className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-teal-800 px-3 py-2 text-white [overflow-wrap:anywhere]">{question}</div>
          <div className="rounded-2xl rounded-bl-sm bg-muted/70 p-3">
            <p className="whitespace-pre-line">{reply.text}</p>
            <a className={link+' mt-2'} href={reply.href}>{reply.label}<ArrowUpRight size={14}/></a>
          </div>
        </div>
      })}
      {busy && <p>Checking your question…</p>}
    </div>
    <div className="mt-3 flex flex-wrap gap-1.5">{prompts.map(q=>
      <button disabled={busy} type="button" className="rounded-full border px-3 py-2 text-left text-xs hover:bg-muted disabled:opacity-60" key={q} onClick={()=>submit(q)}>{q}</button>)}</div>
    <form onSubmit={e=>{e.preventDefault();void submit(text)}} className="mt-4 flex items-center gap-2 rounded-xl border bg-background p-1.5 focus-within:ring-2 focus-within:ring-teal-600">
      <input aria-label="Question for Mega AI" value={text} onChange={e=>setText(e.target.value)} maxLength={500} className="min-w-0 flex-1 bg-transparent px-2 text-base outline-none" placeholder="Ask about your inbox…" autoComplete="off"/>
      <button aria-label="Ask" type="submit" disabled={busy||!text.trim()} className="rounded-lg bg-teal-800 p-2.5 text-white disabled:opacity-40"><ArrowUp size={19}/></button>
    </form>
    <p className="mt-2 text-xs leading-5 text-muted-foreground">Leave out names, phone numbers and private details. Only filtered topic words may go to the AI provider.</p>
  </section>
}

function LastScan({name,at,now}:{name:string,at:string|null|undefined,now:number}) {
  const age=minutesAgo(at,now)
  return <span className="inline-flex items-center gap-1.5"><span className={age===null||age>=5?'size-2 rounded-full bg-amber-300':'size-2 rounded-full bg-teal-300'}/>{name} · {scanAge(at,now)}</span>
}

export function MegaConsole({snapshot:s}:{snapshot:Snapshot}) {
  const router=useRouter()
  const [refreshing,refresh]=useTransition()
  const {sales:a,jobs:j,outcomes:o}=s
  const checks=decisions(s)
  const now=Date.parse(s.at)
  const stamp=new Intl.DateTimeFormat('en-GB',{timeZone:'Indian/Mauritius',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).format(now)
  const info=brief(s)
  const rows=[
    ['Sales replies',a.sent,'Private sends · 24h',links.sales+'&decision=sent'],['Sales holds',a.held,'Decisions · 24h',links.holds],
    ['Possible staff replies',a.matched,'After a hold · 24h',links.staff],['Recruitment review',j.review,j.queued+' queued separately',links.jobs],
  ] as const
  return <main className="mx-auto max-w-[1360px] space-y-4 pb-10 text-foreground">
    <header className="rounded-2xl bg-gradient-to-r from-[#102e30] to-[#154d48] px-5 py-5 text-white sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div><h1 className="text-2xl font-semibold tracking-tight">Inbox overview</h1><p className="text-sm text-teal-100">Private inbox · {stamp} Mauritius</p></div>
        </div>
        <button className="inline-flex items-center gap-2 rounded-xl border border-white/30 px-3 py-2 text-sm font-medium hover:bg-white/10" disabled={refreshing} onClick={()=>refresh(()=>router.refresh())}><RefreshCw size={15} className={refreshing?'animate-spin':''}/>{refreshing?'Checking…':'Refresh'}</button>
      </div>
      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 border-t border-white/15 pt-3 text-xs text-teal-50">
        <LastScan name="Sales scan" at={s.salesScan} now={now}/><LastScan name="Recruitment scan" at={j.lastScan} now={now}/>
        {j.capacity && <span>{j.capacity.used} / {j.capacity.limit} Recruitment attempts in the past hour</span>}
        {s.scanErrors>0 && <span className="text-amber-200">{s.scanErrors} Sales scan errors in the past hour</span>}
      </div>
    </header>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{rows.map(([name,n,caption,href])=>
      <a key={name} className={panel+' group hover:border-teal-500'} href={href}>
        <div className="flex items-start justify-between gap-1 text-sm font-medium">{name}<ArrowUpRight size={15} className="shrink-0 text-muted-foreground group-hover:text-teal-600"/></div>
        <div className="mt-2 text-3xl font-semibold tabular-nums">{n.toLocaleString('en-GB')}</div><div className="mt-1 text-xs text-muted-foreground">{caption}</div>
      </a>)}</div>
    <div id="order-checks" className="scroll-mt-20">
      <OrderChecks report={s.orders??null} now={Date.parse(s.at)}/>
    </div>
    <a href={links.fixes+'&until='+encodeURIComponent(s.at)} className={panel+' flex flex-wrap items-center justify-between gap-3 hover:border-teal-600'}>
      <div><h2 className="font-semibold">Review every hold and application</h2>
        <p className="mt-1 text-sm text-muted-foreground">Check {a.held} Sales decisions against later messages and {j.review} flagged applications against the current Recruitment rules.</p>
      </div><span className={link}>See proposed fixes <ArrowUpRight size={16}/></span>
    </a>
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
      <div className="space-y-4 lg:col-start-2 lg:row-start-1">
        <Ask s={s}/>
        <section className={panel}><h2 className="font-semibold">Questions for you</h2>
          {checks.length?checks.map(c=><a key={c.title} href={c.href} className="mt-3 block border-t pt-3">
            <div className={link}>{c.title}<ArrowUpRight className="shrink-0" size={15}/></div><p className="mt-1 text-sm text-muted-foreground">{c.detail}</p>
          </a>):<p className="mt-2 text-sm text-muted-foreground">No missing setting or offer checks identified here.</p>}
        </section>
        <section className={panel} id="review-brief">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Software review brief</h2>
            <a className={link} download="mega-ai-review.txt" href={'data:text/plain;charset=utf-8,'+encodeURIComponent(info)}><Download size={16}/> Download</a>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">A summary of recurring issues and tests for the next fix. No private messages or automatic code changes.</p>
          <a href={links.fixes} className={link+' mt-3'}>Review cases and wording <ArrowUpRight size={15}/></a>
          <details className="mt-3 text-sm"><summary className="cursor-pointer font-medium">Read the brief</summary><p className="mt-3 whitespace-pre-line leading-relaxed">{info}</p></details>
        </section>
      </div>
      <div className="space-y-4 lg:col-start-1 lg:row-start-1">
        <section className={panel}>
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Why Sales held messages</h2><a href={links.holds} className={link}>AI Agent <ArrowUpRight size={15}/></a></div>
          <p className="mt-1 text-sm text-muted-foreground">Last 24 hours. Multiple holds can belong to one person. {a.routed} Recruitment handoffs are counted separately.</p>
          {a.reasons.length===0 && <p className="mt-4 text-sm">No private Sales holds recorded.</p>}
          {a.reasons.map(r=><div key={r.reason} className="mt-4">
            <div className="flex items-baseline justify-between gap-3 text-sm"><span className="first-letter:uppercase">{r.label}</span><strong>{r.held}</strong></div>
            <div className="my-1.5 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-teal-600" style={{width:(r.held/Math.max(1,a.held)*100)+'%'}}/></div>
            <p className="text-xs text-muted-foreground">{r.matched} possible staff replies · {r.edited+r.replaced} draft changes</p>
          </div>)}
          <p className="mt-4 border-t pt-3 text-xs leading-5 text-muted-foreground">Matches use the same thread and customer text within 30 minutes. They can’t confirm that the issue was solved.</p>
        </section>
        <section className={panel}>
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">What staff corrections can teach</h2><a href={links.staff} className={link}>AI vs Agents <ArrowUpRight size={15}/></a></div>
          <p className="my-3 text-sm leading-relaxed text-muted-foreground">For a first enquiry with a quantity and no product, Mega AI can ask which item the person wants. Extra wording needs matching examples from at least three conversations and two staff members in the same inbox. Conflicting replies suspend that extension.</p>
          {s.evidence?.map(e=><div key={e.scope} className="flex flex-wrap items-center justify-between gap-2 border-t py-2 text-sm">
            <div>{e.scope}<p className="text-xs text-muted-foreground">{e.examples} chats · {e.agents} staff · {e.conflicts} conflicts</p></div>
            <span className="rounded-full bg-muted px-2 py-1 text-xs">{e.conflicts?'Conflicting replies':e.ready?'Supported':'More examples needed'}</span>
          </div>)??<p>Examples unavailable</p>}
          <p className="mt-2 text-xs text-muted-foreground">Up to 10 recent matching chats per inbox from the last 7 days.</p>
        </section>
        <section className={panel}>
          <h2 className="flex items-center gap-2 font-semibold"><Activity size={17}/> After a Sales reply · 24h</h2>
          <p className="mt-2 text-sm leading-relaxed">{answer(s,'outcomes').text}</p>
          <p className="mt-2 text-sm text-muted-foreground">Staff stepped in after {o.stepped_in} sends. Sales also recorded {a.failed} failed actions and {a.pending} pending actions.</p>
        </section>
        <section className={panel}>
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Recruitment now</h2><a href={links.jobs} className={link}>Applications <ArrowUpRight size={15}/></a></div>
          <p className="mt-2 text-sm leading-relaxed">{answer(s,'recruitment').text}</p>
          <p className="mt-2 text-sm text-muted-foreground">{j.answered} answered · {j.completed} finished · {j.open} upcoming automatic interview windows</p>
        </section>
      </div>
    </div>
  </main>
}
