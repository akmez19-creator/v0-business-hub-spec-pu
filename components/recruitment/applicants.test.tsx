import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Applicant, Desk } from '../../lib/recruitment/contract'
import { ApplicantDetail, Applicants, when } from './applicants'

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
