import { jsPDF } from 'jspdf'
import type { Slot } from './contract'

type InterviewPrint = {
  slot: Slot
  location: string
  rate: number
  people: {
    name: string
    phone: string
    home: string
    vehicle: string
    licence: string
    availability: string
    regions: string[]
  }[]
  kind: 'forms' | 'attendance'
}

const ink = '#172E32'
const teal = '#116254'
const muted = '#485E61'
const rule = '#8B9D9C'
const timeZone = 'Indian/Mauritius'
const date = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const number = (index: number) => String(index + 1).padStart(3, '0')
const regions = [
  ['North', 'Grand Baie'],
  ['Centre', 'Curepipe'],
  ['West', 'Bambous'],
  ['South', 'Souillac'],
  ['East', 'Flacq'],
]

// Built-in Helvetica cannot render arbitrary Unicode. Leave an unprintable
// name for the interviewer to write in by its matching attendance number.
function printable(value: string) {
  return value.normalize('NFKC').replace(/[‘’]/g, "'").replace(/[–—]/g, '-')
    .replace(/œ/g, 'oe').replace(/Œ/g, 'OE').replace(/[^\x20-\x7e\xc0-\xff]/gu, ' ')
    .replace(/\s+/g, ' ').trim()
}

function applicantName(name: string) {
  // Ingest sometimes uses the last four digits of a contact as its label.
  const value = printable(name)
  if (/^applicant[\s-]*\d+$/i.test(value) || /(?:\d[\s()+.-]*){7}/.test(value) ||
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(value)) return ''
  return /\p{L}/u.test(value) ? value : ''
}

function appointment(slot: Slot) {
  const start = new Date(slot.start)
  const end = slot.end ? new Date(slot.end) : null
  const nextDate = end && date.format(end) !== date.format(start) ? date.format(end) + '  ' : ''
  return date.format(start) + '   /   ' + time.format(start) + (end ? ' - ' + nextDate + time.format(end) : '')
}

// The questionnaire is for handwriting. Keep the roster's phone number
// separate and never carry details from an applicant's chat onto the form.
export function interviewPdf({ slot, location, rate, people, kind }: InterviewPrint): Uint8Array {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', precision: 3 })
  const forms = kind === 'forms'
  const title = forms ? 'Delivery contractor interview' : 'Interview attendance'
  const perPage = forms ? 1 : 30
  const pages = Math.max(1, Math.ceil(people.length / perPage))
  const when = appointment(slot)
  const venue = printable(location.replace(/https?:\/\/\S+/gi, ''))
  doc.setProperties({ title, author: 'Made By Moris' })

  function text(value: string, x: number, y: number, size = 9.5, bold = false, color = ink, width?: number) {
    if (!value) return
    doc.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size).setTextColor(color)
    if (width && doc.getTextWidth(value) > width) {
      doc.setFontSize(Math.max(8, size * width / doc.getTextWidth(value)))
      if (doc.getTextWidth(value) > width) {
        let end = Math.min(value.length, 200)
        while (end && doc.getTextWidth(value.slice(0, end) + '...') > width) end--
        value = value.slice(0, end) + '...'
      }
    }
    doc.text(value, x, y)
  }
  function line(y: number, x = 13, end = 197, color = rule) {
    doc.setLineWidth(0.18).setDrawColor(color).line(x, y, end, y)
  }
  function field(label: string, x: number, y: number, end: number) {
    text(label, x, y)
    line(y + 0.6, x + doc.getTextWidth(label) + 2, end)
  }
  function tick(label: string, x: number, y: number) {
    doc.setDrawColor(muted).setLineWidth(0.26).rect(x, y - 2.9, 3.3, 3.3)
    text(label, x + 5, y)
  }
  function section(n: string, label: string, y: number) {
    doc.setFillColor('#EAF1EF').rect(13, y - 5.1, 184, 7.4, 'F')
    text(n, 15.5, y, 9, true, teal)
    text(label, 24, y, 10, true)
  }
  function header(page: number) {
    text('MADE BY MORIS     /     RECRUITMENT', 13, 13.5, 8.5, true, teal)
    text(title, 13, 22, 20, true)
    text(forms ? 'ROSTER NO.' : 'PAGE', 166, 13.5, 8, true, muted)
    text(forms ? number(page) : String(page + 1) + ' / ' + pages, 166, 22, 18, true, teal, 31)
    line(25, 13, 197, teal)
    text(when, 13, 31, 11, true, ink, 147)
    text('Mauritius time', 168, 31, 9, false, muted)
    if (venue) text(venue, 13, 36.5, 9.5, false, muted, 184)
    else field('Venue', 13, 36.5, 197)
    line(281, 13, 197, teal)
    text('Private   /   Recruitment records', 13, 286, 8.5, true, teal)
    text(forms ? 'Interview only. No offer of work is made.' : 'Use the roster number to match each interview form.', 110, 286, 8.5, false, muted)
  }
  function form(name: string) {
    text('Applicant', 13, 46, 10, true)
    text(name, 33, 46, 12, true, ink, 95)
    line(47, 33, 129)
    field('Interviewer', 134, 46, 197)
    field('Phone', 13, 55, 89)
    field('Home town or village', 95, 55, 197)

    section('01', 'Documents and transport', 65)
    text('Please tick what the applicant brought. Leave document numbers off this sheet.', 13, 73, 9, false, muted)
    tick('National ID photocopy', 13, 80)
    tick('Certificate of Character (morality)', 70, 80)
    tick('BRN certificate, if available', 150, 80)
    text('If no BRN, willing to apply?', 13, 88)
    tick('Yes', 58, 88)
    tick('No', 73, 88)
    text('Valid driving licence?', 95, 88)
    tick('Yes', 131, 88)
    tick('No', 146, 88)
    field('Class', 161, 88, 197)
    text('Own vehicle?', 13, 96)
    tick('Yes', 37, 96)
    tick('No', 52, 96)
    field('Type', 69, 96, 127)
    text('Insured?', 134, 96)
    tick('Yes', 152, 96)
    tick('No', 168, 96)

    section('02', 'Availability and preferred work regions', 106)
    tick('Full-time', 13, 114)
    tick('Part-time', 44, 114)
    field('Earliest start date', 83, 114, 197)
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    const cell = 22
    doc.setFillColor('#F3F6F5').rect(13, 117, 184, 7, 'F')
    text('Available', 15, 121.8, 9, true)
    days.forEach((day, i) => tick(day, 46 + i * cell, 121.8))
    for (const y of [117, 124, 131.5, 139]) line(y)
    for (const x of [13, ...days.map((_, i) => 43 + i * cell), 197]) {
      doc.setDrawColor(rule).setLineWidth(0.16).line(x, 117, x, 139)
    }
    text('From', 15, 129, 9)
    text('Until', 15, 136.5, 9)
    field('Hours per week', 13, 146, 78)
    tick('Fixed schedule', 85, 146)
    tick('Rotating schedule', 126, 146)
    text('Where can you deliver? Tick all that apply. Towns are examples.', 13, 152, 9, false, muted)
    regions.forEach(([area, town], i) => {
      tick(area, 13 + i * 38, 159)
      text(town, 18 + i * 38, 164, 8.5, false, muted)
    })
    field('Preferred towns or travel limits', 13, 171, 197)

    section('03', 'Experience and day-to-day work', 180)
    field('Previous delivery work or related experience', 13, 188, 197)
    text('Can you use these on your phone?', 13, 196)
    tick('WhatsApp', 72, 196)
    tick('Maps and navigation', 105, 196)
    tick('Need help', 155, 196)
    text('A customer refuses a cash-on-delivery parcel. What would you record and return?', 13, 203, 9.5, true)
    line(211)
    line(219)

    section('04', 'Interviewer notes and outcome', 228)
    if (Number.isInteger(rate) && rate > 0 && rate <= 9999) {
      tick('Discussed Rs ' + rate + ' per successful customer delivery using the applicant\'s own vehicle.', 13, 236)
    }
    line(244)
    line(253)
    field('Outcome or next step', 13, 263, 197)
    field('Follow-up date', 13, 273, 92)
    field('Interviewer signature', 99, 273, 197)
  }
  function attendance(offset: number) {
    text('Tick each arrival and record the time. Keep this sheet with the interviewer.', 13, 44, 9, false, muted)
    text(String(people.length) + ' on roster', 166, 44, 9, true, teal, 31)
    const x = [13, 28, 104, 140, 160, 179, 197]
    const top = 48
    const rowHeight = 7.35
    doc.setFillColor('#EAF1EF').rect(13, top, 184, 8, 'F')
    const headers = ['No.', 'Applicant', 'Phone', 'Present', 'Time', 'Initials']
    headers.forEach((label, i) => text(label, x[i] + 2, top + 5.4, 9, true))
    line(top + 8, 13, 197, teal)
    for (let row = 0; row < perPage; row++) {
      const person = people[offset + row]
      const y = top + 8 + row * rowHeight
      if (person) {
        text(number(offset + row), x[0] + 2, y + 5, 9, true, teal, 11)
        text(applicantName(person.name), x[1] + 2, y + 5, 9.5, false, ink, 72)
        const phone = person.phone.trim()
        if (/^\+?[\d ()-]{7,19}$/.test(phone)) text(phone, x[2] + 2, y + 5, 9, false, ink, 32)
        tick('', x[3] + 8, y + 5)
      }
      line(y + rowHeight)
    }
    for (const col of x) doc.setDrawColor(rule).setLineWidth(0.16).line(col, top + 8, col, top + 8 + perPage * rowHeight)
  }

  for (let page = 0; page < pages; page++) {
    if (page) doc.addPage()
    header(page)
    if (forms) form(applicantName(people[page]?.name ?? ''))
    else attendance(page * perPage)
  }
  return new Uint8Array(doc.output('arraybuffer'))
}
