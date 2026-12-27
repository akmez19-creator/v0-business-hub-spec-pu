import { expect, it, vi } from 'vitest'
import { applicationReceipt } from './application'
import type { Slot } from './contract'
import { acceptedWindow, invitation, windowText } from './invitations'
import { visitAfterClarification, visitQuestion } from './visit-questions'

const monday: Slot = {
  id: 'monday', start: '2099-12-28T06:00:00Z', end: '2099-12-28T08:00:00Z',
  capacity: 1, booked: 3, paused: false, autoInvite: true,
}
const tuesday = { ...monday, id: 'tuesday', start: '2099-12-29T06:00:00Z', end: '2099-12-29T08:00:00Z' }
const place = 'Made By Moris Office, La Marie\nhttps://example.org/map'
const offer = applicationReceipt(false, 'en', monday, place)
const ask = (text: string) => visitQuestion(text, offer, [monday], place)

it.each([
  'Can I come on Tuesday at 10', 'Tuesday if possible?', 'Tomorrow sorry i cant but on Tuesday yes',
  'Tomorrow sorry i cant but on Tuesday yes\nTuesday if possible?',
  'Hello thanks for prompt response. Can it be till 13hrs?', 'No not possible on Monday..',
  'I am not free on Monday', 'No i cant this monday', 'No I can’t this Monday.',
  'Is it possible to puf it afternoon.. As from 1hr ill be free... I have an appointment at the dentist',
  'I can come to an interview after the 10th of January. Thank you',
  'Can I come on Monday at 9:59?', 'Can I come at 12?', 'Can I attend at 1pm?',
])('gives only the actual opening and no new consent target for %s', text => {
  const reply = ask(text)
  expect(reply).toContain(windowText(monday, 'en'))
  expect(reply).not.toMatch(/Tuesday|January|13hrs|dentist|confirmed|booked|Reply YES|notify|staff|team|contact you/i)
  expect(acceptedWindow(text, offer, [monday], place)).toBeNull()
  expect(acceptedWindow('yes', reply, [monday], place)).toBeNull()
})

it.each(['Le 30', 'Non, car j’ai un rendez vous', 'Non car j’ai un rendez-vous.'])('answers %s in French without accepting', text => {
  const reply = ask(text)
  expect(reply).toContain(windowText(monday, 'fr'))
  expect(reply).not.toMatch(/30|YES|OUI|confirmé|équipe/)
  expect(acceptedWindow('oui', reply, [monday], place)).toBeNull()
})

it('limits an online request to the offered venue and hours', () => {
  const reply = ask('Cannot attend. As I work. Any other way to conduct the interview. Can this be done online')
  expect(reply).toContain(place)
  expect(reply).toContain('in person')
  expect(reply).toContain(windowText(monday, 'en'))
  expect(acceptedWindow('yes', reply, [monday], place)).toBeNull()
})

it.each(['Can I come on Monday at 10?', 'Can I attend at 11:59?', 'Monday if possible?', 'Can it be till 12hrs?'])(
  'keeps the exact invitation available after a compatible question %s', text => {
    const answer = ask(text)
    expect(answer).toContain(invitation(monday, place, 'en'))
    expect(answer?.match(/Reply YES/g)).toHaveLength(1)
    expect(acceptedWindow(text, offer, [monday], place)).toBeNull()
    expect(acceptedWindow('yes', answer, [monday], place)?.slot).toBe(monday)
  })

it('uses the actual diary rather than assuming which day or time is available', () => {
  const next = applicationReceipt(true, 'en', tuesday, place)
  const answer = visitQuestion('Can I come on Tuesday at 10', next, [tuesday], place)
  expect(acceptedWindow('yes', answer, [tuesday], place)?.slot).toBe(tuesday)
  const refusal = visitQuestion('Tomorrow sorry i cant but on Tuesday yes\nTuesday if possible?', next, [tuesday], place)
  expect(acceptedWindow('yes', refusal, [tuesday], place)).toBeNull()
})

it.each([
  'Yes', 'No', 'yes I confirm', 'Cancel my visit', 'My order is late', 'Tuesday if possible?\nYes',
  'Tuesday if possible?\nMy delivery is missing', 'No I cant this monday. Refund me.',
  'Can I come on Tuesday at 10 if I get fuel money?', 'Can I come on Tuesday at 10\nBook me please',
  'Non, car j’ai un rendez vous. Annuler ma commande', 'Le 30 novembre pour ma commande',
  'Tomorrow sorry i cant but on Tuesday yes\nWednesday if possible?', 'Le 32', 'Le 23050000000',
  'Can I come on Monday at 10:99?', 'Can I come at 24hrs?', 'Can I come at 13pm?', 'Can I come at 10\nMy ID is 123',
  'Can this be done online if I pay?', 'Can you book my dentist?', 'I need different work hours.',
])('leaves ambiguity, consent, private details and customer issues alone: %s', text => {
  expect(ask(text)).toBeNull()
})

it('requires a matching sent invitation with exactly one open window more than an hour away', () => {
  const text = 'Tuesday if possible?'
  for (const previous of ['', 'We have a Monday interview', offer + ' Changed', offer.replace(/\n/g,' ')])
    expect(visitQuestion(text, previous, [monday], place)).toBeNull()
  for (const diary of [[], [monday, tuesday], [tuesday], [{...monday, paused:true}], [{...monday, autoInvite:false}],
    [{...monday, end:undefined}], [{...monday, start:'invalid'}], [{...monday, end:monday.start}]])
    expect(visitQuestion(text, offer, diary, place)).toBeNull()
  expect(visitQuestion(text, offer, [monday], 'Other venue')).toBeNull()
  expect(visitQuestion(text, offer, [monday], '  ')).toBeNull()
  expect(visitQuestion(text, offer, [monday,{...tuesday,paused:true}], place)).toContain(windowText(monday,'en'))
  const now = vi.spyOn(Date,'now').mockReturnValue(Date.parse(monday.start)-3600000)
  try {
    expect(ask(text)).toBeNull()
    now.mockReturnValue(Date.parse(monday.end!))
    expect(ask(text)).toBeNull()
  } finally {
    now.mockRestore()
  }
})

const english = 'Monday’s interview runs from 10 am to noon. There isn’t a 1.30 pm slot, so I haven’t booked anything. Would another day suit you better?'
const french = 'Merci de m’avoir prévenu. Je n’ai pas réservé de place lundi. C’est le seul créneau ouvert pour le moment. Quel autre jour vous conviendrait ?'

it.each([
  ['Can I come on Tuesday at 10', english, 'en'],
  ['Le 30', french, 'fr'],
] as const)('answers the exact date clarification %s without renewing consent', (text, previous, language) => {
  const prior = applicationReceipt(false, language, monday, place)
  const answer = visitAfterClarification(text, previous, prior, [monday], place)
  expect(answer).toContain(windowText(monday, language))
  expect(answer).not.toMatch(/yes|oui|confirm|Tuesday|staff|team|réservé|booked/i)
  for (const consent of ['yes','oui','wi'])
    expect(acceptedWindow(consent, answer, [monday], place)).toBeNull()
  for (const changed of ['', previous.slice(10), 'Edited. '+previous, previous+'?', previous === english ? french : english])
    expect(visitAfterClarification(text, changed, prior, [monday], place)).toBeNull()
  for (const changed of ['', prior + ' Edited', previous, prior.replace(/\n/g,' ')])
    expect(visitAfterClarification(text, previous, changed, [monday], place)).toBeNull()
  for (const changed of ['yes',text+'\nYes',text+' cancel my order',text+' if you offer fuel','Thank you. Will try to make it tomorrow'])
    expect(visitAfterClarification(changed, previous, prior, [monday], place)).toBeNull()
  expect(visitAfterClarification(text, previous, prior, [monday], 'Other venue')).toBeNull()
  expect(visitAfterClarification(text, previous, prior, [monday,tuesday], place)).toBeNull()
  for (const different of [tuesday,{...monday, start:'2099-12-28T06:30:00Z'},{...monday,end:'2099-12-28T09:00:00Z'}])
    expect(visitAfterClarification(text, previous, applicationReceipt(false,language,different,place), [different], place)).toBeNull()
})
