import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Desk, Slot } from '@/lib/recruitment/contract'
import { interviewProposal, Interviews } from './panel'

const desk: Desk = {
  role: 'admin', revision: 9, applicants: [], activity: [], slots: [],
  settings: { mode: 'automatic', intake: 'open', collect: true, invite: false, rate: 75, faq: true, adIds: [], location: 'La Marie' },
}
const query = '?interviewDay=2099-12-29&from=14:00&until=16:00'
const windowTime = { start: '2099-12-29T10:00:00.000Z', end: '2099-12-29T12:00:00.000Z' }
const slot: Slot = { id: 'example', capacity: 1, booked: 0, paused: false, ...windowTime }
function render(source: Desk) {
  const save = vi.fn(async () => true)
  const html = renderToStaticMarkup(<Interviews desk={source} open={() => {}} save={save} proposal={interviewProposal(desk,query)} />)
  expect(save).not.toHaveBeenCalled()
  return html
}

describe('Admin interview proposal links', () => {
  it('previews a future Mauritius window without saving, with an explicit invitation button', () => {
    expect(interviewProposal(desk,query)).toEqual({ day:'2099-12-29', from:'14:00', until:'16:00', ...windowTime })
    expect(interviewProposal(desk,query.replaceAll(':','%3A'))).toEqual(interviewProposal(desk,query))
    const html = render(desk)
    expect(html).toMatch(/<details open=""><summary>Add open interview window/)
    for (const text of ['value="2099-12-29"', 'value="14:00"', 'value="16:00"', '14:00–16:00 · Mauritius',
      'La Marie', 'Add window with automatic invitations', 'Add interview slot', 'book on explicit agreement']) expect(html).toContain(text)
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/)
  })
  it('leaves the usual form available without preselecting automatic invitations for other roles or settings', () => {
    const sources: Desk[] = [
      {...desk,role:'storekeeper'},
      {...desk,settings:{...desk.settings,mode:'drafts'}}, {...desk,settings:{...desk.settings,mode:'paused'}},
      {...desk,settings:{...desk.settings,location:' '}}, {...desk,settings:{...desk.settings,collect:false}},
      {...desk,settings:{...desk.settings,intake:'waitlist'}}, {...desk,settings:{...desk.settings,intake:'closed'}},
    ]
    for (const source of sources) {
      expect(interviewProposal(source,query)).toBeUndefined()
      const html = render(source)
      expect(html).toContain('Add open interview window')
      expect(html).not.toMatch(/details open=|checked=|Suggested time|value="14:00"/)
      if (source.role !== 'admin') expect(html).not.toContain('autoInvite')
    }
  })
  it('rejects ambiguous, invalid, past and reversed times', () => {
    for (const params of ['', query+'&from=12:00', query+'&interviewDay=2099-12-28', query.replace('12-29','02-29'),
      query.replace('14:00','14:60'), query.replace('16:00','24:00'), query.replace('16:00','14:00'),
      query.replace('14:00','19:00'), query.replace('until','to')]) expect(interviewProposal(desk,params)).toBeUndefined()
    expect(interviewProposal(desk,query,Date.parse(windowTime.start))).toBeUndefined()
  })
  it('flags duplicates and overlapping times, including paused windows, and allows adjacent slots', () => {
    for (const item of [slot, {...slot,paused:true}, {...slot,start:'2099-12-29T09:30:00Z'}, {...slot,start:'2099-12-29T11:00:00Z',end:undefined}]) {
      const html = render({...desk,slots:[item]})
      expect(html).toContain('An interview already exists')
      expect(html).not.toMatch(/details open=|checked=|Suggested time/)
    }
    const before = {...slot, start:'2099-12-29T09:00:00Z', end:slot.start}
    const after = {...slot, id:'other', start:windowTime.end, end:undefined}
    expect(render({...desk,slots:[before,after]})).toContain('Suggested time')
  })
})
