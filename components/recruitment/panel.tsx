'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarDays, History, Inbox, Pause, RefreshCw, Settings2, Users } from 'lucide-react'
import { muToday } from '../../lib/business-date'
import type { Action, Desk, Settings, Slot } from '@/lib/recruitment/contract'
import { ApplicantDetail, Applicants, RecruitmentOverview, interviewTime, needsStaff, when, windowReminder, type ReplyFilter, type Save } from './applicants'
import { listReader } from './live-list'
import { continuationNotice, hasDraft } from './continue-ai'
import s from './panel.module.css'

const tabs = [
  ['Applicants', Users], ['Interviews', CalendarDays], ['Follow-up', Inbox],
  ['Activity', History], ['Controls', Settings2],
] as const
type Tab = typeof tabs[number][0]
const modes = { paused: 'Paused', drafts: 'Drafts only', automatic: 'Automatic' }
const intake = { open: 'Open', waitlist: 'Waitlist', closed: 'Closed' }

export function RecruitmentPanel() {
  const [desk, setDesk] = useState<Desk>()
  const [tab, setTab] = useState<Tab>('Applicants')
  const [replyFilter, setReplyFilter] = useState<ReplyFilter>('all')
  const [selected, select] = useState<string>()
  const [checkedAt, setCheckedAt] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const pending = useRef(false)
  const reader = useRef<ReturnType<typeof listReader> | null>(null)
  const [stale, setStale] = useState(false)
  const status = useRef<HTMLDivElement>(null)
  const load = useCallback(async (action?: Action, revision?: number, signal?: AbortSignal) => {
    // The initial effect may restart immediately after aborting its previous GET.
    if (pending.current && !signal) return false
    reader.current?.cancel()
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/recruitment', {
        cache: 'no-store', signal, ...(action && {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...action, revision }),
        }),
      })
      if (signal?.aborted) return false
      if (response.status === 401 || response.status === 403) setDesk(undefined)
      const data = await response.json()
      if (signal?.aborted) return false
      if (!response.ok || !data.role) throw new Error(data.error || 'Recruitment is unavailable. Please refresh.')
      setDesk(data)
      setStale(false)
      setCheckedAt(new Date().toISOString())
      if (action?.type === 'continueAI') {
        setNotice(continuationNotice(data.continued))
        requestAnimationFrame(() => status.current?.scrollIntoView({ block: 'nearest' }))
      } else if (action) setNotice(action.type === 'reply' ? 'Check the message status below before following up.' : 'Changes saved.')
      return true
    } catch (e) {
      if (!signal?.aborted) {
        setError(e instanceof Error && !(e instanceof TypeError || e instanceof SyntaxError) ? e.message :
          'Could not verify the latest update. Refresh before retrying, especially after sending a message.')
        status.current?.scrollIntoView({ block: 'center' })
      }
      return false
    } finally {
      if (!signal?.aborted) {
        pending.current = false
        setBusy(false)
      }
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    void load(undefined, undefined, controller.signal)
    return () => controller.abort()
  }, [load])
  // Only the two read-only lists follow the worker. Keep search and
  // filter state mounted, and leave every form on its original revision.
  const watching = !!desk && !selected && (tab === 'Applicants' || tab === 'Follow-up')
  useEffect(() => {
    if (!watching) return
    const allowed = () => {
      const fieldset = status.current?.closest('fieldset')
      return !!fieldset && document.visibilityState === 'visible' && !pending.current &&
        !fieldset.querySelector('details[open] form, form :focus') && !hasDraft(fieldset)
    }
    const list = listReader(allowed, data => {
      setDesk(previous => previous && previous.revision <= data.revision ? data : previous)
      setCheckedAt(new Date().toISOString())
      setStale(false)
    }, () => {
      setDesk(undefined)
      setError('Sign in again to view recruitment.')
    }, () => setStale(true))
    reader.current = list
    const visible = () => {
      if (document.visibilityState === 'visible') void list.refresh()
      else list.cancel()
    }
    document.addEventListener('visibilitychange', visible)
    const timer = window.setInterval(list.refresh, 60_000)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
      list.cancel()
      reader.current = null
    }
  }, [watching])
  const save: Save = action => load(action, desk?.revision)
  const current = desk?.applicants.find(a => a.id === selected)
  const admin = desk?.role === 'admin'
  const waiting = desk?.applicants.filter(needsStaff).length
  function navigate(next: Tab, id?: string) {
    reader.current?.cancel()
    setTab(next)
    select(id)
    setNotice('')
    setError('')
    status.current?.closest('section')?.scrollIntoView({ block: 'start' })
  }

  return <section className={s.desk} aria-label="Rider recruitment" aria-busy={busy}>
    <fieldset className={s.stack} disabled={busy}>
      <div className={s.spread}>
        <div>
          <h1>Rider recruitment</h1>
          {desk && <div className={s.row}>
            <span className={s.pill}>AI · {modes[desk.settings.mode]}</span>
            <small>Applications · {intake[desk.settings.intake]}</small>
          </div>}
          {desk && checkedAt && <small>Last checked <time dateTime={checkedAt}>{when(checkedAt)}</time> · Mauritius</small>}
          {watching && stale && <small role="status">Live refresh failed. Showing the last checked list.</small>}
          {desk?.capacity && <small>Last 60 minutes · {desk.capacity.used} of {desk.capacity.limit} reply slots used · {desk.capacity.queued} queued</small>}
        </div>
        <div className={s.row}>
          {desk && desk.settings.mode !== 'paused' && <button onClick={() => save({ type: 'pause' })}><Pause size={16} /> Pause recruitment AI</button>}
          <button type="button" onClick={event => {
            if (hasDraft(event.currentTarget.closest('fieldset')) && !window.confirm('Refresh recruitment? Unsaved edits may be lost.')) return
            void load()
          }} aria-label="Refresh recruitment"><RefreshCw aria-hidden size={17} className={busy ? 'animate-spin' : ''} />Refresh</button>
        </div>
      </div>
      {desk?.settings.mode === 'paused' && <small>Automatic replies are paused. Staff can still send permitted manual replies and manage interviews.</small>}
      {desk && <div className={s.tabs} role="group" aria-label="Recruitment pages" data-store={!admin}>
        {tabs.map(([name, Icon]) => name !== 'Controls' || admin ? <button key={name} aria-pressed={name === tab} onClick={() => navigate(name)}>
          <Icon size={16} />{name}{name === 'Follow-up' && waiting ? ' (' + waiting + ')' : null}
        </button> : null)}
      </div>}
      <div ref={status} role="status" className={error ? s.warn : notice ? s.hint : 'empty:hidden'}>
        {error || notice || (!desk && busy ? 'Loading recruitment…' : '')}
      </div>
      {desk && (current ? <ApplicantDetail key={current.id} desk={desk} person={current} save={save} back={() => navigate(tab)} />
        : tab === 'Controls' && admin ? <Controls key={desk.revision} settings={desk.settings} save={save} />
        : tab === 'Interviews' ? <Interviews desk={desk} save={save} open={id => navigate(tab, id)} />
        : tab === 'Activity' ? <div className={s.card}>
          <h2>Recent activity</h2>
          {!desk.activity.length && <small>No recruitment changes recorded yet.</small>}
          {desk.activity.map(({ at, actor, action }, i) => <div key={at + i} className={s.item}>
            <div className="w-44"><strong>{actor}</strong><small>{when(at)}</small></div>
            <div className={s.grow}>{action}</div>
          </div>)}
        </div>
        : <>
          {tab === 'Applicants' && <RecruitmentOverview desk={desk} save={save} filter={replyFilter} onFilter={setReplyFilter} />}
          <Applicants key={tab} desk={desk} followUp={tab === 'Follow-up'} filter={tab === 'Applicants' ? replyFilter : 'all'} save={save} open={id => navigate(tab, id)} />
        </>)}
    </fieldset>
  </section>
}

function Controls({ settings, save }: { settings: Settings, save: Save }) {
  const [mode, setMode] = useState(settings.mode)
  const [policy, setPolicy] = useState(settings.intake)
  return <form className={s.stack} onSubmit={event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const adIds = [...new Set(String(data.get('ads')).split(/[\s,]+/).filter(Boolean))]
    if (adIds.length > 50 || adIds.some(id => !/^\d{1,30}$/.test(id))) {
      window.alert('Use up to 50 numeric ad IDs of at most 30 digits each.')
      return
    }
    if (mode === 'automatic' && !window.confirm('Apply these rules to automatic replies? Eligible new enquiries can receive real messages without staff approval.')) return
    void save({ type: 'settings', settings: {
      mode, intake: policy, adIds, rate: Number(data.get('rate')), location: String(data.get('location')).trim(),
      collect: data.has('collect'), faq: data.has('faq'), invite: data.has('invite'),
    } })
  }}>
    <div className={s.columns}>
      <div className={s.card + ' ' + s.stack}>
        <h2>Applications & replies</h2>
        <label>Applications<select value={policy} onChange={e => setPolicy(e.target.value as Settings['intake'])}>
          {Object.entries(intake).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Recruitment AI<select value={mode} onChange={e => setMode(e.target.value as Settings['mode'])}>
          {Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <p className={mode === 'automatic' ? s.warn : s.hint}>
          {mode === 'paused' ? 'Only manual replies are available.' : mode === 'drafts' ? 'Staff review drafts before sending.' : 'Eligible new enquiries can receive automatic replies.'}
          {' '}{policy === 'closed' ? 'Applications are closed.' : policy === 'waitlist' ? 'New applicants go to the waiting list.' : 'New applications are open.'} Existing bookings stay in place.
        </p>
        <div>
          <h3>Allowed tasks</h3>
          {([['collect','Collect missing application details'], ['faq','Answer approved job questions'], ['invite','Offer interview times to shortlisted applicants']] as const).map(([key, title]) =>
            <label className={s.check} key={key}><input type="checkbox" name={key} defaultChecked={settings[key]} />{title}</label>)}
        </div>
      </div>
      <div className={s.card + ' ' + s.stack}>
        <h2>Job details</h2>
        <label>Own vehicle · Rs per successful customer delivery<input name="rate" type="number" min={1} max={9999} required defaultValue={settings.rate} /></label>
        <small>This rate is for recruitment replies only. Payroll stays unchanged. Staff confirm pay terms for applicants without a vehicle.</small>
        <label>Interview location<input name="location" maxLength={180} defaultValue={settings.location} /></label>
        <label>Meta recruitment ad IDs<textarea name="ads" rows={4} defaultValue={settings.adIds.join('\n')} /></label>
        <small>Use up to 50 numeric ad IDs, one per line. Include only ads for rider vacancies.</small>
      </div>
    </div>
    <div className={s.spread}><small>Only Admin can change these controls.</small><button className={s.primary}>Save recruitment settings</button></div>
  </form>
}

function Interviews({ desk, save, open }: { desk: Desk, save: Save, open: (id: string) => void }) {
  return <div className={s.stack}>
    <div className={s.card}>
      <h2>Interview diary</h2>
      <small>All times in Mauritius · {desk.settings.location || 'Ask Admin to set the interview location'}</small>
      <details><summary>Add open interview window</summary>
        <small>Applicants can arrive any time during the window. There’s no limit on places. Saving sends no messages.</small>
        <form className={s.row + ' mt-2'} onSubmit={async e => {
          e.preventDefault()
          const form = e.currentTarget
          const data = new FormData(form)
          const time = (key: string) => new Date(data.get('day') + 'T' + data.get(key) + ':00+04:00').toISOString()
          const autoInvite = desk.role === 'admin' && data.has('autoInvite')
          if (await save({ type: 'createWindow', start: time('start'), end: time('end'), ...(autoInvite ? { autoInvite } : {}) })) {
            form.reset()
            form.closest('details')?.removeAttribute('open')
          }
        }}>
          <label>Interview date<input name="day" type="date" min={muToday()} required /></label>
          <label>From<input name="start" type="time" required /></label>
          <label>Until<input name="end" type="time" required /></label>
          {desk.role === 'admin' && <div className="basis-full">
            <label className={s.check}><input type="checkbox" name="autoInvite" disabled={!desk.settings.location.trim()} />
              Invite new applicants automatically and book on explicit agreement
            </label>
            <small>{desk.settings.location.trim() ? 'Applies only to this window once applicants provide their details. Recruitment AI must be automatic.'
              : 'Save the interview location in Controls to enable automatic invitations.'}</small>
          </div>}
          <button className={s.primary + ' self-end'}>Add window</button>
        </form>
      </details>
      <details><summary>Add interview slot</summary>
        <form className={s.row} onSubmit={async e => {
          e.preventDefault()
          const form = e.currentTarget
          const data = new FormData(form)
          const start = new Date(data.get('day') + 'T' + data.get('time') + ':00+04:00').toISOString()
          if (await save({ type: 'createSlot', start, capacity: Number(data.get('capacity')) })) form.reset()
        }}>
          <label>Date<input name="day" type="date" min={muToday()} required /></label>
          <label>Start time<input name="time" type="time" required /></label>
          <label>Places<input name="capacity" type="number" min={1} max={50} defaultValue={1} required /></label>
          <button className={s.primary + ' self-end'}>Add slot</button>
        </form>
      </details>
    </div>
    {!desk.slots.length && <p className={s.hint}>Add a window or a fixed slot to start booking interviews.</p>}
    {desk.slots.map(slot => <Session key={slot.id} {...{ desk, slot, open, save }} />)}
  </div>
}

function Session({ slot, desk, save, open }: { slot: Slot, desk: Desk, save: Save, open: (id: string) => void }) {
  const started = Date.parse(slot.start) <= Date.now()
  const ended = !!slot.end && Date.parse(slot.end) <= Date.now()
  const booked = desk.applicants.filter(person => person.slotId === slot.id)
  const scheduled = booked.filter(person => person.stage === 'scheduled').length
  return <div className={s.card}>
    <div className={s.spread}>
      <h3>{interviewTime(slot)}</h3>
      {slot.end ? <span className={s.pill}>{ended ? 'Ended' : slot.paused ? 'Paused' : started ? 'In progress' : 'Open'} · {slot.booked} booked · No limit</span>
        : <span className={s.pill}>{started ? 'Started' : slot.paused ? 'Paused' : slot.booked >= slot.capacity ? 'Full' : 'Open'} · {slot.booked}/{slot.capacity} booked</span>}
    </div>
    {scheduled > 0 && <div className={s.stack + ' my-3'}>
      <strong>Print for {scheduled} scheduled {scheduled === 1 ? 'applicant' : 'applicants'}</strong>
      <div className={s.printLinks}>
        {([['attendance', 'Attendance list'], ['forms', 'Forms with names'], ['blank', 'Blank forms']] as const).map(([kind, label]) =>
          <a key={kind} download href={'/api/recruitment/interviews?slot=' + encodeURIComponent(slot.id) + '&kind=' + kind}>{label} · PDF</a>)}
      </div>
      <small>Choose one set of forms. Each applicant gets one A4 page with the same number as the list. Print both together if bookings change.</small>
    </div>}
    {(slot.end ? !ended : !started) && <div className={s.stack + ' my-3'}>
      {slot.autoInvite && <small>Automatic invitations enabled for this window · Booking requires explicit agreement</small>}
      <small>{windowReminder}</small>
      {slot.end && <button type="button" className="justify-self-start" onClick={() => save({ type: 'windowState', id: slot.id, paused: !slot.paused })}>
        {slot.paused ? 'Reopen window' : 'Pause window'}
      </button>}
    </div>}
    {!slot.end && !started && <details><summary>Manage slot</summary>
      <form key={slot.capacity} className={s.row + ' pb-3'} onSubmit={e => {
        e.preventDefault()
        void save({ type: 'slot', id: slot.id, capacity: Number(new FormData(e.currentTarget).get('capacity')), paused: slot.paused })
      }}>
        <label>Capacity<input type="number" name="capacity" min={Math.max(1, slot.booked)} max={50} required defaultValue={slot.capacity} /></label>
        <button className="self-end">Save capacity</button>
        <button type="button" className="self-end" onClick={() => save({ type: 'slot', id: slot.id, capacity: slot.capacity, paused: !slot.paused })}>{slot.paused ? 'Reopen slot' : 'Pause slot'}</button>
      </form>
    </details>}
    {booked.map(person => <button key={person.id} className={s.person} onClick={() => open(person.id)}>
      <strong className={s.grow}>{person.name}</strong><span className="capitalize">{person.stage}</span><span className={s.pill}>Review</span>
    </button>)}
    {!booked.length && <small>No interviews booked.</small>}
  </div>
}
