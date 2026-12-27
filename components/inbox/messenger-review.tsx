'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { ChevronRight, Inbox, RefreshCw, Sparkles } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { ReviewItem, ReviewTopic } from '@/lib/messenger/review'
import { isLeadVisible } from '@/lib/inbox/unified'
import { readInbox } from './inbox-session'

const url = '/api/inbox/messenger-review'
const topics: Record<ReviewTopic, string> = { sales: 'Sales', orders: 'Orders & delivery', support: 'After-sales', recruitment: 'Recruitment', review: 'Check manually' }
const reasons = { capture: 'Lead notice only', handover: 'Handover only', short: 'Earlier request', waiting: 'Customer wrote last' }
const day = 86_400_000
const localDay = (ms: number) => Math.floor((ms + 4 * 3_600_000) / day)
const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Indian/Mauritius', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
type Result = { rows: ReviewItem[]; checkedAt: string }
type View = 'missed' | 'today' | 'recent' | 'older'

export function reviewTopic(row: ReviewItem, suggested?: ReviewTopic): ReviewTopic {
  if (row.recruitment) return row.recruitmentCustomerReview ? 'review' : 'recruitment'
  return suggested ?? row.topic
}

export function reviewGroups(recent: Result | undefined, history: Result | undefined) {
  // The optional verified flag is independent of suggested topic labels.
  // A newer recruitment row also supersedes a stale historical result.
  const rows = (recent?.rows ?? []).filter(isLeadVisible)
  const at = Date.parse(recent?.checkedAt ?? history?.checkedAt ?? '') || Date.now()
  const keys = new Set(recent?.rows.map(row => row.key))
  return {
    missed: rows.filter(r => r.cause !== 'waiting'),
    today: rows.filter(r => localDay(Date.parse(r.incomingAt)) === localDay(at)),
    recent: rows,
    older: (history?.rows ?? []).filter(r => isLeadVisible(r) && !keys.has(r.key) && Date.parse(r.incomingAt) <= at - day),
  }
}

export function MessengerReview({ active, onOpen }: { active: boolean; onOpen: (row: ReviewItem) => void }) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<View>('missed')
  const [search, setSearch] = useState('')
  const [topic, setTopic] = useState<ReviewTopic | 'all'>('all')
  const [labels, setLabels] = useState<Record<string, ReviewTopic>>({})
  const [attempts, setAttempts] = useState<Set<string>>(new Set())
  const [sorting, setSorting] = useState(false)
  const [note, setNote] = useState('')
  const recent = useSWR<Result>(active ? url : null, readInbox, {
    refreshInterval: open ? 30_000 : 90_000, revalidateOnFocus: true, dedupingInterval: 12_000, shouldRetryOnError: false,
  })
  const history = useSWR<Result>(active && open && view === 'older' ? url + '?days=30' : null, readInbox, {
    revalidateOnFocus: true, shouldRetryOnError: false,
  })
  const groups = reviewGroups(recent.data, history.data)
  const current = view === 'older' ? history : recent
  const choices: [View, string][] = [['missed','Missed · 24h'], ['today','Today'], ['recent','Last 24h'], ['older','Older · 30 days']]
  const displayed = groups[view].filter(r => (topic === 'all' || reviewTopic(r, labels[r.version]) === topic)
    && [r.customerName, r.pageName, r.preview, r.product, r.recruitment ? 'recruitment' : ''].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const batch = displayed.filter(r => !r.recruitment && r.canSuggest && !attempts.has(r.version)).slice(0, 12)
  const refresh = () => {
    setAttempts(new Set(Object.keys(labels)))
    setNote('')
    void recent.mutate()
    if (view === 'older') void history.mutate()
  }
  async function suggest() {
    if (sorting || !batch.length || view === 'older') return
    setSorting(true)
    setNote('')
    const versions = batch.map(r => r.version)
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ versions }) })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error('Sort failed')
      const found = versions.filter(id => result.suggestions[id])
      setLabels(previous => ({ ...previous, ...result.suggestions }))
      setAttempts(previous => new Set([...previous, ...versions]))
      setNote(found.length ? 'AI suggested ' + found.length + ' of ' + versions.length + ' labels. Unclear chats stay for review.' : 'No suggestions available. Check these chats manually.')
    } catch {
      setNote('AI sort could not finish. Refresh and try again.')
    } finally { setSorting(false) }
  }
  const n = groups.missed.length
  return <Dialog open={open} onOpenChange={next => {
    setOpen(next)
    if (next) { setView(n ? 'missed' : 'recent'); setSearch(''); setTopic('all'); setNote(''); void recent.mutate() }
  }}>
    <DialogTrigger type="button" className={'flex min-h-9 w-full items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium ' + (n ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300' : 'bg-muted/30 text-foreground')}>
      <Inbox aria-hidden="true" className="size-4 shrink-0" />Messenger review
      <span className="ml-auto tabular-nums">{recent.error ? 'Check failed' : recent.data ? n + ' missed · 24h' : 'Checking…'}</span>
      <ChevronRight aria-hidden="true" className="size-3.5" />
    </DialogTrigger>
    <DialogContent className="flex h-[min(88dvh,46rem)] min-h-0 flex-col gap-3 overflow-y-auto p-4 sm:max-w-3xl sm:p-6">
      <DialogHeader className="text-left">
        <DialogTitle>Messenger review</DialogTitle>
        <DialogDescription>Made By Moris and Destockage · Mauritius time. Check for phone, WhatsApp and order updates before replying.</DialogDescription>
      </DialogHeader>
      <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1 sm:grid-cols-4">
        {choices.map(([value, title]) => <button key={value} type="button" className="min-h-9 rounded-lg px-1 text-xs font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm" aria-pressed={view === value}
          onClick={() => { setView(value); setSearch(''); setTopic('all'); setNote('') }}>
          {title}{(value === 'older' ? history : recent).data ? ' · ' + groups[value].length : ''}
        </button>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="min-w-28 flex-1" placeholder="Search these chats" aria-label="Search these chats" value={search} onChange={e => setSearch(e.target.value)} />
        <select className="h-9 max-w-40 rounded-lg border bg-background px-2 text-xs" value={topic} onChange={e => setTopic(e.target.value as typeof topic)} aria-label="Filter by topic">
          <option value="all">All topics</option>
          {Object.entries(topics).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
        </select>
        <Button type="button" variant="outline" size="icon" aria-label="Refresh review" disabled={current.isValidating} onClick={refresh}>
          <RefreshCw className={current.isValidating ? 'size-4 animate-spin' : 'size-4'} />
        </Button>
      </div>
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <p className="flex-1">{view === 'older' ? 'Over 24 hours old. Check the channel before following up.' : view === 'missed' ? 'A system notice or short last message may have hidden an earlier request.' : 'Open requests, including missed chats. AI sorting only suggests labels.'}</p>
        {view !== 'older' && (batch.length > 0 || sorting) && <Button type="button" variant="outline" size="sm" disabled={sorting || !!current.error} onClick={suggest}><Sparkles className="size-3.5" />{sorting ? 'Sorting…' : 'AI sort · ' + batch.length}</Button>}
      </div>
      {note && <p role="status" className="text-xs">{note}</p>}
      {current.error && <p className="text-sm text-amber-700 dark:text-amber-300" role="alert">Review could not refresh. Any results below may be out of date.</p>}
      <div className="min-h-28 flex-1 overflow-y-auto overscroll-contain rounded-xl border">
        {current.isLoading ? <p role="status" className="p-6 text-sm">Checking saved messages…</p> : !current.error && !displayed.length ?
          <p className="p-6 text-center text-sm text-muted-foreground">No matching chats in this view.</p> : null}
        {displayed.map(row => <button type="button" key={row.key} onClick={() => { setOpen(false); onOpen(row) }}
          className="flex w-full items-center gap-2 border-b p-3 text-left last:border-b-0 hover:bg-muted/60 focus-visible:bg-muted">
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <strong className="min-w-0 flex-1 truncate text-sm">{row.customerName || 'Facebook user'}</strong>
              <time dateTime={row.incomingAt} className="shrink-0 text-xs tabular-nums text-muted-foreground">{localTime.format(new Date(row.incomingAt))}</time>
            </div>
            <p className="mt-1 line-clamp-2 break-words text-sm">{row.preview}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-primary">{row.recruitment
                ? row.recruitmentCustomerReview ? 'Customer support · check manually' : 'Recruitment · waiting'
                : (labels[row.version] ? 'AI · ' : '') + topics[reviewTopic(row, labels[row.version])]}</span>
              <span>{row.pageName}</span><span>{reasons[row.cause]}</span>{row.held && <span>AI held earlier</span>}
            </div>
          </div><ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>)}
      </div>
      <p className="text-xs text-muted-foreground">AI suggestions stay in this view. Reviewing and sorting never send replies or create orders.</p>
    </DialogContent>
  </Dialog>
}
