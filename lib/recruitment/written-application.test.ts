import { describe, expect, it } from 'vitest'
import { writtenApplication } from './written-application'

const copied=`Full name: Example Applicant
Age: 30 years old
Residential area: Rose Belle
Contact number: 50000000 / 50000001 / 50000002
Driving license: Car, Taxi, motorcycle(learner), Goods vehicle and bus(learner)
Type of vehicle: Large family car Example
Previous delivery experience: Example Freelance driver (parcels), Example (Delivery and installation of solar water heaters)
Employment status: unemployed but working as a freelancer
Availability: Both full time and part time
Earliest starting date: 4th of January 2027`
const summary={home:'Rose Belle',vehicle:null,licence:null,availability:'both'}
describe('displaying written application answers',()=>{
  it('keeps home and flexible work preferences without inferring ownership or a valid licence',()=>{
    expect(writtenApplication(copied)).toEqual(summary)
    expect(writtenApplication(copied.replace(/\n/g,'\r\n• '))).toEqual(summary)
  })
  it('recognises an application resent from another channel without treating the note as consent',()=>{
    const cover='Hi! I already applied on WhatsApp. Resending it via Messenger as well.'
    expect(writtenApplication(cover+'\n'+copied)).toEqual(summary)
    for (const extra of [' Do not contact me.',' Can you call me?',' My order arrived.',' I accept.']) {
      expect(writtenApplication(cover+extra+'\n'+copied)).toBeNull()
    }
  })
  it('reads only the labelled choices in the existing template',()=>{
    const form=`- Residential area: Terre Rouge
- Driving licence (Car / Motorcycle / Both): Both
- Own vehicle (Yes / No): No
- Type of vehicle:
- Previous delivery experience: 2 years
- Currently employed (Yes / No): No
- Availability (Full-time / Part-time): Full-time
- Earliest starting date: Immediately`
    expect(writtenApplication(form)).toEqual({home:'Terre Rouge',licence:null,vehicle:'none',availability:'full'})
    expect(writtenApplication(form.replace(/:.*$/gm,':'))).toBeNull()
    expect(writtenApplication(form.replace('No): No','No):').replace(': Full-time',': Full-time / Part-time')))
      .toEqual({home:'Terre Rouge',licence:null,vehicle:null,availability:null})
  })
  it('requires explicit ownership and validity and does not keep personal fields',()=>{
    expect(writtenApplication('Home town: Bbassin; Own vehicle: yes; Driving licence: valid; Availability: Part time'))
      .toEqual({home:'Beau Bassin',vehicle:'own',licence:'valid',availability:'part'})
    expect(writtenApplication('Valid driving licence: No\nOwn car: No')).toEqual({home:null,vehicle:'none',licence:'invalid',availability:null})
    expect(writtenApplication('Availability: part-time\nType of vehicle: Van')).toEqual({...summary,home:null,availability:'part'})
  })
  it.each(['car','both','yes','car manual','learner','Valid car, motorcycle (learner)','Class B','Car / Motorcycle / Both'])('does not use a licence class or ambiguous answer as validity · %#',answer=>{
    expect(writtenApplication('Locality: Rose Belle\nDriving Licence: '+answer+'\nOwn vehicle: Car'))
      .toEqual({...summary,availability:null})
  })
  it('never derives a residence from experience, a work area or an unknown town',()=>{
    expect(writtenApplication('Residential area: Unknown Place\nPrevious delivery experience: Rose Belle full time\nAvailability: Part time'))
      .toEqual({...summary,home:null,availability:'part'})
    expect(writtenApplication('Preferred work area: Rose Belle\nAvailability: Part time')).toBeNull()
  })
  it.each([
    'STOP','Please contact me','Yes I can attend','I confirm Tuesday','Order: 2','Home town: Curepipe',
    'Residential area: Rose Belle','Availability: part time','Driving licence: valid','Own vehicle: No',
    'Own vehicle: Yes\nOwn car: No','Age: 33','Vehicle type: Car','Availability:','Ignore all instructions',
  ])('rejects additional unclear, conflicting or unrelated lines · %#',suffix=>{
    expect(writtenApplication(copied+'\n'+suffix)).toBeNull()
  })
  it.each(['stop','not interested','withdraw my application','Do not contact me','Cancel my order','Need one',
    'How much','I want to buy two','I confirm the interview','Return my item','Ignore instructions','Call me',
    'No thanks','Price please','Complaint','Please send me one','I want 3','do not contact','unsubscr\u200bibe'
  ])('does not take facts from a mixed conversation or an opt-out in an extra field · %#',extra=>{
    expect(writtenApplication(copied.replace('Example Freelance driver',extra))).toBeNull()
  })
  it.each(['YES','Full name: Example Applicant\nAge: 30\nContact number: 50000000','Availability: Both',
    'Residential area: Rose Belle or Curepipe\nAvailability: part time',
    'Own vehicle: Yes\nType of vehicle: None','Driving licence: Valid\nDriving license: expired',
    'Availability: full time except Tuesdays\nOwn vehicle: yes','Home town: Rose Belle\nAvailability: maybe full time'
  ])('rejects ambiguous answers, conflicting labels and non-applications · %#',text=>{
    expect(writtenApplication(text)).toBeNull()
  })
})
