import Link from 'next/link'
import { CaseHistoryButton } from './ai-agent/thread-history-dialog'
import { ArrowLeft, ArrowUpRight, GitCompareArrows } from 'lucide-react'
import { loadCase } from '@/lib/mega-ai/case'
import { ORIGIN_LABELS } from '@/lib/inbox/reply-audit'
import { CHANNEL_LABELS, DECISION_LABELS, DECISION_TONE } from './ai-agent/vocabulary'

const stamp=(iso:string)=>new Intl.DateTimeFormat('en-GB',{timeZone:'Indian/Mauritius',
  day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(iso))
const textClass='mt-3 whitespace-pre-wrap break-words text-sm leading-6 [overflow-wrap:anywhere]'

export async function CaseView({action}:{action:string}) {
  const item=await loadCase(action)
  return <section className="mx-auto w-full max-w-5xl space-y-5">
    <nav aria-label="Case navigation" className="flex flex-wrap items-center gap-4 text-sm font-medium">
      <Link prefetch={false} className="mr-auto inline-flex items-center gap-1 hover:underline" href="/dashboard/mega-ai?view=agent&decision=held"><ArrowLeft className="size-4"/>Held messages</Link>
      <Link prefetch={false} className="inline-flex items-center gap-1 hover:underline" href="/dashboard/mega-ai?view=audit">AI vs Agents<ArrowUpRight className="size-4"/></Link>
      <Link prefetch={false} className="inline-flex items-center gap-1 hover:underline" href="/dashboard/mega-ai?view=fixes">Review fixes<ArrowUpRight className="size-4"/></Link>
    </nav>
    {/^[1-9]\d{0,15}$/.test(action) && <div className="flex flex-wrap items-center gap-2">
      <CaseHistoryButton key={action} action={action}/>
      <Link prefetch={false} className="inline-flex min-h-11 items-center gap-2 rounded-xl border bg-card px-4 text-sm font-medium" href={'/dashboard/inbox?hold='+action}>Open original in Lead Desk<ArrowUpRight size={15}/></Link>
    </div>}
    {!item ? <p role="alert" className="rounded-2xl border bg-card p-6">Text comparison unavailable. Use Lead Desk to check the original, including any attachments, edits or later replies.</p> : <>
      <header className="flex flex-wrap items-center gap-3">
        <GitCompareArrows className="size-6 text-emerald-600"/>
        <h2 className="text-xl font-semibold tracking-tight">Compare replies <span className="text-muted-foreground">#{action}</span></h2>
        <span className={'rounded-full border px-3 py-1 text-xs font-medium '+DECISION_TONE[item.decision].chip}>{DECISION_LABELS[item.decision]}</span>
        <span className="ml-auto text-xs text-muted-foreground">{item.business} · {CHANNEL_LABELS[item.channel]} · {stamp(item.at)} Mauritius time</span>
      </header>
      <div className="rounded-2xl border bg-muted/50 p-5">
        <h3 className="text-sm font-semibold">Customer message</h3>
        <p className={textClass} dir="auto">{item.customer}</p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <article className="min-w-0 rounded-2xl border bg-card p-5">
          <h3 className="font-semibold">{item.decision==='sent'?'AI reply sent':item.decision==='failed'?'AI send failed':'AI draft'}</h3>
          {item.reason && <p className="mt-1 text-sm text-muted-foreground first-letter:uppercase">{item.reason}</p>}
          <p className={textClass} dir="auto">{item.draft??'No reply text was recorded.'}</p>
        </article>
        <article className="min-w-0 rounded-2xl border bg-card p-5">
          <h3 className="font-semibold">Staff reply</h3>
          {item.match ? <>
            <p className="mt-1 text-sm text-muted-foreground">Possible match · {ORIGIN_LABELS[item.match.origin]} · {stamp(item.match.at)}</p>
            <p className={textClass} dir="auto">{item.match.text}</p>
          </> : <p className={textClass}>No clear match in the next 30 minutes. Staff may have replied later or through another channel.</p>}
        </article>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">We compare the first staff reply within 30 minutes that cites the same customer text in this conversation. The reply record has no original message ID, so a match alone can’t confirm the issue was resolved.</p>
    </>}
  </section>
}
