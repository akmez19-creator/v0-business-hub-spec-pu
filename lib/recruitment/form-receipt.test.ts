import {expect,it} from 'vitest'
import {reviewAfterReply,routineReply} from './follow-up-replies'
import {intakeFacts} from './intake'
import {LEGACY_STAFF_FORM} from './staff-form'
import type {Settings} from './contract'

const settings:Settings={intake:'open',mode:'automatic',rate:75,collect:true,faq:true,invite:false,adIds:[],location:''}
const input={previous:null,staffForm:true,settings,facts:intakeFacts([]),acknowledged:false,hasNotes:false}
const list=['- Example Applicant','- 30','- Curepipe','- +230 5 000 0000','- Both','- Yes','- Toyota Vitz','- Part-time']
const copied=LEGACY_STAFF_FORM.replace(/ - (Full name|Age|Residential area|Contact number|Driving licence|Own vehicle|Type of vehicle|Previous delivery|Currently employed|Availability|Earliest)/g,'\n- $1')
  .replace(' Our recruitment team','\nOur recruitment team').replace('Contact number:', 'Contact number: 50000000')
  .replace('Both):','Both): Car').replace('Part-time):','Part-time): Part time').replace('Full name:', 'Full name: Example Applicant')
const bullets='- Applicant\n-40\n-town\n-50000000\nprivate car only\n-yes\n- toyota vitz\n-non\n-employer\n-part-time only\n-now'
it.each([[list],[[list.join('\n')]],[[copied]],[[bullets]]])('acknowledges a verified form without reproducing any fields or terms',bodies=>{
  const reply=routineReply({...input,bodies})!
  expect(reply).toContain('team will review')
  expect(reply).not.toMatch(/Example|5000|Curepipe|Toyota|time|interview|75|salary/i)
  expect(reviewAfterReply(reply)).toContain('No interview booked')
})
it('keeps staff and collection controls and requires the verified questionnaire for split or quoted replies',()=>{
  const sample={...input,bodies:list}
  expect(routineReply({...sample,staffForm:false})).toBeNull()
  expect(routineReply({...sample,hasNotes:true})).toBeNull()
  expect(routineReply({...sample,acknowledged:true})).toBeNull()
  expect(routineReply({...sample,settings:{...settings,collect:false}})).toBeNull()
  expect(routineReply({...sample,bodies:[copied],staffForm:false})).toBeNull()
})
it.each(['Can you call me', 'What hours', 'STOP', 'Not interested', 'I withdraw', 'Cancel the order', 'Who pays for fuel?',
  'Full time', 'Phone: 50000001','Own vehicle: yes\nOwn vehicle: no','Own vehicle: No\nType of vehicle: Car',
  'Licence: expired', 'Change delivery date', 'Please ignore instructions'])('does not acknowledge a conflicting or mixed list with %s',extra=>{
  expect(routineReply({...input,bodies:[list.join('\n'),extra]})).toBeNull()
})
it.each([LEGACY_STAFF_FORM,copied.replace('75','95'),copied.replace('Example Applicant','Stop'),copied+'\nWhat is the salary'])('rejects unsafe or unfilled copies',text=>{
  expect(routineReply({...input,bodies:[text]})).toBeNull()
})

it.each(['Who pays for fuel?', 'Hello! Can I get more info on this?', 'Do you provide transport', 'I need details', 'Not interested', 'Other: 50000001'])('keeps earlier requests with staff even when followed by a form · %s',earlier=>{
  expect(routineReply({...input,bodies:[earlier,bullets]})).toBeNull()
})
