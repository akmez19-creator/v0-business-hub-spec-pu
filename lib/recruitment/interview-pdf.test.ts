import { describe, expect, it } from 'vitest'
import { interviewPdf } from './interview-pdf'

const slot = { id: 'private-slot-id', start: '2026-12-28T06:00:00Z', end: '2026-12-28T08:00:00Z',
  capacity: 1, paused: false, booked: 31 }
const input = { slot, location: 'Made By Moris Office, La Marie https://maps.example/test', rate: 75 }
const person = { name: 'Anaïs Smith', phone: '+230 5000 0000', home: 'Hidden home', vehicle: 'Hidden vehicle',
  licence: 'Hidden licence', availability: 'Hidden hours', regions: ['Hidden north', 'Hidden east'] }

// Inspect only the generated, uncompressed page content. No remote renderer.
function pages(options: Parameters<typeof interviewPdf>[0]) {
  const bytes = interviewPdf(options)
  const raw = Buffer.from(bytes).toString('latin1')
  expect(raw).toMatch(/^%PDF-/)
  expect(raw).not.toMatch(/private-slot-id|Hidden |https:\/\/maps|\/JavaScript/)
  const streams = Array.from(raw.matchAll(/\nstream\n([\s\S]*?)\nendstream/g), match => match[1])
  expect(raw.match(/\/MediaBox \[0 0 595\.28 841\.89\]/g)).toHaveLength(streams.length)
  return streams
}

describe('Interview printouts', () => {
  it('prints one blank questionnaire per name with a Mauritius appointment and configured rate', () => {
    const sheets = pages({ ...input, rate: 92, kind: 'forms', people: [person, { ...person, name: 'Zoe' }] })
    expect(sheets).toHaveLength(2)
    expect(sheets[0]).toContain('(001)')
    expect(sheets[0]).toContain('(Anaïs Smith)')
    expect(sheets[0]).not.toContain('Zoe')
    expect(sheets[1]).toContain('(002)')
    expect(sheets[1]).toContain('(Zoe)')
    for (const sheet of sheets) {
      expect(sheet).not.toContain(person.phone)
      for (const prompt of ['Monday, 28 December 2026', '10:00 - 12:00', 'Made By Moris Office, La Marie',
        'photocopy', 'morality', 'BRN', 'willing to apply', 'driving licence', 'Insured?', 'Full-time', 'Part-time',
        'Earliest start date', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'From', 'Until', 'Hours per week', 'Fixed schedule', 'Rotating schedule',
        'North', 'Centre', 'West', 'South', 'East', 'Tick all that apply', 'WhatsApp', 'navigation',
        'cash-on-delivery', 'return?', 'Rs 92 per successful customer delivery', 'own vehicle', 'Outcome'])
        expect(sheet).toContain(prompt)
    }
  })
  it('matches sequence numbers across page breaks and limits the roster to 30 names per sheet', () => {
    const people = Array.from({ length: 31 }, (_, n) => ({ ...person, name: 'Person ' + (n + 1), phone: n ? '' : person.phone }))
    const attendance = pages({ ...input, kind: 'attendance', people })
    expect(attendance).toHaveLength(2)
    expect(attendance[0]).toContain('(030)')
    expect(attendance[0]).toContain('(Person 30)')
    expect(attendance[0]).not.toContain('(Person 31)')
    expect(attendance[0]).toContain(person.phone)
    expect(attendance[1]).not.toContain(person.phone)
    expect(attendance[1]).toContain('(031)')
    expect(attendance[1]).toContain('(Person 31)')
    expect(pages({ ...input, kind: 'attendance', people: people.slice(0, 30) })).toHaveLength(1)
    const forms = pages({ ...input, kind: 'forms', people })
    expect(forms).toHaveLength(31)
    expect(forms[30]).toContain('(031)')
    expect(forms[30]).toContain('(Person 31)')
  })
  it('leaves write-in space for walk-ins and unsupported names without copying contact labels', () => {
    const names = ['', '👋🏽', '李明', 'Applicant · 1578', '23050123456', 'Élodie\nD’Argent🍃', 'A'.repeat(400)]
    const sheets = pages({ ...input, kind: 'forms', people: names.map(name => ({ ...person, name })) })
    expect(sheets).toHaveLength(names.length)
    for (const sheet of sheets) {
      expect(sheet).not.toMatch(/1578|23050123456|\x00|�/)
      expect(sheet).toContain('(Applicant)')
    }
    expect(sheets[5]).toContain("Élodie D'Argent")
    expect(sheets[6]).toMatch(/\(A+\.\.\.\)/)
  })
  it('uses the local day even for a single timed appointment on a different UTC date', () => {
    const [sheet] = pages({ ...input, slot: { ...slot, start: '2026-12-27T23:45:00Z', end: undefined },
      kind: 'forms', people: [{ ...person, name: '' }], rate: 0, location: '' })
    expect(sheet).toContain('Monday, 28 December 2026')
    expect(sheet).toContain('03:45')
    expect(sheet).not.toContain('Rs 0')
  })
})
