import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Applicant, Desk } from '../../lib/recruitment/contract'
import { ApplicantDetail, Applicants, originalAttachment, OriginalTranscript, readOriginalMessages, RecruitmentFile, RecruitmentOverview, when, type ReplyFilter } from './applicants'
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


describe('Recruitment files in recent messages', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const ref = 'a'.repeat(64)
  const url = '/api/recruitment/attachment?id=' + id + '&ref=' + 'b'.repeat(64) + '&index=0'
  const msg = {at:sample.lastAt, text:'[Attachment]', direction:'in' as const, attachmentRef:ref}
  const file = {type:'image/jpeg', url}
  const original = {...msg, kind:'image', status:null, attachments:[file]}
  afterEach(() => vi.unstubAllGlobals())

  it('offers the exact inbound file to admins and loads nothing until requested',()=>{
    const get = vi.fn()
    vi.stubGlobal('fetch',get)
    for (const channel of ['whatsapp','messenger'] as const) {
      const data={channel,id,messages:[msg,{...msg,attachmentRef:'c'.repeat(64),text:'A caption'}]}
      const html=detail(data,'admin')
      expect(html.match(/aria-label="View attachment · Applicant/g)).toHaveLength(2)
      expect(html).toContain('A caption')
      expect(html).toContain('aria-expanded="false" aria-controls=')
      expect(html).toContain('View original messages and attachments')
      expect(html).not.toMatch(/\[Attachment\]|<img|<audio|<video|\/api\//)
      expect(html).not.toContain(ref)
      const restricted=detail(data,'storekeeper')
      expect(restricted).toContain('Only authorised admins can view attachments.')
      expect(restricted).not.toMatch(/View attachment|<img|<audio|<video|\/api\//)
    }
    expect(detail({id,messages:[msg],channel:'manual'},'admin')).not.toContain('View attachment')
    expect(get).not.toHaveBeenCalled()
  })

  it('shows edits, removals and reactions separately, including a corrected application',()=>{
    const html=detail({id,messages:[
      {...msg,text:'Earlier version · edited',attachmentRef:undefined},
      {...msg,eventKind:'edit',text:'Residential area: Example Village\nAvailability: Full-time'},
      {...msg,eventKind:'removed',text:'No longer visible'},
      {...msg,eventKind:'reaction'},
      {...msg,eventKind:'edit'}
    ]},'admin')
    expect(html).toContain('Earlier version · edited')
    expect(html).toContain('Residential area: Example Village')
    expect(html).toContain('Edited message unavailable')
    expect(html).toContain('Message removed')
    expect(html).toContain('Reaction')
    expect(html).not.toMatch(/No longer visible|View attachment|\[Attachment\]|Attachment unavailable/)
    expect(originalAttachment([{...original,kind:'Edited message'}],ref)).toBeUndefined()
  })
  it('shows only the written details supplied for a partial application',()=>{
    const html=detail({id,messages:[msg],
      intake:{home:'Other Town',availability:'full',licence:'valid',vehicle:'own'},
      writtenApplication:{home:'Example Village',availability:'both',licence:null,vehicle:null}},'admin')
    expect(html).toContain('2 of 4 answered')
    expect(html).toContain('Example Village')
    expect(html).toContain('Full-time or part-time')
    expect(html).not.toMatch(/Other Town|Reported valid/)
  })

  it('does not offer unresolved or duplicate references, even for identical timestamps',()=>{
    for (const messages of [[msg,msg],[{...msg,attachmentRef:undefined}],[{...msg,attachmentRef:'bad'}]]) {
      const html=detail({id,messages},'admin')
      expect(html).not.toContain('View attachment')
      expect(html).toContain('Attachment unavailable')
    }
    expect(detail({id,messages:[{...msg,direction:'out'}]},'admin')).not.toContain('View attachment')
    const other={...original,attachmentRef:'c'.repeat(64),attachments:[{...file,url:'different'}]}
    expect(originalAttachment([other,original],ref)).toEqual([file])
    for (const messages of [[other],[original,original],[{...original,attachments:[]}],
        [{...original,direction:'out' as const}],[{...original,attachmentRef:undefined}]])
      expect(originalAttachment(messages,ref)).toBeUndefined()
  })

  it('defers all original transcript media and supports reviewed files with scoped URLs',()=>{
    const transcript=renderToStaticMarkup(<OriginalTranscript messages={[original]} id={id} />)
    expect(transcript).toContain('View image')
    expect(transcript).not.toMatch(/<img|<audio|<video|\/api\//)
    const preview=(type:string)=>renderToStaticMarkup(<RecruitmentFile id={id} index={0} file={{type,url}} preview />)
    expect(preview('image/png')).toContain('Open image attachment')
    expect(preview('video/mp4')).toMatch(/<video .*controls.*preload="none"/)
    expect(preview('audio/ogg; codecs=opus')).toMatch(/<audio .*controls.*preload="none"/)
    expect(preview('application/pdf')).toContain('Download PDF')
    expect(preview('application/octet-stream')).toContain('Download file')
  })
  it.each(['https://images.example.invalid/file', '/api/inbox/whatsapp/media/123',url+'&extra=1',
    url.replace(id,id.replace(/^1/,'2')),url.replace('index=0','index=1'),url.replace('b'.repeat(64),'short')])
    ('refuses an unscoped, invalid or mismatched link · %#',link=>{
      const html=renderToStaticMarkup(<RecruitmentFile id={id} index={0} file={{...file,url:link}} preview />)
      expect(html).toContain('Attachment unavailable')
      expect(html).not.toMatch(/href=|src=/)
    })
})

describe('Review evidence in the list and the application', () => {
  const now = Date.parse('2026-12-28T05:00:00Z')
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
  const message = { direction: 'in' as const, at: at(5), text: 'Private details' }
  const review: Applicant = { ...sample, replyState: 'review', aiReview: 'channel', lastAt: at(0), messages: [message] }
  const render = (changes: Partial<Applicant>) => {
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const person = { ...review, ...changes }
    const source: Desk = { ...desk, applicants: [person], settings: { ...desk.settings, mode: 'automatic' } }
    return [renderToStaticMarkup(<Applicants desk={source} followUp={false} open={() => {}} save={save} />),
      renderToStaticMarkup(<ApplicantDetail person={person} desk={source} back={() => {}} save={save} />)]
  }
  afterEach(() => vi.restoreAllMocks())

  it('keeps the verification detail inside the admin application view',()=>{
    const verificationNote='Two events share a timestamp.'
    const person={...review,verificationNote}
    for (const role of ['storekeeper','admin'] as const) {
      const source={...desk,role,applicants:[person]}
      const detail=renderToStaticMarkup(<ApplicantDetail person={person} desk={source} back={()=>{}} save={save} />)
      expect(detail.includes(verificationNote)).toBe(role==='admin')
    }
    expect(render({verificationNote})[0]).not.toContain(verificationNote)
  })

  it.each([
    [1429, 'Incoming activity within 24h'], [1430, 'AI cutoff reached after 23h 50m'],
    [1439, 'AI cutoff reached after 23h 50m'], [1440, '24h reply window elapsed'],
    [1500, '24h reply window elapsed'], [-1, 'Incoming time unavailable'],
  ] as const)('uses the latest incoming event, including the cutoff at %s minutes', (age, timing) => {
    const messages = [{ ...message, at: at(2000) }, { ...message, at: at(age) },
      { direction: 'out' as const, at: at(0), text: 'Team activity' }]
    for (const html of render({ messages, aiReview: 'closed', stage: 'scheduled', slotId: 'future' })) {
      expect(html).toContain('Interview already booked')
      expect(html).toContain(timing)
      expect(html).toContain('Needs attention')
      if (age < 1440) expect(html).not.toContain('24h reply window elapsed')
    }
  })

  it.each([
    ['removed','The sender removed a message'], ['edit','Check the edited answer'],
    ['reaction','A reaction alone cannot confirm a visit'], ['file','Check the original attachment'],
  ] as const)('explains a %s event even when the appointment closes AI review', (eventKind, note) => {
    const [list, application] = render({ stage:'scheduled', slotId:'future', aiReview:'closed',
      messages: [{ ...message, eventKind, attachmentRef: 'd'.repeat(64) }] })
    for (const html of [list, application]) {
      expect(html).toContain(note)
      expect(html).toContain('Booked follow-up')
      expect(html).not.toContain('d'.repeat(64))
    }
    expect(list).not.toContain(message.text)
  })

  it('shows protected, uncertain and outside cases without inferring an answer or hiding the row', () => {
    const cases: [Partial<Applicant>, string][] = [
      [{ aiReview:'closed', messages:[] }, 'Incoming time unavailable'],
      [{ aiReview:'protected', messages:[{...message,text:'Not interested'}] }, 'Applicant opted out'],
      [{ aiReview:'protected', messages:[{...message,text:'[Recruitment and customer enquiry]'}, message] }, 'Check Lead Desk first'],
      [{ aiReview:'channel', messages:[{...message,text:'Message content unavailable'}] }, 'Message content unavailable'],
      [{ aiReview:'closed', sourceCheck:'response' }, 'Check whether an outside reply addressed the request'],
      [{ sourceCheck:'unverified' }, 'Outside reply or delivery unverified'],
      [{ sourceCheck:'receipt' }, 'Check for a follow-up after the acknowledgement'],
      [{ sourceCheck:'reaction', sendStatus:'unknown' }, 'Send unconfirmed. Check before retrying'],
      [{ aiReview:'eligible' }, 'Eligible for another AI check'],
    ]
    for (const [props,note] of cases) {
      const [list, application] = render(props)
      expect(list).toContain('All applications · 1')
      for (const html of [list, application]) {
        expect(html).toContain(note)
        expect(html).toContain('Needs attention')
        expect(html).not.toContain('No reply needed')
      }
    }
    expect(render({messages:[{...message,text:'Not interested in mornings, can I work later?'}]})[0]).not.toContain('Applicant opted out')
  })

  it('distinguishes waiting for AI from sending and omits pending explanations on completed chats', () => {
    for (const html of render({replyState:'queued'})) expect(html).toContain('Waiting for AI review')
    for (const html of render({replyState:'sending'})) expect(html).toContain('Sending in progress')
    for (const html of render({replyState:'answered'})) expect(html).not.toContain('Incoming activity within 24h')
  })
})
