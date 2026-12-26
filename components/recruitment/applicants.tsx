import { useState } from 'react'
import { ArrowLeft, ChevronRight, Send } from 'lucide-react'
import { MAURITIUS_TZ } from '../../lib/business-date'
import { interviewDocuments } from '@/lib/recruitment/invitations'
import { bookable, type Action, type Applicant, type Desk, type Slot, type Stage } from '@/lib/recruitment/contract'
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
export const needsAttention = (a: Applicant) => Boolean(a.reason || a.draft || a.canReply)
const final = (stage: Stage) => ['hired', 'declined', 'withdrawn'].includes(stage)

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

export function Applicants({ desk, followUp, save, open }: Props & { followUp: boolean, open: (id: string) => void }) {
  const [search, setSearch] = useState('')
  const [stage, setStage] = useState('')
  const query = search.trim().toLowerCase()
  const rows = desk.applicants.filter(person => (!followUp || needsAttention(person)) && (!stage || person.stage === stage) &&
    (!query || [person.name, person.details, person.business, person.owner, person.intake?.home].join(' ').toLowerCase().includes(query)))
  return <div className={s.stack}>
    <div className={s.card}>
      <div className={s.spread}>
        <h2>{followUp ? 'Waiting for staff' : 'All applications'} · {rows.length}</h2>
        <small>Times in Mauritius</small>
      </div>
      {!followUp && <ApplicationForm save={save} />}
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
          <small>{a.business} · {channel[a.channel]} · {when(a.lastAt)}{a.owner && ' · ' + a.owner}</small>
          <span className={s.preview}>{a.reason || a.messages.at(-1)?.text || a.details}</span>
        </span>
        <span className={s.pill}>{stages[a.stage]}</span>
        {needsAttention(a) && <span className="text-xs text-amber-200">{a.draft ? 'Review draft' : 'Follow up'}</span>}
        <ChevronRight aria-hidden size={17} />
      </button>)}
    </div> : <p className={s.hint}>{stage || query ? 'No matching applications.' : followUp ? 'No replies waiting for review.' : 'No applications yet. New rider enquiries will appear here.'}</p>}
  </div>
}

const sentLabel = {
  sending: 'Sending… Check the original channel before following up.',
  sent: 'Sent to the messaging service. Delivery may still be pending.',
  failed: 'Send failed. Check the original channel before following up.',
  unknown: 'Delivery is unconfirmed. Check the original channel before following up.',
}

function Answers({facts}: {facts: NonNullable<Applicant['intake']>}) {
  const items=[
    ['Home area',facts.home],
    ['Own vehicle',facts.vehicle && (facts.vehicle==='own'?'Yes':'No')],
    ['Driving licence',facts.licence && (facts.licence==='valid'?'Reported valid':'Check with staff')],
    ['Availability',facts.availability && (facts.availability==='full'?'Full-time':'Part-time')],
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
          {a.intake && <Answers facts={a.intake} />}
          {editable && <ApplicationForm key={a.name + a.details} person={a} save={save} />}
        </div>
        {a.channel !== 'manual' && <div className={s.card + ' ' + s.stack}>
          <h3>Recent recruitment messages</h3>
          <div className={s.transcript}>{[...a.messages].reverse().map((msg, i) =>
            <div key={msg.at + i} className={s.bubble} data-out={msg.direction === 'out'}>
              {msg.text}<small>{msg.direction === 'in' ? 'Applicant' : 'Team'} · {when(msg.at)}</small>
            </div>)}</div>
          {a.sendStatus && <small>{sentLabel[a.sendStatus]}</small>}
          {a.reason && <p className={s.warn}>{a.reason}</p>}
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
