import { useEffect, useId, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Download, Paperclip, Pencil, Send } from 'lucide-react'
import { MAURITIUS_TZ } from '../../lib/business-date'
import { interviewDocuments } from '@/lib/recruitment/invitations'
import { maxWait, WAITING } from '@/lib/recruitment/pending'
import { bookable, type Action, type Applicant, type Desk, type Slot, type Stage } from '@/lib/recruitment/contract'
import { attentionGroup, attentionLabels, ContinueAI, needsAttention, replyGroup, reviewLabel, type AttentionFilter } from './continue-ai'
import { LeadAttachment } from '../inbox/lead-attachment'
import s from './panel.module.css'

export type Save = (action: Action) => Promise<boolean>
type Props = { desk: Desk, save: Save }
const channel = { manual: 'Manual', messenger: 'Messenger', whatsapp: 'WhatsApp' }
const stages: Record<Stage, string> = {
  new: 'New', waitlist: 'Waitlist', shortlisted: 'Shortlisted', scheduled: 'Scheduled',
  attended: 'Attended', missed: 'Missed', hired: 'Hired', declined: 'Declined', withdrawn: 'Withdrawn',
}
const stamp = new Intl.DateTimeFormat('en-GB', { timeZone: MAURITIUS_TZ, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
export const when = (value: string) => stamp.format(new Date(value))
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: MAURITIUS_TZ, hour: '2-digit', minute: '2-digit' })
export const interviewTime = (slot: Slot) => when(slot.start) + (slot.end ? '–' + clock.format(new Date(slot.end)) : '')
export const windowReminder = interviewDocuments.en
export { needsAttention }
const final = (stage: Stage) => ['hired', 'declined', 'withdrawn'].includes(stage)

const replies = {
  all: 'All', review: 'Needs attention', queued: 'Queued',
  answered: 'Answered', finished: 'No reply needed', other: 'Other',
} as const
export type ReplyFilter = keyof typeof replies
const replyHints: Record<ReplyFilter, string> = {
  all: 'Needs attention includes outstanding questions and uncertain sends. No reply needed covers short closing messages after an answer.',
  review: 'Check the latest message and any delivery warning before replying. These applications also appear in Follow-up.',
  queued: 'Includes chats queued for AI review, replies waiting to go out and replies being sent.',
  answered: 'A reply was recorded. Delivery or read confirmation may still be pending.',
  finished: 'The applicant acknowledged an earlier answer without asking another question. Their application stage stays the same.',
  other: 'Includes manual entries and applications without a current reply status.',
}

export const needsStaff = (a: Applicant) => replyGroup(a) === 'review'
function replyLabel(a: Applicant) {
  const group = replyGroup(a)
  return group === 'queued' && (a.replyState === 'sending' || a.sendStatus === 'sending') ? 'Sending' : replies[group]
}

// Explain the visible evidence only. A recent event does not grant permission
// to send, and a closed AI check may refer to the stage or automation period.
const sourceNotes = {
  activity: 'Check for activity outside Recruitment',
  response: 'Check whether an outside reply addressed the request',
  receipt: 'Check for a follow-up after the acknowledgement',
  unverified: 'Outside reply or delivery unverified',
  edit: 'Check the edited answer against the original',
  removed: 'The sender removed a message',
  reaction: 'A reaction alone cannot confirm a visit',
  media: 'Check the original media',
  file: 'Check the original attachment',
  earlier: 'An earlier message still needs verification',
  unavailable: 'Message content unavailable',
  quoted: 'Check which message the applicant answered',
  text: 'The next step is unclear',
  mixed: 'Possible customer request. Check Lead Desk first',
}

function ReviewContext({ person: a, desk }: { person: Applicant, desk: Desk }) {
  const group = replyGroup(a)
  if (a.channel === 'manual' || (group !== 'review' && group !== 'queued')) return null
  // lastAt may point to a team reply. Only incoming messages are relevant
  // to the elapsed time shown here. Do not expose their contents in the list.
  const incoming = a.messages.filter(m => m.direction === 'in')
  const last = incoming.at(-1)
  const age = last ? Date.now() - Date.parse(last.at) : NaN
  const timing = !Number.isFinite(age) || age < 0 ? 'Incoming time unavailable'
    : age >= 24 * 60 * 60_000 ? '24h reply window elapsed'
    : age >= maxWait ? 'AI cutoff reached after 23h 50m · Under 24h'
    : 'Incoming activity within 24h'
  const booked = a.stage === 'scheduled' && a.slotId
  const source = a.sourceCheck
  const mixed = source === 'mixed' || incoming.some(m => m.text === '[Recruitment and customer enquiry]') ||
    a.reason?.startsWith('Mixed enquiry.')
  const stop = last && !last.eventKind && !last.attachmentRef &&
    /^(?:not interested|stop|unsubscribe|opt out|please stop|(?:please )?(?:do not|don['’]t) contact me(?: again)?)[.!]*$/i.test(last.text.trim())
  const event = last?.eventKind ?? (last?.attachmentRef ? 'file' : undefined)
  const noContent = last && (!last.text.trim() || last.text === 'Message content unavailable' || last.text === '[Attachment]')
  const note = a.sendStatus === 'unknown' ? 'Send unconfirmed. Check before retrying'
    : a.sendStatus === 'failed' ? 'Send failed. Check the original chat'
    : a.sendStatus === 'sending' || a.replyState === 'sending' ? 'Sending in progress. Avoid duplicate replies'
    : a.aiReview === 'delivery' ? 'Verify delivery before retrying'
    : stop ? 'Applicant opted out. Do not follow up'
    : mixed ? sourceNotes.mixed
    : a.owner || a.mine ? 'Staff takeover. AI on hold'
    : group === 'queued' ? a.reason === WAITING ? 'Waiting for sending capacity' : 'Waiting for AI review'
    : attentionGroup(a, desk.settings.mode) === 'eligible' ? 'Eligible for another AI check'
    : event ? sourceNotes[event]
    : source && source !== 'text' ? sourceNotes[source]
    : noContent ? sourceNotes.unavailable
    : a.aiReview === 'protected' ? 'Protected application history'
    : a.aiReview === 'closed' ? booked ? 'Check the latest follow-up' : 'Outside the current AI review period'
    : a.aiReview === 'paused' ? 'Automatic replies on hold'
    : a.draft ? 'Draft awaiting review'
    : source === 'text' ? sourceNotes.text : 'Check the original conversation'
  return <small className="mt-1 font-normal">
    {booked && 'Interview already booked · '}{note} · {timing}
  </small>
}

export function RecruitmentOverview({ desk, filter, onFilter, save, attention, onAttention }: AttentionFilter & {
  desk: Desk, save?: Save, filter: ReplyFilter, onFilter: (value: ReplyFilter) => void
}) {
  const counts: Record<ReplyFilter, number> = { all: desk.applicants.length, queued: 0, answered: 0, review: 0, finished: 0, other: 0 }
  for (const applicant of desk.applicants) counts[replyGroup(applicant)]++
  return <div className={s.card}>
    <div className={s.spread}><h2>Application replies</h2><small>Latest enquiry per applicant</small></div>
    <div className="my-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" role="group" aria-label="Filter applications by reply status">
      {(Object.keys(replies) as ReplyFilter[]).map(key => <button key={key} type="button" aria-pressed={key === filter}
        aria-label={replies[key] + ', ' + counts[key] + (counts[key] === 1 ? ' application' : ' applications')}
        className={key === filter ? s.primary : ''}
        onClick={() => onFilter(key)}>
        <span className="flex w-full flex-col items-start text-left">
          <strong className={'text-2xl leading-tight tabular-nums ' + (key === 'review' && counts.review && filter !== key ? 'text-amber-200' : '')}>{counts[key]}</strong>
          <span className="text-xs">{replies[key]}</span>
        </span>
      </button>)}
    </div>
    <small>{replyHints[filter]}</small>
    {save && <ContinueAI desk={desk} save={save} attention={attention} onAttention={onAttention} />}
    {desk.interviews && <InterviewOverview totals={desk.interviews} />}
    <JobComments desk={desk} />
  </div>
}

function InterviewOverview({ totals }: { totals: NonNullable<Desk['interviews']> }) {
  const outcomes = [
    { label: 'Booked', count: totals.booked, color: 'bg-[var(--mint)]' },
    { label: 'Replied, no booking', count: totals.responded, color: 'bg-sky-300' },
    { label: 'Awaiting applicant', count: totals.awaiting, color: 'bg-amber-200' },
  ]
  return <section className="mt-4 border-t border-[var(--line)] pt-3" aria-label="Interview invitations">
    <div className={s.spread}>
      <h3>Interview invitations</h3>
      <span className={s.pill}>{totals.invited} {totals.invited === 1 ? 'applicant' : 'applicants'} invited</span>
    </div>
    <small>These totals cover all applicants and count only the latest invitation sent to each person.</small>
    {totals.invited > 0 && <div aria-hidden="true" className="mt-3 flex h-1.5 overflow-hidden rounded-full">
      {outcomes.map(({ label, count, color }) => <span key={label} className={color} style={{ flexGrow: count }} />)}
    </div>}
    <dl className="my-2 grid grid-cols-3 gap-2">
      {outcomes.map(({ label, count, color }) => <div key={label} className="flex flex-col-reverse justify-end">
        <dt className="text-xs leading-snug text-[var(--soft)]">{label}</dt>
        <dd className="flex items-center gap-1.5 text-xl font-semibold tabular-nums">
          <span aria-hidden="true" className={'size-2 shrink-0 rounded-full ' + color} />{count}
        </dd>
      </div>)}
    </dl>
    <small>{totals.before} {totals.before === 1 ? 'applicant has' : 'applicants have'} no recorded invitation or booking.</small>
  </section>
}

function JobComments({ desk }: { desk: Desk }) {
  const [expanded, setExpanded] = useState(false)
  const comments = desk.jobComments
  const heading = <h3>Public job comments</h3>
  if (!comments) return <div className="mt-4 border-t border-[var(--line)] pt-3">{heading}<small>Comment status unavailable. Refresh to check again.</small></div>
  const waiting = comments.filter(c => !c.hidden && !c.answered)
  const answered = comments.filter(c => !c.hidden && c.answered)
  const hidden = comments.length - waiting.length - answered.length
  const visible = [...waiting, ...answered]
  return <section className="mt-4 border-t border-[var(--line)] pt-3" aria-label="Public job comments">
    <div className={s.spread}>
      {heading}
      <div className={s.row}>
        <span className="text-xs font-medium text-amber-200">{waiting.length} waiting</span>
        <span className={s.pill}>{answered.length} answered</span>
        {hidden > 0 && <small>{hidden} hidden</small>}
      </div>
    </div>
    <small>From the latest 1,000 cached comments and replies across Pages. A comment can also lead to a private application.</small>
    {desk.role === 'admin' && visible.length > 0 && <div className="mt-2 max-h-72 overflow-y-auto">
      {(expanded ? visible : visible.slice(0, 3)).map(comment => <div key={comment.id} className={s.item}>
        <div className={s.grow}>
          <small>{comment.business} · {when(comment.at)} · <span className={comment.answered ? 'text-emerald-200' : 'text-amber-200'}>{comment.answered ? 'Answered' : 'Waiting'}</span></small>
          <span className={s.preview}>{comment.text.replace(/(?:\+?\p{Nd}[^\p{L}\p{Nd}]*){6,}\p{Nd}/gu, '[number hidden]') || 'View the original comment'}</span>
        </div>
        <a className="inline-flex min-h-10 items-center text-xs font-medium text-[var(--mint)] underline underline-offset-4"
          href={'/dashboard/inbox?thread=comment:' + encodeURIComponent(comment.id)}>Open in Lead Desk</a>
      </div>)}
    </div>}
    {desk.role === 'admin' && visible.length > 3 && <button type="button" className="mt-2" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer comments' : 'Show all ' + visible.length + ' comments'}</button>}
  </section>
}

function ApplicationForm({ person, save }: { person?: Applicant, save: Save }) {
  return <details>
    <summary>{person ? 'Edit details' : 'Add applicant manually'}</summary>
    <form className={s.stack} onSubmit={async e => {
      e.preventDefault()
      const form = e.currentTarget
      const data = new FormData(form)
      const fields = { name: String(data.get('name')).trim(), details: String(data.get('details')).trim() }
      const ok = await save(person ? { type: 'edit', id: person.id, ...fields } :
        { type: 'add', business: data.get('business') === 'DBM' ? 'DBM' : 'MBM', ...fields })
      if (ok) {
        if (!person) form.reset()
        form.closest('details')?.removeAttribute('open')
      }
    }}>
      <label>Applicant name<input maxLength={100} name="name" required defaultValue={person?.name} /></label>
      {!person && <label>Business<select name="business"><option>MBM</option><option>DBM</option></select></label>}
      <label>Application details<textarea name="details" maxLength={1500} rows={4} defaultValue={person?.details} placeholder="Area, vehicle, licence and availability" /></label>
      <small>Keep sensitive documents out of these notes. Saving details sends no message.</small>
      <button className={s.primary}>{person ? 'Save details' : 'Add applicant'}</button>
    </form>
  </details>
}

export function Applicants({ desk, followUp, save, open, filter = 'all', attention, onAttention }: Props & AttentionFilter & { followUp: boolean, open: (id: string) => void, filter?: ReplyFilter }) {
  const [search, setSearch] = useState('')
  const [stage, setStage] = useState('')
  const query = search.trim().toLowerCase()
  const rows = desk.applicants.filter(person => (followUp ? needsStaff(person) : filter === 'all' || replyGroup(person) === filter) &&
    (!attention || attentionGroup(person, desk.settings.mode) === attention) && (!stage || person.stage === stage) &&
    (!query || [person.name, person.details, person.business, person.owner, person.intake?.home].join(' ').toLowerCase().includes(query)))
  return <div className={s.stack}>
    <div className={s.card}>
      <div className={s.spread}>
        <h2 aria-live="polite" aria-atomic="true">{followUp ? replies.review : filter === 'all' ? 'All applications' : replies[filter]} · {rows.length}</h2>
        <small>Times in Mauritius</small>
      </div>
      {attention && <div className={s.spread}>
        <strong>{attentionLabels[attention]}</strong>
        <button type="button" onClick={() => onAttention?.()}>Show all reasons</button>
      </div>}
      {followUp ? <ContinueAI desk={desk} save={save} attention={attention} onAttention={onAttention} /> : <ApplicationForm save={save} />}
      <div className={s.row + ' mt-2'}>
        <input type="search" aria-label="Search applications" className={s.grow} placeholder="Search name, area or notes" value={search} onChange={e => setSearch(e.target.value)} />
        <select aria-label="Application stage" style={{ width: 'auto' }} value={stage} onChange={e => setStage(e.target.value)}>
          <option value="">All stages</option>
          {Object.entries(stages).map(([value, title]) => <option value={value} key={value}>{title}</option>)}
        </select>
      </div>
    </div>
    {rows.length ? <div className={s.card}>
      {rows.map(a => <button key={a.id} className={s.person} onClick={() => open(a.id)}>
        <span className={s.grow}>
          <strong>{a.name}</strong>
          <small>{a.business} · {channel[a.channel]} · {when(a.lastAt)}{a.owner && ' · ' + a.owner}
            {!followUp && ' · ' + replyLabel(a)}</small>
          {(a.reason || !needsStaff(a) && replyGroup(a) !== 'queued') &&
            <span className={s.preview}>{a.reason || a.messages.at(-1)?.text || a.details}</span>}
          <ReviewContext person={a} desk={desk} />
        </span>
        <span className={s.pill}>{stages[a.stage]}</span>
        {needsStaff(a) && <span className={attentionGroup(a, desk.settings.mode) === 'eligible' ? 'text-xs text-[var(--mint)]' : 'text-xs text-amber-200'}>{reviewLabel(a, desk.settings.mode)}</span>}
        <ChevronRight aria-hidden size={17} />
      </button>)}
    </div> : <p className={s.hint}>{stage || query || attention || (!followUp && filter !== 'all') ? 'No matching applications.' : followUp ? 'No replies waiting for review.' : 'No applications yet. New rider enquiries will appear here.'}</p>}
  </div>
}

const sentLabel = {
  sending: 'Sending… Check the original channel before following up.',
  sent: 'Sent to the messaging service. Delivery may still be pending.',
  failed: 'Send failed. Check the original channel before following up.',
  unknown: 'Delivery is unconfirmed. Check the original channel before following up.',
}

type OriginalMessage = Applicant['messages'][number] & {
  kind: string
  status: string | null
  attachments: { type: string, url: string }[]
}

export async function readOriginalMessages(id: string, signal: AbortSignal, show: (result: OriginalMessage[] | 'failed') => void) {
  try {
    const response = await fetch('/api/recruitment/original?id=' + encodeURIComponent(id), { cache: 'no-store', signal })
    if (signal.aborted) return
    if (!response.ok) return show('failed')
    const { messages } = await response.json()
    if (signal.aborted) return
    if (!Array.isArray(messages) || !messages.every((m: OriginalMessage) =>
      (m.direction === 'in' || m.direction === 'out') && typeof m.at === 'string' && Number.isFinite(Date.parse(m.at)) &&
      typeof m.text === 'string' && typeof m.kind === 'string' && (m.status === null || typeof m.status === 'string') &&
      Array.isArray(m.attachments) && m.attachments.every(file => typeof file.type === 'string' && typeof file.url === 'string')
    )) return show('failed')
    show(messages)
  } catch {
    if (!signal.aborted) show('failed')
  }
}

const digest = /^[a-f0-9]{64}$/
const unavailable = 'Attachment unavailable. Check the original conversation.'

// A message reference identifies a single inbound turn. The file URL has
// its own digest. Never pick a file by caption, name, time or array position.
export function originalAttachment(messages: OriginalMessage[], ref: string) {
  if (!digest.test(ref)) return
  const matches = messages.filter(m => m.attachmentRef === ref)
  const message = matches[0]
  if (matches.length === 1 && message.direction === 'in' && message.attachments.length &&
      /^(?:image|audio|video|document|sticker|attachment)$/i.test(message.kind)) return message.attachments
}

type FileProps = {
  id: string, file: OriginalMessage['attachments'][number], index: number, preview: boolean
}

export function RecruitmentFile({ id, file, index, preview }: FileProps) {
  const [failed, setFailed] = useState(false)
  const [visible, setVisible] = useState(preview)
  const match = /^\/api\/recruitment\/attachment\?id=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})&ref=[a-f0-9]{64}&index=(0|[1-9]\d*)$/.exec(file.url)
  if (failed || !match || match[1] !== id || match[2] !== String(index)) return <small role="status">{unavailable}</small>
  const kind = file.type.toLowerCase().split(';')[0].trim()
  const medium = /^(?:image|sticker)(?:\/|$)/.test(kind) ? 'image' : /^video(?:\/|$)/.test(kind) ? 'video' :
    /^(?:audio|voice)(?:\/|$)/.test(kind) ? 'audio' : null
  const link = { href: file.url, target: '_blank', rel: 'noopener noreferrer' }
  if (!medium) return <a className={s.fileLink} {...link} download>
    <Download aria-hidden size={16} />{kind === 'application/pdf' ? 'Download PDF' : 'Download file'}
  </a>
  if (!visible) return <button type="button" className={s.viewFile} onClick={() => setVisible(true)}>
    <Paperclip aria-hidden size={16} />{medium === 'audio' ? 'Show audio player' : 'View ' + medium}
  </button>
  const media = { src: file.url, onError: () => setFailed(true) }
  if (medium === 'audio') return <audio {...media} controls preload="none" aria-label="Applicant audio" />
  if (medium === 'video') return <video {...media} controls playsInline preload="none" aria-label="Applicant video" />
  return <a {...link} aria-label="Open image attachment">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img {...media} loading="lazy" alt="Applicant attachment" />
  </a>
}

type RecentFile = { ref: string, result: OriginalMessage['attachments'] | 'loading' | 'failed' | 'unavailable' }

function RecentMessages({ person, admin }: { person: Applicant, admin: boolean }) {
  const [active, setActive] = useState<RecentFile | null>(null)
  const request = useRef<AbortController | null>(null)
  const group = useId()
  useEffect(() => () => request.current?.abort(), [])
  function toggle(ref: string) {
    request.current?.abort()
    if (active?.ref === ref) return setActive(null)
    const controller = new AbortController()
    request.current = controller
    setActive({ ref, result: 'loading' })
    void readOriginalMessages(person.id, controller.signal, messages => {
      if (controller.signal.aborted || request.current !== controller) return
      setActive({ ref, result: messages === 'failed' ? 'failed' : originalAttachment(messages, ref) ?? 'unavailable' })
    })
  }
  return <div className={s.transcript} role="region" aria-label="Recent messages" tabIndex={0}>
    {[...person.messages].reverse().map((msg, i) => {
      const incoming = msg.direction === 'in'
      const placeholder = incoming && msg.text === '[Attachment]'
      const file = incoming && (msg.eventKind === 'file' || (!msg.eventKind && (placeholder || !!msg.attachmentRef)))
      const ref = file && typeof msg.attachmentRef === 'string' && digest.test(msg.attachmentRef) &&
        person.messages.filter(m => m.attachmentRef === msg.attachmentRef).length === 1 ? msg.attachmentRef : null
      const result = ref && active?.ref === ref ? active.result : null
      const panel = group + '-' + i
      const label = result ? 'Hide attachment' : 'View attachment'
      return <div key={ref ?? msg.at + ':' + i} className={s.bubble} data-out={!incoming}>
        {msg.eventKind === 'edit' && <span className={s.edited}><Pencil size={13} aria-hidden />Edited</span>}
        {msg.eventKind === 'removed' ? 'Message removed' :
          msg.eventKind === 'reaction' ? 'Reaction' :
          msg.eventKind === 'edit' && (placeholder || !msg.text.trim()) ? 'Edited message unavailable' :
          !placeholder && msg.text}
        {admin && ref ? <div className={s.files}>
          <button type="button" className={s.viewFile} aria-expanded={!!result} aria-controls={panel}
            aria-label={label + ' · Applicant · ' + when(msg.at) + ' · Message ' + (person.messages.length - i)}
            onClick={() => toggle(ref)}>
            <Paperclip aria-hidden size={16} />{label}
          </button>
          <div id={panel} hidden={!result} aria-busy={result === 'loading'}>
            {result === 'loading' && <small role="status">Loading attachment…</small>}
            {result === 'failed' && <small role="status">Couldn’t open this file. Check your admin access and try again.</small>}
            {result === 'unavailable' && <small role="status">{unavailable}</small>}
            {Array.isArray(result) && <div className={s.files}>
              <small role="status">Private · {result.length === 1 ? '1 file' : result.length + ' files'}</small>
              {result.map((file, index) => <RecruitmentFile key={index} id={person.id} file={file} index={index} preview />)}
            </div>}
          </div>
        </div> : file && <small>
          {admin ? unavailable : 'Only authorised admins can view attachments.'}
        </small>}
        <small>{incoming ? 'Applicant' : 'Team'} · {when(msg.at)}</small>
      </div>
    })}
  </div>
}

export function OriginalTranscript({ messages, id }: { messages: OriginalMessage[], id?: string }) {
  if (!messages.length) return <small>No original messages are available for this application.</small>
  return <div>
    <small>Original conversation · Read only · Mauritius time</small>
    <div className={s.transcript} role="region" aria-label="Original messages and attachments" tabIndex={0}>
      {[...messages].reverse().map((msg, i) => msg.direction === 'out' && msg.kind === 'System notice'
        ? <small key={i} className="self-center text-center">System notice · {when(msg.at)}<br />{msg.text}</small>
        : <div key={i} className={s.bubble} data-out={msg.direction === 'out'}>
        <small>{msg.direction === 'in' ? 'Applicant' : 'Team'} · {when(msg.at)} · {msg.kind}{msg.status && ' · ' + msg.status}</small>
        {msg.text || (!msg.attachments.length && 'Content unavailable.')}
        {msg.direction === 'in' && !!msg.attachments.length && <div className={s.files}>
          {msg.attachments.map((file, j) => id
            ? <RecruitmentFile key={j} id={id} file={file} index={j} preview={false} />
            : /^\/api\/inbox\/whatsapp\/media\/\d+$/.test(file.url)
              ? <LeadAttachment key={j} type={file.type} url={file.url} />
              : <small key={j}>{unavailable}</small>)}
        </div>}
      </div>)}
    </div>
  </div>
}

function OriginalMessages({ id }: { id: string }) {
  const [view, setView] = useState<'closed' | 'loading' | 'failed' | OriginalMessage[]>('closed')
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  function toggle() {
    request.current?.abort()
    if (view !== 'closed') return setView('closed')
    const controller = new AbortController()
    request.current = controller
    setView('loading')
    void readOriginalMessages(id, controller.signal, setView)
  }
  return <div>
    <button type="button" aria-expanded={view !== 'closed'} onClick={toggle}>
      {view === 'closed' ? 'View original messages and attachments' : 'Close original messages'}
    </button>
    {view === 'loading' && <small role="status">Loading original conversation…</small>}
    {view === 'failed' && <small role="status">Original conversation unavailable. Close and reopen it to try again.</small>}
    {Array.isArray(view) && <OriginalTranscript messages={view} id={id} />}
  </div>
}

function Answers({facts}: {facts: NonNullable<Applicant['intake'] | Applicant['writtenApplication']>}) {
  const items=[
    ['Home area',facts.home],
    ['Own vehicle',facts.vehicle && (facts.vehicle==='own'?'Yes':'No')],
    ['Driving licence',facts.licence && (facts.licence==='valid'?'Reported valid':'Check with staff')],
    ['Availability',facts.availability && (facts.availability==='both'?'Full-time or part-time':facts.availability==='full'?'Full-time':'Part-time')],
  ]
  return <section aria-label="Applicant answers">
    <div className={s.spread}><h3>From the conversation</h3>
      <small>{items.filter(([,answer])=>answer).length} of 4 answered</small></div>
    <dl className={s.answers}>{items.map(([label,value])=>
      <div key={label}><dt>{label}</dt><dd>{value || 'To clarify'}</dd></div>)}</dl>
    <small>Based on recent replies. Check the original documents at the interview.</small>
  </section>
}

export function ApplicantDetail({ desk, person: a, save, back }: Props & { person: Applicant, back: () => void }) {
  const admin = desk.role === 'admin'
  const facts = a.writtenApplication ?? a.intake
  const locked = Boolean(a.owner && !a.mine)
  const editable = !locked && !final(a.stage)
  const id = a.id
  const scheduled = desk.slots.find(slot => slot.id === a.slotId)
  const future = desk.slots.filter(slot => slot.id !== a.slotId && bookable(slot))
  const options: Stage[] = []
  if (['new', 'waitlist', 'shortlisted', 'missed'].includes(a.stage)) {
    if (admin && a.stage !== 'shortlisted') options.push('shortlisted')
    if (a.stage !== 'waitlist') options.push('waitlist')
  }
  if (a.stage === 'scheduled' && scheduled && Date.parse(scheduled.start) <= Date.now()) {
    options.push('attended')
    if (!scheduled.end || Date.parse(scheduled.end) <= Date.now()) options.push('missed')
  }
  if (admin && a.stage === 'attended') options.push('hired')
  if (admin) options.push('declined')
  options.push('withdrawn')
  return <div className={s.stack}>
    <div className={s.spread}>
      <button onClick={back}><ArrowLeft size={17} /> Back to list</button>
      {a.mine ? <button onClick={() => save({ type: 'release', id })}>Release to review</button> :
        !final(a.stage) && (!locked || admin) && <button onClick={() => {
          if (!locked || window.confirm('Take over this application from ' + a.owner + '?')) void save({ type: 'take', id })
        }}>Take over</button>}
    </div>
    <div className={s.split}>
      <div className={s.stack}>
        <div className={s.card + ' ' + s.stack}>
          <div className={s.spread}>
            <div><h2>{a.name}</h2><small>{a.business} · {channel[a.channel]} · {when(a.lastAt)}</small></div>
            <span className={s.pill}>{stages[a.stage]}</span>
          </div>
          {a.owner && <p className={s.hint}>{a.mine ? 'You are handling this application.' : 'Handled by ' + a.owner + '.'} Automatic replies are on hold.</p>}
          {a.details && <p className="whitespace-pre-wrap">{a.details}</p>}
          {facts && <Answers facts={facts} />}
          {!!a.workRegions?.length && <div><small>Preferred work regions</small><strong>{a.workRegions.join(' · ')}</strong></div>}
          {editable && <ApplicationForm key={a.name + a.details} person={a} save={save} />}
        </div>
        {a.channel !== 'manual' && <div className={s.card + ' ' + s.stack}>
          <div className={s.spread}>
            <h3>Recent recruitment messages</h3>
            <span className={s.pill}>{replyLabel(a)}</span>
          </div>
          <ReviewContext person={a} desk={desk} />
          {admin && a.replyState==='review' && a.verificationNote && <p className="mt-1 text-sm">{a.verificationNote}</p>}
          <RecentMessages key={[id, a.channel, a.lastAt, desk.revision, desk.role].join(':')} person={a} admin={admin} />
          {a.sendStatus && <small>{sentLabel[a.sendStatus]}</small>}
          {a.reason && <p className={needsStaff(a) ? s.warn : s.hint}>{a.reason}</p>}
          {admin && <OriginalMessages key={id + ':' + a.lastAt + ':' + desk.revision} id={id} />}
          <ContinueAI desk={desk} person={a} save={save} />
          {editable && a.canReply && <form key={a.lastAt + a.draft} className={s.stack} onSubmit={e => {
            e.preventDefault()
            const text = String(new FormData(e.currentTarget).get('reply')).trim()
            const pause = desk.settings.mode === 'paused' ? 'The AI will stay paused. ' : ''
            if (text && window.confirm(pause + 'Send this manual reply to ' + a.name + ' on ' + channel[a.channel] + '?\n\n' + text)) void save({ type: 'reply', id, text })
          }}>
            <label>{a.draft ? 'Review the draft' : 'Reply to applicant'}<textarea rows={5} name="reply" defaultValue={a.draft ?? ''} required maxLength={1500} /></label>
            <button className={s.primary}><Send size={16} /> Send on {channel[a.channel]}</button>
          </form>}
          {!locked && needsAttention(a) && <button onClick={() => {
            if (window.confirm('Mark the latest enquiry as handled? This closes follow-up without sending a message.')) void save({ type: 'resolve', id })
          }}>Mark follow-up handled</button>}
        </div>}
      </div>
      <div className={s.stack}>
        <div className={s.card + ' ' + s.stack}>
          <h3>Interview</h3>
          {scheduled ? <div><strong>{interviewTime(scheduled)}</strong><small>Mauritius · {desk.settings.location || 'Location pending'}</small></div> : <small>No booking yet.</small>}
          {scheduled && Date.parse(scheduled.end || scheduled.start) > Date.now() && <small>{windowReminder}</small>}
          {scheduled && (a.sendStatus==='failed' || a.sendStatus==='unknown') &&
            <p className={s.warn}>The appointment is saved. Check the last message in the original chat before replying. No second booking is needed.</p>}
          {editable && a.stage !== 'attended' && (future.length ?
            <form className={s.stack} onSubmit={e => {
              e.preventDefault()
              const slotId = String(new FormData(e.currentTarget).get('slot'))
              if (!scheduled || window.confirm('Move the confirmed interview to the new time? Check the applicant agreed first.')) void save({ type: 'book', id, slotId })
            }}>
              <label>Available times · Mauritius<select name="slot" required defaultValue="">
                <option value="" disabled>Choose a time</option>
                {future.map(slot => <option key={slot.id} value={slot.id}>{interviewTime(slot)} · {slot.end ? 'No limit' : (slot.capacity - slot.booked) + ' free'}</option>)}
              </select></label>
              <small>Record an agreed time. This does not notify the applicant.</small>
              <button>{scheduled ? 'Move interview' : 'Book interview'}</button>
            </form> : <small>Add an available slot in Interviews to book a time.</small>)}
        </div>
        {editable && <div className={s.card + ' ' + s.stack}>
          <h3>Update application</h3>
          {a.stage === 'scheduled' && !options.includes('attended') && <small>Attendance opens when the interview starts. Refresh at that time.</small>}
          <form className={s.stack} key={a.stage} onSubmit={e => {
            e.preventDefault()
            const next = String(new FormData(e.currentTarget).get('stage')) as Stage
            if (window.confirm('Mark ' + a.name + ' as ' + stages[next] + '?' + (final(next) ? ' This closes the application.' : ''))) void save({ type: 'stage', id, stage: next })
          }}>
            <select name="stage" aria-label="New stage" defaultValue="" required>
              <option value="" disabled>Select next stage</option>
              {options.map(stage => <option key={stage} value={stage}>{stages[stage]}</option>)}
            </select>
            <button>Save stage</button>
          </form>
          <small>Records a recruitment decision only. No account, payroll change or message.</small>
        </div>}
      </div>
    </div>
  </div>
}
