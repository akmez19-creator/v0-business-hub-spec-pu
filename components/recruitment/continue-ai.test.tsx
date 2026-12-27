import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseCommand } from '@/lib/recruitment/validation'
import type { Applicant, Desk } from '@/lib/recruitment/contract'
import { ApplicantDetail, Applicants, RecruitmentOverview } from './applicants'
import { askToContinue, continuationNotice, hasDraft, reviewSummary } from './continue-ai'

const person: Applicant = {
  id: '1', name: 'Sample applicant', channel: 'whatsapp', business: 'MBM', details: '', stage: 'new',
  slotId: null, owner: null, mine: false, lastAt: '2026-12-22T20:10:00Z', messages: [],
  replyState: 'review', aiReview: 'eligible', draft: null, reason: 'Check details', canReply: true, sendStatus: null,
}
const desk: Desk = {
  role: 'storekeeper', revision: 1, activity: [], slots: [],
  settings: { mode: 'automatic', intake: 'open', rate: 75, collect: true, faq: true, invite: false, location: '', adIds: [] },
  applicants: [person, { ...person, id: '2', aiReview: 'delivery' }, { ...person, id: '3', replyState: 'queued' }],
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
afterEach(() => vi.unstubAllGlobals())

describe('Continue with AI', () => {
  it.each(['admin', 'storekeeper'] as const)('shows the complete scope with explicit counts and single-applicant review for %s', role => {
    const source = { ...desk, role }
    const save = vi.fn(async () => true)
    const summary = renderToStaticMarkup(<RecruitmentOverview desk={source} save={save} filter="answered" onFilter={() => {}} />)
    const followUp = renderToStaticMarkup(<Applicants desk={source} save={save} open={() => {}} followUp />)
    for (const html of [summary, followUp]) {
      expect(text(html)).toContain('1 eligible for AI review Across all filters.')
      expect(text(html)).toContain('Continue with AI 1')
      expect(text(html)).toContain('1 chat needs a separate check')
      expect(text(html)).toContain('Check delivery 1')
      expect(html).toContain('aria-describedby=')
      expect(html).toContain('aria-label="Continue with AI for 1 eligible chat across all filters"')
      expect(html).not.toMatch(/<button[^>]*disabled[^>]*aria-describedby=/)
    }
    const detail = (a: Applicant) => renderToStaticMarkup(<ApplicantDetail desk={source} person={a} save={save} back={() => {}} />)
    expect(detail(person)).toContain('aria-label="Continue with AI for Sample applicant"')
    expect(detail(source.applicants[1])).toContain('Check the original chat')
    expect(detail(source.applicants[1])).not.toContain('Continue with AI')
    expect(detail(source.applicants[2])).toContain('Queued')
    expect(detail(source.applicants[2])).not.toContain('Continue with AI')
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps blocked cases and legacy replies visible without inferring eligibility', () => {
    const blocked = ['delivery', 'channel', 'paused', 'closed', 'protected', 'unclear', undefined] as const
    const applicants = blocked.map((aiReview, i) => ({ ...person, id: String(i), aiReview }))
    const result = reviewSummary(applicants, 'automatic')
    expect(result.ids).toEqual([])
    expect(result.blocked).toBe(7)
    const html = renderToStaticMarkup(<Applicants desk={{...desk, applicants}} save={async () => false} open={() => {}} followUp />)
    for (const label of ['Check delivery', 'Check original chat', 'AI paused', 'Closed', 'Manual handling', 'Unclear enquiry', 'Status unavailable']) {
      expect(text(html)).toContain(label + ' 1')
    }
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-describedby=/)
    expect(reviewSummary([person], 'drafts').ids).toEqual([])
    expect(reviewSummary([person], 'paused').ids).toEqual([])
    const protectedCases: Partial<Applicant>[] = [{ owner: 'Agent' }, { mine: true }, { channel: 'manual' },
      { replyState: 'answered' }, { replyState: 'finished' }, { replyState: 'queued' }, { replyState: 'sending' },
      { sendStatus: 'failed' }, { sendStatus: 'unknown' }, { sendStatus: 'sending' }]
    expect(reviewSummary(protectedCases.map(change => ({ ...person, ...change })), 'automatic').ids).toEqual([])
  })

  it('uses only the first 500 eligible IDs, never submits without consent, and leaves a larger batch visible', async () => {
    const applicants = Array.from({length: 502}, (_,i) => ({...person, id: '12345678-1234-4000-8000-' + String(i).padStart(12, '0')}))
    const summary = reviewSummary(applicants, 'automatic')
    expect(summary.total).toBe(502)
    const command = { type: 'continueAI', ids: summary.ids, revision: desk.revision }
    expect(parseCommand(command)).toEqual(command)
    expect(summary.ids).toEqual(applicants.slice(0, 500).map(a => a.id))
    const save = vi.fn(async () => true)
    const html = renderToStaticMarkup(<RecruitmentOverview desk={{...desk, applicants}} filter="all" onFilter={() => {}} save={save} />)
    expect(text(html)).toContain('First 500 of 502 eligible chats')
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
    vi.stubGlobal('window', { confirm })
    await askToContinue([], save)
    await askToContinue(applicants.map(a => a.id), save)
    await askToContinue(summary.ids, save)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0][0]).toMatch(/500 eligible chats across all filters[\s\S]*real replies[\s\S]*explicit acceptance/)
    expect(save).not.toHaveBeenCalled()
    await askToContinue(summary.ids, save)
    expect(save).toHaveBeenCalledWith({type:'continueAI', ids:summary.ids})
    await askToContinue([person.id], save, person.name, true)
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(confirm.mock.calls[2][0]).toMatch(/Sample applicant[\s\S]*unsaved edits/)
    expect(save).toHaveBeenLastCalledWith({type:'continueAI', ids:[person.id]})
  })

  it('reports actual queued and skipped results and detects a changed draft', () => {
    expect(continuationNotice({queued: 4, skipped: 3})).toContain('4 queued · 3 skipped')
    expect(continuationNotice(undefined)).toContain('unavailable')
    const text = { type: 'textarea', value: 'Old', defaultValue: 'Old' }
    const fieldset = { querySelectorAll: () => [text] } as unknown as HTMLFieldSetElement
    expect(hasDraft(fieldset)).toBe(false)
    text.value = 'New'
    expect(hasDraft(fieldset)).toBe(true)
  })
})
