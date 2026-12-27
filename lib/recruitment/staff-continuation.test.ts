import {expect,it} from 'vitest'
import {continuationFacts,LEGACY_STAFF_FORM} from './staff-form'

const bullets='- Applicant\n-40\n-Curepipe\n-50000000\nprivate car only\n-yes\n- toyota vitz\n-non\n-employer\n-part-time only\n-now'
const labelled='Residential area: Rose Hill\nContact number: 50000000\nDriving licence (Car / Motorcycle / Both): Both\nOwn vehicle: Yes\nType of vehicle: Toyota Vitz\nAvailability (Full-time / Part-time): Full time'
const copied=LEGACY_STAFF_FORM.replace(/ - (Full name|Age|Residential area|Contact number|Driving licence|Own vehicle|Type of vehicle|Previous delivery|Currently employed|Availability|Earliest)/g,'\n- $1')
  .replace(' Our recruitment team','\nOur recruitment team').replace('Contact number:', 'Contact number: 50000000')
  .replace('Both):','Both): Car').replace('Part-time):','Part-time): Part time').replace('Full name:', 'Full name: Example Applicant')

it('keeps answers anchored to the questionnaire and asks separately about licence validity',()=>{
  expect(continuationFacts(bullets)).toEqual({vehicle:null,home:null,licence:null,availability:'part'})
  expect(continuationFacts(bullets,true)).toEqual({vehicle:'own',home:'Curepipe',availability:'part',licence:null})
  expect(continuationFacts(labelled)).toEqual({vehicle:'own',home:'Rose Hill',availability:'full',licence:null})
  expect(continuationFacts(labelled.replace(': Both',': Valid'))?.licence).toBe('valid')
  expect(continuationFacts(copied)).toEqual({vehicle:null,home:null,availability:'part',licence:null})
})
it('avoids assigning stray yeses or a home from the wrong position',()=>{
  expect(continuationFacts(bullets.replace('-40\n',''))).toEqual({vehicle:null,home:null,licence:null,availability:'part'})
  expect(continuationFacts('Applicant\nRoyal Road\n50000000\nOwn vehicle\nPart time\nAvailable'))
    .toEqual({vehicle:null,home:null,licence:null,availability:'part'})
})
it.each([bullets.replace('-yes','-no'),bullets.replace('private car only','no licence'),bullets.replace('private car only','no'),
  labelled.replace(': Both',': No'),labelled.replace(': Both',': provisional'),labelled.replace(': Both',': expired'),
  labelled.replace('Rose Hill','Rose Hill or Curepipe'),labelled.replace('Full time','Full time if fuel provided'),
  labelled+'\nFull time',labelled+'\nResidence: Curepipe',labelled+'\nNo vehicle',labelled+'\nNot interested',
  labelled+'\nAre you hiring?',labelled+'\nCancel my order',LEGACY_STAFF_FORM])('does not proceed with an unsafe or ambiguous answer',text=>{
    expect(continuationFacts(text,true)).toBeNull()
  })
