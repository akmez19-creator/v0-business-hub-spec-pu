import {expect,it} from 'vitest'
import type {Settings} from './contract'
import type {IntakeFacts} from './intake'
import {LEGACY_STAFF_FORM} from './staff-form'
import {classifyRecruitment} from './routing'
import {isDirectRiderPayQuestion,roleQuestion} from './role-questions'

const settings:Settings={mode:'automatic',intake:'open',faq:true,collect:true,invite:true,rate:75,location:'Interview office',adIds:[]}
const facts:IntakeFacts={vehicle:'own',home:'Curepipe',licence:null,availability:null}
const previous='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const unit='Rs 75 per colis delivered? Or Rs 75 for all colis received to deliver per day'
const details='Provide me the details and price, i’ll confirm whether full time or part time'
const regional='For Rs 75, is it in the region of rose hill or ...'
const work='What are the working hours plz'
const either='Full time or part time?'
const cases=[
  ['Delivery is round the island?','whole island'],
  [regional,'Rose Hill'],
  ['In which region i must deliver','delivery region'],
  ['What region is covered?','delivery region'],
  ['Depends on route Need to collect money too','collect payments'],
  ['Which region will 1 get pls','delivery region'],
  [unit,'counts separately'],
  [details,'delivering parcels to customers'],
  ['What are your shifts?','shift times'],
  [work,'working hours'],
  [work+'\n'+either,'full-time or part-time riders'],
  ['I’ll send you details , where to pick up goods.?','pickup point'],
]
it.each(cases)('answers the complete rider question and avoids repeats · %s',(text,topic)=>{
  const reply=roleQuestion(text,previous,facts,settings)
  expect(reply).toContain(topic)
  expect(reply).not.toMatch(/interview|booked|reply yes|team|staff|manager|will contact|guaranteed|Curepipe|driving licence\?|part-time work\?/i)
  expect(reply?.match(/\?/g)??[]).toHaveLength(0)
  expect(roleQuestion(text,reply!,facts,settings)).toBeNull()
  if (![unit,details,regional].includes(text)) expect(reply).toMatch(/don’t have|can’t confirm/)
  expect(roleQuestion(text+' Cancel my order',previous,facts,settings)).toBeNull()
  expect(roleQuestion('I want a humidifier\n'+text,previous,facts,settings)).toBeNull()
})
it('takes the shifts follow-up in context and never infers a preference',()=>{
  const before={...facts,licence:'valid' as const}
  const last=roleQuestion(work,previous,before,settings)!
  const reply=roleQuestion(either,last,before,settings)
  expect(reply).toContain('full-time or part-time riders')
  expect(reply).not.toMatch(/you prefer|looking for|book|interview|\bRs\b/i)
  expect(before.availability).toBeNull()
  expect(roleQuestion(either,previous,before,settings)).toBeNull()
  expect(roleQuestion('Full time or part time it doesn’t matter for me',last,before,settings)).toBeNull()
})
it('asks at most one genuinely missing detail and respects the intake switch',()=>{
  const q='What region is covered?'
  const reply=roleQuestion(q,opening,facts,settings)
  expect(reply).toContain('Do you have a valid driving licence?')
  expect(reply?.match(/\?/g)).toHaveLength(1)
  expect(reply).not.toMatch(/Which town|own vehicle|availability/)
  for (const prior of [previous,LEGACY_STAFF_FORM]) expect(roleQuestion(q,prior,facts,settings)).not.toContain('?')
  expect(roleQuestion(q,opening,facts,{...settings,collect:false})).not.toContain('?')
  expect(roleQuestion(q,opening,{...facts,licence:'valid',availability:'part'},settings)).not.toContain('?')
})
it.each([unit,details,regional])('uses only the configured own-vehicle rate for %s',text=>{
  const reply=roleQuestion(text,previous,facts,{...settings,rate:92})
  expect(reply).toContain('your own vehicle')
  expect(reply).toContain('Rs 92 per successful customer delivery')
  expect(reply).not.toMatch(/75|per parcel|per day|monthly salary/)
  expect(roleQuestion(text,previous,{...facts,vehicle:'none'},settings)).not.toMatch(/Rs|\d/)
  expect(roleQuestion(text,previous,{...facts,vehicle:null},settings)).toContain('without their own vehicle')
  for (const rate of [0,-1,1.5,10000]) expect(roleQuestion(text,previous,facts,{...settings,rate})).toBeNull()
})
it.each([unit,details])('recognises exactly the two pay questions that would otherwise bypass Recruitment · %s',text=>{
  expect(classifyRecruitment({text,recentJob:true})).toBe('other')
  expect(isDirectRiderPayQuestion(text)).toBe(true)
  expect(isDirectRiderPayQuestion(text.toUpperCase().replace('’',"'")+'?')).toBe(true)
  for (const variant of ['Yes\n'+text,text+' 50000000',text+' and the fan?',text+' Stop',text+' [photo]',text+'?'+'\nNo'])
    expect(isDirectRiderPayQuestion(variant)).toBe(false)
})
it.each([regional,unit.replace('Rs 75','Rs 80'),unit.split('?')[0],details.split(',')[0],
  'Full or part time?', 'Delivery fee Rs 75?', 'Where is my colis?', 'What is the price?',
  'I’ll send you details , where to pick up my order.?','What are your shifts? Can I come Monday?',
  'Yes','Not interested','What region is covered? 50000000','What region is covered?\nI want to apply and order tape',
  'Do you deliver around the island?','Where do I pick up my parcel?','Please call me',
])('keeps other conversations out of the special pay predicate · %s',text=>{
  expect(isDirectRiderPayQuestion(text)).toBe(false)
  if (text!==regional) expect(roleQuestion(text,previous,facts,settings)).toBeNull()
})
it.each([unit,details,'What are your shifts?','What region is covered?'])('requires an active and relevant exchange · %s',text=>{
  for (const last of ['', 'Hi!', 'Your order is on its way.', 'Reply YES to confirm your interview. '+previous])
    expect(roleQuestion(text,last,facts,settings)).toBeNull()
  for (const patch of [{mode:'paused' as const},{intake:'closed' as const},{intake:'waitlist' as const},{faq:false}])
    expect(roleQuestion(text,previous,facts,{...settings,...patch})).toBeNull()
  expect(roleQuestion(text,previous,{...facts,licence:'invalid'},settings)).toBeNull()
})
it('restricts the Rose Hill follow-up to the exact vehicle prompt and current rate',()=>{
  const prior='For rider recruitment with your own vehicle, the rate is Rs 75 per successful customer delivery. Do you have your own vehicle?'
  const pair='Yes\nFor Rs 75, is it in the region of rose hill or around the island?'
  expect(roleQuestion(pair,prior,facts,settings)).toContain('can’t confirm')
  expect(roleQuestion(pair,prior,facts,{...settings,rate:90})).toBeNull()
  expect(roleQuestion(pair,opening,facts,settings)).toBeNull()
  expect(roleQuestion(pair,prior,{...facts,vehicle:'none'},settings)).toBeNull()
  for (const extra of ['\nYes', ' Cancel my order', '\nI want a fan']) expect(roleQuestion(pair+extra,prior,facts,settings)).toBeNull()
})
