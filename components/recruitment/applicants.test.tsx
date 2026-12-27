import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Applicant, Desk } from '../../lib/recruitment/contract'
import { ApplicantDetail, Applicants, OriginalTranscript, readOriginalMessages, RecruitmentOverview, when, type ReplyFilter } from './applicants'
import { RecruitmentPanel } from './panel'

const sample: Applicant = {
  id: '1', name: 'Example applicant', channel: 'messenger', business: 'MBM', details: '', stage: 'new',
  slotId: null, owner: null, mine: false, lastAt: '2026-12-22T20:10:00Z', messages: [],
  draft: null, reason: null, canReply: false, sendStatus: null,
}
const desk: Desk = {
  role: 'storekeeper', revision: 1, applicants: [sample], activity: [],
  settings: { mode: 'drafts', intake: 'open', rate: 75, collect: true, faq: true, invite: false, location: '', adIds: [] },
  slots: [
    { id: 'old', start: '2020-12-22T20:10:00Z', capacity: 2, booked: 1, paused: false },
    { id: 'future', start: '2099-12-22T20:10:00Z', capacity: 2, booked: 1, paused: false },
    { id: 'paused', start: '2099-12-24T20:10:00Z', capacity: 2, booked: 1, paused: true },
    { id: 'full', start: '2099-12-25T20:10:00Z', capacity: 2, booked: 2, paused: false },
  ],
}
const save = async () => { throw Error('Rendering must never submit an action') }
const detail = (changes: Partial<Applicant> = {}, role: Desk['role'] = 'storekeeper') => renderToStaticMarkup(
  <ApplicantDetail person={{ ...sample, ...changes }} desk={{ ...desk, role }} back={() => {}} save={save} />,
)

describe('Recruitment overview', () => {
  const states: Applicant['replyState'][] = ['queued', 'sending', 'answered', 'review', 'finished', 'other', undefined]
  const applicants = states.map((replyState, i) => ({
    ...sample, id: String(i), name: 'Rider-' + i, replyState,
    reason: i === 0 ? 'Waiting for capacity' : i === 2 ? 'Original application note' : null,
  }))
  const base = { ...desk, applicants }
  const overview = (source: Desk, filter: ReplyFilter = 'all') => renderToStaticMarkup(
    <RecruitmentOverview desk={source} filter={filter} onFilter={() => { throw Error('Rendering must never submit an action') }} />,
  )
  const list = (filter: ReplyFilter, followUp = false) => renderToStaticMarkup(
    <Applicants desk={base} filter={filter} followUp={followUp} open={() => {}} save={save} />,
  ).match(/Rider-\d/g) ?? []
  it('counts each application once and groups sending with queued without adding queued replies to staff Follow-up', () => {
    expect(list('all')).toHaveLength(7)
    const buckets = [list('queued'), list('answered'), list('review'), list('finished'), list('other')]
    expect(buckets).toEqual([['Rider-0','Rider-1'],['Rider-2'],['Rider-3'],['Rider-4'],['Rider-5','Rider-6']])
    expect(buckets.flat()).toEqual(list('all'))
    expect(list('answered', true)).toEqual(['Rider-3'])
    expect(renderToStaticMarkup(<Applicants desk={base} filter="queued" followUp={false} open={() => {}} save={save} />)).not.toContain('text-amber-200')
    const html = overview(base, 'review')
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toContain('7 All 1 Needs attention 2 Queued 1 Answered 1 No reply needed 2 Other')
    expect(html).toContain('aria-label="Needs attention, 1 application"')
    expect(html).toContain('aria-label="Queued, 2 applications"')
    expect(html).toContain('Comment status unavailable')
    expect(renderToStaticMarkup(<RecruitmentPanel />)).toContain('Refresh recruitment')
  })

  it('keeps acknowledgements and answered notes out of Follow-up without hiding them in the overview', () => {
    const html = overview(base, 'finished')
    expect(html).toContain('aria-pressed="true" aria-label="No reply needed, 1 application"')
    expect(html).toContain('application stage stays the same')
    expect(list('finished', true)).toEqual(list('review'))
    const answered = renderToStaticMarkup(<Applicants desk={base} filter="answered" followUp={false} open={() => {}} save={save} />)
    expect(answered).toContain('Original application note')
    expect(answered).not.toContain('Follow up')
    expect(detail({replyState:'answered',reason:'Original application note'})).toContain('Original application note')
    const closed = detail({replyState:'finished',stage:'scheduled',slotId:'future'})
    expect(closed).toContain('No reply needed')
    expect(closed).toContain('Scheduled')
  })

  it('includes legacy warnings and uncertain sends in both review lists', () => {
    const source: Desk = {...base,applicants:[
      {...sample,name:'Legacy',reason:'Check latest message'},
      {...sample,id:'2',name:'Pending check',sendStatus:'unknown'},
      {...sample,id:'3',name:'Failed',sendStatus:'failed'},
      {...sample,id:'4',name:'In progress',sendStatus:'sending'},
    ]}
    for (const followUp of [false,true]) {
      const html=renderToStaticMarkup(<Applicants desk={source} filter="review" followUp={followUp} open={() => {}} save={save} />)
      for (const text of ['Needs attention · 3','Check latest message','Pending check','Failed','aria-live="polite"']) expect(html).toContain(text)
      expect(html).not.toContain('In progress')
    }
    expect(overview(source)).toContain('aria-label="Needs attention, 3 applications"')
  })

  it.each(['admin', 'storekeeper'] as const)('shows invitation outcomes separately from reply filters for %s', role => {
    const interviews = { invited: 6, booked: 2, awaiting: 3, responded: 1, before: 1 }
    const html = overview({ ...base, role, interviews }, 'review')
    const section = html.match(/<section[^>]+aria-label="Interview invitations"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? ''
    const text = section.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(text).toContain('6 applicants invited')
    expect(text).toContain('latest invitation sent')
    expect(text).toContain('Booked 2 Replied, no booking 1 Awaiting applicant 3')
    expect(text).toContain('1 applicant has no recorded invitation or booking.')
    expect(section).not.toMatch(/<button|<input|<form|Needs attention|Rider-/)
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(html).toContain('aria-label="Needs attention, 1 application"')
  })

  it('distinguishes no invitations from missing metrics and keeps the overview out of the applicant detail', () => {
    const interviews = { invited: 0, booked: 0, awaiting: 0, responded: 0, before: 7 }
    const empty = overview({ ...base, interviews })
    expect(empty).toContain('0 applicants invited')
    expect(empty).toContain('7 applicants have no recorded invitation or booking.')
    expect(empty).not.toMatch(/NaN|Infinity|flex-grow/)
    expect(overview(base)).not.toContain('Interview invitations')
    expect(detail()).not.toContain('Interview invitations')
  })

  it('shows separate public comment totals and keeps hidden content, phone numbers and links out of the storekeeper view', () => {
    const comment = { id: 'post_123', business: 'MBM', at: sample.lastAt, text: 'Apply now +230 5 000 1111', answered: false, hidden: false }
    const jobComments = [comment, { ...comment, id: 'two', answered: true, text: 'Thanks 50001111' },
      { ...comment, id: 'hidden', hidden: true, text: 'Moderated text' }]
    const store = overview({ ...base, jobComments })
    const admin = overview({ ...base, jobComments, role: 'admin' })
    for (const html of [store, admin]) {
      expect(html).toContain('1 waiting')
      expect(html).toContain('1 answered')
      expect(html).toContain('1 hidden')
      expect(html).not.toMatch(/50001111|000 1111|Moderated text|Send on|<form/)
    }
    expect(store).not.toMatch(/Apply now|Thanks|Lead Desk|\/dashboard\/inbox/)
    expect(admin).toContain('Apply now [number hidden]')
    expect(admin).toContain('Thanks [number hidden]')
    expect(admin).toContain('href="/dashboard/inbox?thread=comment:post_123"')
    expect(admin.match(/Open in Lead Desk/g)).toHaveLength(2)
  })

  it('keeps the initial list short and puts waiting comments ahead of answered ones', () => {
    const jobComments = Array.from({ length: 5 }, (_, i) => ({
      id: String(i), business: 'DBM', at: sample.lastAt, text: 'Comment ' + i, answered: i < 4, hidden: false,
    }))
    const html = overview({ ...base, jobComments, role: 'admin' })
    expect(html).toContain('Show all 5 comments')
    expect(html.match(/Open in Lead Desk/g)).toHaveLength(3)
    expect(html.indexOf('Comment 4')).toBeGreaterThan(0)
    expect(html.indexOf('Comment 4')).toBeLessThan(html.indexOf('Comment 0'))
  })
})

describe('Original recruitment conversation', () => {
  afterEach(() => vi.unstubAllGlobals())
  const messages = [
    {direction:'in' as const, at:sample.lastAt, text:'My question', kind:'image', status:null,
      attachments:[{type:'image/png',url:'/api/inbox/whatsapp/media/3456'}]},
    {direction:'out' as const, at:'2026-12-22T20:12:00Z', text:'Our response', kind:'text', status:'failed', attachments:[]},
  ]

  it('offers the closed viewer only to admins on private chats without loading content on render', () => {
    const get = vi.fn()
    vi.stubGlobal('fetch', get)
    const label = 'View original messages and attachments'
    for (const channel of ['whatsapp', 'messenger'] as const) {
      const html = detail({channel}, 'admin')
      expect(html).toContain(label)
      expect(html).toContain('aria-expanded="false"')
      expect(html).not.toMatch(/<img|<video|<audio|\/api\/recruitment\/original/)
      expect(detail({channel})).not.toContain(label)
    }
    expect(detail({channel:'manual'}, 'admin')).not.toContain(label)
    expect(get).not.toHaveBeenCalled()
  })

  it('requests just the selected applicant and presents original media, authors and delivery warnings read-only', async () => {
    const get = vi.fn(async () => Response.json({messages}))
    vi.stubGlobal('fetch', get)
    const display = vi.fn()
    const {signal} = new AbortController()
    await readOriginalMessages('sample&id=test', signal, display)
    expect(get).toHaveBeenCalledExactlyOnceWith('/api/recruitment/original?id=sample%26id%3Dtest', {cache:'no-store',signal})
    expect(display).toHaveBeenCalledExactlyOnceWith(messages)
    const html = renderToStaticMarkup(<OriginalTranscript messages={messages} />)
    for (const value of ['Team · ' + when(messages[1].at), 'text · failed', 'Applicant · ' + when(sample.lastAt), 'My question', 'Our response',
      'Read only', 'Open image attachment', 'src="/api/inbox/whatsapp/media/3456"']) expect(html).toContain(value)
    expect(html).not.toMatch(/<form|<button|Send on|Continue with AI/)
    expect(renderToStaticMarkup(<OriginalTranscript messages={[]} />)).toContain('No original messages are available')
  })

  it('shows the Messenger capture notice separately from applicant and team replies', () => {
    const notice = {...messages[1],direction:'out' as const,kind:'System notice',text:'Lead information detected and captured',status:null}
    const html = renderToStaticMarkup(<OriginalTranscript messages={[notice]} />)
    expect(html).toContain('System notice · ' + when(notice.at))
    expect(html).toContain(notice.text)
    expect(html).not.toMatch(/Team|Applicant|data-out="true"|<button/)
  })

  it('discards late messages even after the previous response started loading, and handles missing content', async () => {
    const controller = new AbortController()
    const get = vi.fn()
      .mockResolvedValueOnce({ok:true, json:async () => { controller.abort(); return {messages} }})
      .mockResolvedValueOnce(new Response(null, {status:403}))
      .mockResolvedValueOnce(Response.json({messages:[{...messages[0],at:'invalid'}]}))
      .mockRejectedValueOnce(new Error('unavailable'))
    vi.stubGlobal('fetch', get)
    const display = vi.fn()
    await readOriginalMessages('previous', controller.signal, display)
    expect(display).not.toHaveBeenCalled()
    for (let i=0;i<3;i++) await readOriginalMessages('next', new AbortController().signal, display)
    expect(display.mock.calls).toEqual([['failed'], ['failed'], ['failed']])
  })
})

describe('Recruitment application controls', () => {
  it('shows the applicant’s answers separately from staff notes and the appointment',()=>{
    const html=detail({stage:'scheduled',slotId:'future',sendStatus:'failed',details:'Call next week',
      intake:{vehicle:'own',home:'Quatre Bornes',availability:'part',licence:null}})
    for (const text of ['3 of 4 answered','Quatre Bornes','To clarify','Part-time','Call next week','The appointment is saved']) expect(html).toContain(text)
    expect(detail({stage:'new',sendStatus:'failed'})).not.toContain('The appointment is saved')
  })
  it('uses the Mauritius calendar day and offers only available sessions', () => {
    expect(when(sample.lastAt)).toContain('23 Dec')
    const html = detail()
    expect(html).toContain('value="future"')
    expect(html).not.toMatch(/value="(full|paused|old)"/)
  })
  it('only shows hiring and shortlisting to Admin at the relevant stages', () => {
    expect(detail()).not.toContain('Shortlisted')
    expect(detail({}, 'admin')).toContain('Shortlisted')
    expect(detail({}, 'admin')).not.toContain('Hired')
    expect(detail({ stage: 'attended' })).not.toContain('Hired')
    expect(detail({ stage: 'attended' }, 'admin')).toContain('Hired')
    expect(detail({ stage: 'hired' }, 'admin')).not.toContain('Save stage')
  })
  it('waits for the appointment before showing attendance controls', () => {
    expect(detail({ stage: 'scheduled', slotId: 'future' })).not.toContain('value="attended"')
    expect(detail({ stage: 'scheduled', slotId: 'old' })).toContain('value="attended"')
  })
  it('respects ownership and the channel reply guard', () => {
    const locked = { owner: 'Another user', canReply: true }
    expect(detail(locked)).not.toMatch(/Save stage|Take over|Send on Messenger/)
    expect(detail(locked, 'admin')).toContain('Take over')
    expect(detail({ canReply: true })).toContain('Send on Messenger')
    expect(detail({ canReply: false, reason: 'Window closed' })).not.toContain('Send on Messenger')
    expect(detail({ channel: 'manual' })).not.toContain('Send on')
  })
  it('keeps failed replies and drafts visible until checked', () => {
    const applicants = [sample, { ...sample, id: '2', name: 'Checked later', reason: 'Failed' }, { ...sample, id: '3', name: 'Draft only', draft: 'Hello' }]
    const html = renderToStaticMarkup(<Applicants desk={{ ...desk, applicants }} open={() => {}} save={save} followUp />)
    expect(html).toContain('Checked later')
    expect(html).toContain('Draft only')
    expect(html).not.toContain(sample.name)
  })
})
