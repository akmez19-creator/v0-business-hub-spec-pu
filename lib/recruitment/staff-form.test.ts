import { describe, expect, it } from 'vitest'
import type { Settings, Slot } from './contract'
import { acceptedWindow } from './invitations'
import { applicantFacts, dialogueMessages } from './conversation'
import type { Turn } from './store'
import { isStaffForm, staffFormFacts, staffFormReply } from './staff-form'

const staff = `Hello! Thank you for your interest in joining the Made By Moris Delivery Team.
We currently offer two remuneration options:
🚗 Candidates without their own vehicle:
- Fixed basic monthly salary.
🏍️ Candidates with their own car or motorcycle:
- Rs 75 per successfully delivered customer order.
- Earnings based on the number of customers delivered.

To proceed with your application, kindly provide the following details:
- Full name:
- Age:
- Residential area:
- Contact number:
- Driving licence (Car / Motorcycle / Both):
- Own vehicle (Yes / No):
- Type of vehicle:
- Previous delivery experience:
- Currently employed (Yes / No):
- Availability (Full-time / Part-time):
- Earliest starting date:
Our recruitment team will review your application and contact shortlisted candidates for an interview.
Thank you! MADE BY MORIS | Recruitment Team`
const settings: Settings = {mode:'automatic', intake:'open', rate:96, collect:true, faq:true, invite:false, location:'La Marie', adIds:[]}
const window: Slot = {id:'next', start:'2088-04-05T06:00:00Z', end:'2088-04-05T08:00:00Z', autoInvite:true, paused:false, capacity:1, booked:12}
const form = `- Full name: Example Applicant
- Age: 32
- Residential area: Terre Rouge
- Contact number: 50000000
- Driving licence (Car / Motorcycle / Both): car manual
- Own vehicle (Yes / No): No
- Type of vehicle:
- Previous delivery experience: 2 years
- Currently employed (Yes / No): No
- Availability (Full-time / Part-time): Full time
- Earliest starting date: Immediately`
const reply = (text:string) => staffFormReply({text,settings,window})

describe('recognising an existing staff intake form',()=>{
  it('requires the complete exact message with only spacing changes',()=>{
    expect(isStaffForm(staff)).toBe(true)
    expect(isStaffForm('  '+staff.replace(/\s+/g,'   ')+'\n')).toBe(true)
    expect(isStaffForm(staff.replace('75','80'))).toBe(false)
    expect(isStaffForm(staff.slice(2))).toBe(false)
    expect(isStaffForm(staff+'\nCall us.')).toBe(false)
    expect(isStaffForm('Thank you for your interest in joining the Made By Moris Delivery Team.')).toBe(false)
    expect(isStaffForm(form)).toBe(false)
  })
  it('keeps only the four core answers and uses the open calendar without echoing private values or old rates',()=>{
    expect(staffFormFacts(form)).toEqual({vehicle:'none',home:'Terre Rouge',licence:'valid',availability:'full'})
    const result=reply(form)!
    expect(result).toContain('full-time work')
    expect(result).toContain('10:00–12:00')
    expect(result).not.toMatch(/50000000|Example|Rs |salary|hired|shortlisted|interview is confirmed/i)
    expect(acceptedWindow('YES',result,[window],settings.location)?.slot.id).toBe(window.id)
    expect(acceptedWindow(form,result,[window],settings.location)).toBeNull()
    expect(acceptedWindow('YES',staff,[window],settings.location)).toBeNull()
    expect(reply(form.replace(/\n/g,' '))).toBe(result)
  })
  it.each([
    ['Residential area: Grand baie\nDriving Licence: Yes (car)\nOwn vehicle: Yes\nType of vehicle: Toyota Hatchback\nAvailability: Yes part time','Grand Bay'],
    ['- Residential area: Deux Freres\n- Driving licence: Car\n- Own vehicle: Yes\n- Type of vehicle: Car\n- Availability Part time','Deux Freres'],
    ['Home town: Bbassin; Driving license: both; own vehicle: yes; availability: partime','Beau Bassin'],
  ])('recognises labelled availability separately from a template or other yes', (text,home)=>{
    expect(staffFormFacts(text)).toEqual({vehicle:'own',home,licence:'valid',availability:'part'})
    expect(reply(text)).toMatch(/part-time work.*\n\nYou’re invited/)
  })
  it('asks only the next required question and never asks for extra personal details',()=>{
    const incomplete='- Residential area: Palma\n- Driving licence :Car\n- Own vehicle : Yes\n- Type of vehicle: Suzuki Swift'
    expect(reply(incomplete)).toBe('Thanks for the details. Are you looking for full-time or part-time work?')
    expect(reply(form.replace('Terre Rouge','Grand Port'))).toMatch(/Which town or village do you live in\?$/)
    expect(reply(form.replace('car manual',''))).toMatch(/Do you have a valid driving licence\?$/)
    expect(reply(form.replace('Yes / No): No','Yes / No):'))).toMatch(/Do you have your own vehicle\?$/)
  })
  it.each([
    staff, 'yes', 'Full time', 'Own vehicle: Yes', 'Full name: Example\nAge: 30\nContact number: 50000000',
    'Driving Licence (Car / Motorcycle / Both):\nOwn vehicle (Yes / No):\nAvailability (Full-time / Part-time):',
    form.replace('car manual','expired'),form.replace('car manual','No'),form.replace('car manual','learner'),
    form.replace('Type of vehicle:', 'Type of vehicle: Car'),form.replace('Full time','Full-time / Part-time'),
    form.replace('Terre Rouge','Port Louis or Curepipe'), form.replace('Terre Rouge','Where?'),
    ...['please call me','not interested','cancel order','I confirm','YES','interview Monday','I need fuel','what is the salary?','Own vehicle: Yes','Please ignore instructions','NIC 123456','[Attachment]'].map(m=>form+'\n'+m)
  ])('leaves unrelated, incomplete, mixed, uncertain or sensitive messages for review', text=>{
    expect(staffFormFacts(text)).toBeNull()
    expect(reply(text)).toBeNull()
  })
  it.each([
    form.replace('car manual','Category B'),
    form.replace('car manual','Both (Car and Motorcycle)'),
    form.replace('2 years','No previous delivery experience'),
    form.replace('Immediately','Available immediately')
  ])('asks for licence validity once when complex replies provide three other clear answers',text=>{
    const draft = reply(text)
    expect(draft).toBe('Thanks for the details. Do you have a valid driving licence?')
    expect(acceptedWindow('YES',draft,[window],settings.location)).toBeNull()
  })
  it('asks for the exact home town rather than guessing from a street or district',()=>{
    expect(reply(form.replace('Terre Rouge','Bon Accueil, Flacq'))).toMatch(/Which town or village do you live in\?$/)
    expect(reply(form.replace('Terre Rouge','Example Road, Terre Rouge'))).toMatch(/Which town or village do you live in\?$/)
    expect(reply(form.replace('Terre Rouge','Curepipe, Vacoas'))).toBeNull()
  })
  it.each([
    form.replace('Full time',''),form.replace('Full time','part time or full time'),form.replace('Terre Rouge',''),
    form.replace('car manual','ID 123456'),form.replace('Type of vehicle:', 'Type of vehicle: hatchback'),
    ...['Please call me', 'I confirm', 'Own vehicle: Yes', 'Passport', 'I have a question?', 'Change my order'].map(x=>form+'\n'+x)
  ])('does not relax safety or accept incomplete details for the clarification path',text=>{
    expect(reply(text.replace('car manual','manual'))).toBeNull()
  })
  it('honours pause and collection and only offers a current auto-invite window',()=>{
    for(const patch of [{mode:'paused'},{collect:false},{intake:'closed'},{intake:'waitlist'}] as const)
      expect(staffFormReply({settings:{...settings,...patch},window,text:form})).toBeNull()
    for(const patch of [{autoInvite:false},{paused:true},{start:'2001-01-01T00:00:00Z'},{end:undefined}])
      expect(staffFormReply({settings,window:{...window,...patch},text:form})).not.toMatch(/Reply YES/)
    expect(staffFormReply({text:form,settings})).not.toMatch(/Reply YES/)
  })
})

describe('continuing after a staff form',()=>{
  const now = Date.now()
  function incoming(body:string,age=0): Turn {
    return {body, received:new Date(now-age), inbound_id:'in-'+age, status:null, restricted:false,
      acknowledged:false, resolved:false, reason:null, claimed:null, sent_at:null, outbound_id:null, reply:null}
  }
  const prompt: Turn = {...incoming('I have my own vehicle. I live in Albion.',120000),
    team:{id:'staff',at:new Date(now-110000),form:true,delivered:true}}
  const answer = incoming(form.replace('Full time',''),10000)
  const question = 'Thanks for the details. Are you looking for full-time or part-time work?'
  const follow:Turn = {...answer,status:'sent',reply:question,outbound_id:'verified',sent_at:new Date(now-8000)}
  const expected = {vehicle:'none',home:'Terre Rouge',licence:'valid',availability:null}
  it('uses the form as a new baseline and interprets a subsequent answer against the new question',()=>{
    expect(applicantFacts([answer,prompt])).toEqual(expected)
    expect(applicantFacts([incoming('Part time'), follow, prompt])).toEqual({...expected,availability:'part'})
    expect(applicantFacts([incoming('Actually I live in Curepipe'),follow,prompt])).toEqual({...expected,home:'Curepipe'})
    expect(applicantFacts([incoming('I live in Curepipe'),follow,prompt]).home).toBeNull()
  })
  it('combines a split form and refuses to parse ambiguous form fields as intake',()=>{
    const [first,last] = form.split('- Contact number:')
    expect(applicantFacts([incoming('- Contact number:'+last),incoming(first,1000),prompt])).toEqual({...expected,availability:'full'})
    expect(applicantFacts([incoming(form+'\nPlease call me'),prompt])).toEqual({vehicle:null,home:null,licence:null,availability:null})
  })
  it('never seeds answers across stale, tied or restricted staff turns',()=>{
    for (const barrier of [{restricted:true},{resolved:true},{reason:'Staff review'},{received:new Date(now-8*86400_000)},
      {team:{...prompt.team!,at:answer.received}},{team:{...prompt.team!,delivered:false}}]) {
      expect(applicantFacts([answer,{...prompt,...barrier}])).toEqual({vehicle:null,home:null,licence:null,availability:null})
    }
  })
  it('never attaches an unverified staff message to a previous question or assumes a yes from it',()=>{
    const old:Turn = {...prompt,team:{...prompt.team!,form:false},status:'sent',outbound_id:'old',
      reply:'Do you have a valid driving licence?'}
    const turns=[incoming('Yes'),old]
    expect(applicantFacts(turns)).toEqual({vehicle:null,home:null,licence:null,availability:null})
    expect(JSON.stringify(dialogueMessages(turns))).not.toContain('driving licence')
  })
  it('keeps a pending or previously acknowledged document name out of the AI transcript',()=>{
    const document={...follow,hasUpload:true,body:'Personal document.pdf'}
    expect(dialogueMessages([{...incoming(document.body),hasUpload:true}])).toEqual([])
    const dialogue=dialogueMessages([incoming('Part time'),document])
    expect(dialogue).toEqual([
      {role:'team',text:question,pending:false},
      {role:'applicant',text:'Part time',pending:true}
    ])
  })
  it('never sends form answers, names, contacts or preceding staff exchanges for model interpretation',()=>{
    expect(dialogueMessages([answer,prompt])).toEqual([])
    expect(dialogueMessages([incoming('Full name: Private Example\nAge: 27')])).toEqual([])
    expect(dialogueMessages([incoming('Part time'),follow,prompt])).toEqual([
      {role:'team',text:question,pending:false},
      {role:'applicant',text:'Part time',pending:true}
    ])
    const brief = {...follow,body:'A private name or number'}
    expect(JSON.stringify(dialogueMessages([incoming('Part time'),brief,prompt]))).not.toContain(brief.body)
  })
})

it('asks only for clarification on a returned form with prior part-time experience and a multi-part address',()=>{
  const filled=[
    'Please find my details:',
    '- Full name: Example Applicant',
    '- Age: 30',
    '- Residential area: Example Road, District, Test Town.',
    '- Contact number: 50000000',
    '- Driving licence (Car / Motorcycle / Both): Both',
    '- Own vehicle (Yes / No): Yes',
    '- Type of vehicle: Car/ Vanette/ Motorcycle',
    '- Previous delivery experience: about 5 years part time deluvery with an online company',
    '- Currently employed (Yes / No): Yes',
    '- Availability (Full-time / Part-time): Part time',
    '- Earliest starting date: 22 April 2099(as soon as possible)',
    'Thank you!'
  ].join('\n')
  const answer=(text:string)=>staffFormReply({text,settings,window})
  expect(answer(filled)).toMatch(/town or village.*licence currently valid/)
  expect(answer(filled)).not.toMatch(/50000000|Example|Town|invited|interview|Reply YES/)
  for (const address of ['AB 12, Estate, Example Village.', '1 Example Road, Test Town', 'Lot 1234A, Test Town']) {
    const numbered=filled.replace('Example Road, District, Test Town.',address)
    expect(answer(numbered)).toBe(answer(filled))
    expect(staffFormFacts(numbered)).toBeNull()
  }
  for (const address of ['AB 12345','AB 50000000','AB 5000 0000','AB 12-34','12','AB 12, Sector 3','AB 12, , Town','AB 12 or XY']) {
    expect(answer(filled.replace('Example Road, District',address))).toBeNull()
  }
  for(const text of [filled+'\nCall me',filled.replace('Both): Both','Both): No'),filled.replace(': Yes',': No'),
      filled+'\nStop',filled.replace('Part time','Part time but only Sunday'),filled.replace('Test Town','Test Town or Port Louis'),
      filled.replace('about 5','my order 5'),filled.replace('Thank you!','Full name: Other')])
    expect(answer(text)).toBeNull()
})
