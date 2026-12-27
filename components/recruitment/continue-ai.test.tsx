import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseCommand } from '@/lib/recruitment/validation'
import type { Applicant, Desk } from '@/lib/recruitment/contract'
import { ApplicantDetail, Applicants, RecruitmentOverview } from './applicants'
import { askToContinue, attentionLabels, continuationNotice, ContinueAI, hasDraft, PauseRecruitmentAI, reviewLabel, reviewSummary, type AttentionGroup } from './continue-ai'

const person: Applicant = {
  id: '1', name: 'Sample applicant', channel: 'whatsapp', business: 'MBM', details: '', stage: 'new',
  slotId: null, owner: null, mine: false, lastAt: '2026-12-22T20:10:00Z', messages: [],
  replyState: 'review', aiReview: 'eligible', draft: null, reason: 'Check details', canReply: true, sendStatus: null,
}
const desk: Desk = {
  role: 'admin', revision: 1, activity: [], slots: [],
  settings: { mode: 'automatic', intake: 'open', rate: 75, collect: true, faq: true, invite: false, location: '', adIds: [] },
  applicants: [person, { ...person, id: '2', aiReview: 'delivery' }, { ...person, id: '3', replyState: 'queued' }],
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
afterEach(() => vi.unstubAllGlobals())

describe('Continue with AI', () => {
  it('only offers an admin the global pause control when AI is running', () => {
    const save = vi.fn(async () => true)
    const pause = (source: Desk) => renderToStaticMarkup(<PauseRecruitmentAI desk={source} save={save} />)
    expect(pause(desk)).toContain('Pause recruitment AI')
    expect(pause({ ...desk, role: 'storekeeper' })).toBe('')
    expect(pause({ ...desk, settings: { ...desk.settings, mode: 'paused' } })).toBe('')
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['admin', 'storekeeper'] as const)('shows the complete scope with explicit counts and single-applicant review for %s', role => {
    const source = { ...desk, role }
    const save = vi.fn(async () => true)
    const summary = renderToStaticMarkup(<RecruitmentOverview desk={source} save={save} filter="answered" onFilter={() => {}} />)
    const followUp = renderToStaticMarkup(<Applicants desk={source} save={save} open={() => {}} followUp />)
    for (const html of [summary, followUp]) {
      expect(text(html)).toContain('1 eligible for AI review Across all filters.')
      expect(text(html).includes('Continue with AI 1')).toBe(role === 'admin')
      expect(text(html)).toContain('1 chat needs a separate check')
      expect(text(html)).toContain('Check delivery 1')
      if (role === 'admin') expect(html).toContain('aria-describedby=')
      expect(html.includes('aria-label="Continue with AI for 1 eligible chat across all filters"')).toBe(role === 'admin')
      expect(html).not.toMatch(/<button[^>]*disabled[^>]*aria-describedby=/)
    }
    const detail = (a: Applicant) => renderToStaticMarkup(<ApplicantDetail desk={source} person={a} save={save} back={() => {}} />)
    expect(detail(person).includes('aria-label="Continue with AI for Sample applicant"')).toBe(role === 'admin')
    expect(detail(source.applicants[1])).toContain('Check the original chat')
    expect(detail(source.applicants[1])).not.toContain('Continue with AI')
    expect(detail(source.applicants[2])).toContain('Queued')
    expect(detail(source.applicants[2])).not.toContain('Continue with AI')
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['admin', 'storekeeper'] as const)('summarises automatic review in both lists without submitting or counting unrelated queued messages for %s', role => {
    const source: Desk = {
      ...desk, role, capacity: {queued: 9, used: 21, limit: 240},
      applicants: [...desk.applicants, { ...person, id: '4', aiReview: 'unclear' }],
      background: { enabled: true, lastScan: '2026-12-22T20:10:07Z', queued: 1, checked: 1 },
    }
    const save = vi.fn(async () => true)
    const overview = renderToStaticMarkup(<RecruitmentOverview desk={source} save={save} filter="queued" onFilter={() => {}} />)
    const followUp = renderToStaticMarkup(<Applicants desk={source} save={save} open={() => {}} followUp />)
    for (const html of [overview, followUp]) {
      const copy = text(html)
      expect(copy).toContain('Automatic review · On')
      expect(copy).toContain('Every minute, AI checks eligible chats after two minutes without a new message.')
      expect(copy).toContain('It checks the original Messenger or WhatsApp conversation before replying.')
      expect(copy).toContain('Eligible 1 Queued for review 1 Blocked 2')
      expect(copy).toMatch(/Last scan 23 Dec,? 00:10:07 · Mauritius/)
      expect(copy).toContain('AI review sent no reply in 1 chat.')
      expect(copy).toContain('Why chats are blocked')
      expect(copy).toContain('Lists update every minute while open. Use Refresh to check now.')
      expect(html.includes('aria-label="Continue now with AI for 1 eligible chat across all filters"')).toBe(role === 'admin')
      expect(html).toContain('aria-live="polite"')
    }
    const detail = renderToStaticMarkup(<ApplicantDetail desk={source} person={person} save={save} back={() => {}} />)
    expect(detail).not.toMatch(/Last scan|Automatic review ·|Queued for review/)
    expect(detail.includes('Continue with AI for Sample applicant')).toBe(role === 'admin')
    expect(save).not.toHaveBeenCalled()
  })

  it('breaks down the same blocked rows in both lists without changing who can receive a reply', () => {
    const checks: Partial<Applicant>[] = [
      {sourceCheck:'response'}, {sourceCheck:'receipt'}, {sourceCheck:'activity',aiReview:'protected'},
      {sourceCheck:'unverified'}, {reason:'A reply outside Recruitment needs checking in the original conversation.'},
      {sourceCheck:'reaction'}, {sourceCheck:'reaction',aiReview:'closed'},
      {sourceCheck:'response',aiReview:'delivery'}, {sourceCheck:'activity',sendStatus:'unknown'},
      {sourceCheck:'mixed'}, {sourceCheck:'text'}, {aiReview:undefined},
    ]
    const source: Desk = {
      ...desk, background: {enabled:true, lastScan:'', queued:1, checked:0},
      applicants: [person, desk.applicants[2], ...checks.map((patch,i):Applicant => ({
        ...person, id:'case-'+i, aiReview:'channel', ...patch,
      })), {...person, id:'done', replyState:'answered', sourceCheck:'response'}],
    }
    const result = reviewSummary(source.applicants, 'automatic')
    expect(result).toMatchObject({ids:['1'], total:1, blocked:12})
    // A protected or closed chat stays in that group even if the latest activity resembles a reply.
    expect(result.breakdown).toEqual({eligible:1, outside:4, delivery:2, reaction:1, protected:2, closed:1, context:1, unavailable:1})
    expect(result.counts.get('protected')).toBe(1)
    expect(result.counts.get('closed')).toBe(1)
    const save = vi.fn(async () => true)
    const overview = renderToStaticMarkup(<RecruitmentOverview desk={source} save={save} filter="answered" onFilter={() => {}} />)
    const followUp = renderToStaticMarkup(<Applicants desk={source} save={save} open={() => {}} followUp />)
    for (const html of [overview, followUp]) {
      expect(text(html)).toContain('Eligible 1 Queued for review 1 Blocked 12')
      expect(text(html)).toContain('Some blocked chats may already have a reply.')
      expect(text(html)).toContain('AI can continue 1 Activity outside Recruitment 4 More context needed 1 Reactions 1 Failed or uncertain sends 2 Protected or mixed chats 2 Reply window or stage 1 Status unavailable 1')
      expect(html).toContain('aria-label="Continue now with AI for 1 eligible chat across all filters"')
    }
    const detail = renderToStaticMarkup(<ContinueAI desk={source} person={source.applicants[7]} save={save} />)
    expect(text(detail)).toContain('Earlier questions may still need a reply.')
    expect(detail).not.toContain('Some blocked chats')
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['admin', 'storekeeper'] as const)('filters the exact attention total by one reason per chat for %s without changing the send scope', role => {
    const checks: Partial<Applicant>[] = [
      {aiReview:'eligible'}, {sourceCheck:'receipt'}, {sourceCheck:'response'}, {sourceCheck:'unverified'},
      {sourceCheck:'edit'}, {sourceCheck:'quoted'}, {sourceCheck:'media'}, {sourceCheck:'earlier'}, {sourceCheck:'removed'},
      {sourceCheck:'text'}, {sourceCheck:'reaction'}, {sendStatus:'failed', sourceCheck:'reaction'},
      {aiReview:'protected'}, {sourceCheck:'mixed'}, {aiReview:'closed'}, {aiReview:'closed',stage:'scheduled',slotId:'booked'},
      {aiReview:'paused'}, {replyState:undefined,aiReview:'eligible'}, {replyState:undefined,sendStatus:'unknown'},
      {replyState:'queued'}, {replyState:'answered'}, {replyState:'sending'}, {replyState:'finished'}, {replyState:'other'},
    ]
    const applicants = checks.map((patch,i):Applicant => ({
      ...person, id:'case-'+i, name:'Candidate-'+i, aiReview:'channel', ...patch,
    }))
    const source: Desk = { ...desk, role, applicants, background:{enabled:true, lastScan:'', queued:1, checked:0} }
    const expected: Record<AttentionGroup, number[]> = {
      eligible:[0], outside:[1,2,3], history:[4,5,6,7,8], context:[9], reaction:[10], delivery:[11,18],
      protected:[12,13], closed:[14], scheduled:[15], paused:[16], unavailable:[17],
    }
    const save = vi.fn(async () => true)
    const onAttention = vi.fn()
    const overview = renderToStaticMarkup(<RecruitmentOverview desk={source} filter="review" onFilter={() => {}}
      save={save} attention="history" onAttention={onAttention} />)
    expect(overview).toContain('aria-label="Needs attention, 19 applications"')
    expect(overview).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Message or attachment to verify <strong>5<\/strong>/)
    expect(reviewSummary(applicants, 'automatic').ids).toEqual(['case-0'])
    for (const group of Object.keys(expected) as AttentionGroup[]) {
      expect(text(overview)).toContain(attentionLabels[group] + ' ' + expected[group].length)
      for (const followUp of [true, false]) {
        const html = renderToStaticMarkup(<Applicants desk={source} filter="review" save={save} open={() => {}}
          followUp={followUp} attention={group} onAttention={onAttention} />)
        expect(html.match(/Candidate-\d+/g)).toEqual(expected[group].map(i => 'Candidate-'+i))
        expect(text(html)).toContain('Show all reasons')
        if (followUp) expect(html.includes('aria-label="Continue now with AI for 1 eligible chat across all filters"')).toBe(role === 'admin')
      }
    }
    const refreshed = renderToStaticMarkup(<Applicants desk={{...source, applicants:[person]}} save={save} open={() => {}}
      followUp attention="history" onAttention={onAttention} />)
    expect(text(refreshed)).toContain('Message or attachment to verify 0')
    expect(text(refreshed)).toContain('No matching applications.')
    expect(text(refreshed)).toContain('Show all reasons')
    expect(save).not.toHaveBeenCalled()
    expect(onAttention).not.toHaveBeenCalled()
  })

  it('omits the blocked breakdown when no chats are blocked', () => {
    const source: Desk = {...desk, applicants:[person], background:{enabled:true, lastScan:'', queued:0, checked:0}}
    const html = renderToStaticMarkup(<ContinueAI desk={source} save={async () => false} />)
    expect(text(html)).toContain('Eligible 1 Queued for review 0 Blocked 0')
    expect(html).not.toContain('Some blocked chats')
  })

  it('keeps a paused review and an unavailable scan explicit, with no automatic action', () => {
    const source: Desk = {
      ...desk, settings: { ...desk.settings, mode: 'paused' },
      background: { enabled: false, lastScan: '', queued: 0, checked: 0 },
    }
    const save = vi.fn(async () => true)
    const html = renderToStaticMarkup(<Applicants desk={source} save={save} open={() => {}} followUp />)
    expect(text(html)).toContain('Automatic review · Off')
    expect(text(html)).toContain('Last scan unavailable')
    expect(text(html)).toContain('Eligible 0 Queued for review 0 Blocked 2')
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-label="Continue now/)
    expect(html).not.toMatch(/Every minute|Invalid Date|no safe reply/)
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps blocked cases and legacy replies visible without inferring eligibility', () => {
    const blocked = ['delivery', 'channel', 'paused', 'closed', 'protected', 'unclear', undefined] as const
    const applicants = blocked.map((aiReview, i) => ({ ...person, id: String(i), aiReview }))
    const result = reviewSummary(applicants, 'automatic')
    expect(result.ids).toEqual([])
    expect(result.blocked).toBe(7)
    const html = renderToStaticMarkup(<Applicants desk={{...desk, applicants}} save={async () => false} open={() => {}} followUp />)
    for (const label of ['Check delivery', 'Check original chat', 'AI paused', 'Closed for AI review', 'Protected chat', 'Unclear enquiry', 'Status unavailable']) {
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

  it.each(['channel', 'unclear'] as const)('explains each original source check in the %s list and applicant detail', aiReview => {
    const labels = {
      edit: 'Edited answer', removed: 'Deleted message',
      media: 'Photo or voice note', quoted: 'Reply to an earlier message', earlier: 'Earlier message unresolved',
      unavailable: 'Content unavailable', reaction: 'Last event was a reaction', activity: 'Outside activity',
      receipt: 'Acknowledgement only', text: 'More context needed', unverified: 'Unverified reply',
      response: 'Possible answer', mixed: 'Possible customer issue',
    } satisfies Record<NonNullable<Applicant['sourceCheck']>, string>
    const applicants = (Object.keys(labels) as Array<keyof typeof labels>).map(sourceCheck => ({
      ...person, aiReview, sourceCheck, id: sourceCheck, reason: 'Check the original message and any attachments.',
    }))
    const source: Desk = {...desk, applicants, background: {enabled: true, lastScan: '', queued: 0, checked: 0}}
    const save = vi.fn(async () => true)
    const summary = text(renderToStaticMarkup(<ContinueAI desk={source} save={save} />))
    expect(summary).toContain('Why chats are blocked')
    expect(reviewSummary(applicants, 'automatic')).toMatchObject({ids: [], blocked: applicants.length})
    for (const applicant of applicants) {
      const expected = labels[applicant.sourceCheck]
      expect(summary).toContain(expected + ' 1')
      expect(reviewLabel(applicant, 'automatic')).toBe(expected)
      const detail = renderToStaticMarkup(<ContinueAI desk={source} person={applicant} save={save} />)
      expect(detail).toContain(expected)
      expect(detail).not.toContain('<button')
    }
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps delivery and access restrictions and completed review reasons ahead of text checks', () => {
    for (const aiReview of ['delivery', 'paused', 'closed', 'protected', 'eligible', undefined] as const) {
      const original = {...person, aiReview}
      expect(reviewLabel({...original, sourceCheck: 'media'}, 'automatic')).toBe(reviewLabel(original, 'automatic'))
    }
    expect(reviewLabel({...person, aiReview: 'channel', sourceCheck: 'new-source' as Applicant['sourceCheck']}, 'automatic')).toBe('Check original chat')
    for (const reason of ['Automatic review ended without a verified reply.', 'No reply sent. Check the original conversation before following up.']) {
      expect(reviewLabel({...person, reason, aiReview: 'channel', sourceCheck: 'text'}, 'automatic')).toBe('No verified reply')
    }
    for (const replyState of ['queued', 'sending', 'answered', 'finished', 'other'] as const) {
      expect(reviewLabel({...person, replyState, aiReview: 'unclear', sourceCheck: 'text'}, 'automatic')).toBeNull()
    }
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
