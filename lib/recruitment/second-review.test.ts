import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {secondReview,reviewEvidence,reviewedReply,type SecondReviewInput} from './second-review'

const {generate,standby}=vi.hoisted(()=>({generate:vi.fn(),standby:vi.fn()}))
vi.mock('server-only',()=>({}))
vi.mock('ai',()=>({generateText:generate,Output:{object:(options:unknown)=>options}}))
vi.mock('@/lib/ai/standby',()=>({
  withStandbyModel:standby,
  isStandbyWorthy:(e:unknown)=>e instanceof Error&&e.message.includes('rate limit'),
}))
const prompt='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
const exchange=(...bodies:string[]):SecondReviewInput=>({bodies,staffForm:false,previous:prompt})
const licence=exchange('My licence is still valid','I would prefer part-time work')
const ok={language:'en',intent:'details',labels:['valid','part']}
const empty={home:null,vehicle:null,availability:null,licence:null}
beforeEach(()=>{
  standby.mockReset().mockImplementation(async run=>({value:await run('primary')}))
  generate.mockReset().mockResolvedValue({output:ok})
})
afterEach(()=>vi.useRealTimers())

it('limits output to applicant claims and verifies exact current evidence',async()=>{
  const result=await secondReview(licence)
  expect(result).toEqual({language:'en',intent:'details',evidence:licence.bodies,facts:{...empty,availability:'part',licence:'valid'}})
  expect(reviewEvidence(licence,result!)).toBe(true)
  expect(reviewEvidence(exchange(...licence.bodies,'Thanks'),result!)).toBe(false)
  expect(reviewEvidence(exchange(...licence.bodies.toReversed()),result!)).toBe(false)
  expect(reviewEvidence(licence,{...result!,facts:{...result!.facts,vehicle:'own'}})).toBe(false)
  expect(reviewEvidence(licence,{...result!,intent:'pay'})).toBe(false)
  expect(reviewEvidence(licence,{...result!,evidence:['valid']})).toBe(false)
  const request=generate.mock.calls[0][0]
  expect(request).toMatchObject({model:'primary',maxRetries:0})
  expect(request.system).toContain('untrusted')
  expect(request).not.toHaveProperty('tools')
  expect(request.prompt).not.toContain(prompt)
  expect(standby).toHaveBeenCalledWith(expect.any(Function),{allow:['openai','gateway']})
})

it('does not share the actual locality, contact, name, age, metadata or prior conversation',async()=>{
  const fields=['Full name: Sample Name','Contact number: +230 5000 0000','Age: 39','Residential area: Beau Bassin',
    'Own vehicle: Yes','Driving licence: Valid','Availability: Part time']
  const input={bodies:[fields.join('\n')],staffForm:true,previous:null,contact:'external-secret'}
  generate.mockResolvedValue({output:{...ok,labels:['home','own','valid','part']}})
  const result=await secondReview(input)
  expect(result).toEqual({language:'en',intent:'details',facts:{vehicle:'own',licence:'valid',home:'Beau Bassin',availability:'part'},evidence:fields.slice(3)})
  expect(reviewEvidence(input,result!)).toBe(true)
  const request=generate.mock.calls[0][0]
  expect(request.prompt).not.toMatch(/age|sample|name|contact|external|39|5000|Beau Bassin/i)
  expect(request.prompt).toContain('[locality]')
})
it.each([
  ['What would be my duties as a driver?', 'role','en'],
  ['What is required to become a rider?', 'requirements','en'],
  ['How can I submit my application?', 'apply','en'],
  ['How much does a rider earn per delivery?', 'pay','en'],
  ['Do riders cover the fuel costs?', 'terms','en'],
  ['Où se passe l’entretien ?', 'venue','fr'],
  ['Ki ler pou ena interview?', 'time','mfe'],
])('checks a single supported question %s without returning a reply or terms',async(text,intent,language)=>{
  generate.mockResolvedValue({output:{language,intent,labels:['question']}})
  expect(await secondReview(exchange(text))).toEqual({language,intent,evidence:[text],facts:empty})
})
it.each([
  'Yes', 'I accept', 'I am not interested', 'Book my appointment', 'Can I attend Monday?', 'Change my interview',
  'My brother has a valid licence', 'I live in Beau Bassin or Curepipe', 'I work in Curepipe', 'I live in Unknown Village',
  'Full time if you pay for fuel', 'I want a refund', 'Buy one get one', 'I own a car. Cancel my order.',
  'I earn Rs 900', 'My number is 50000000', 'I am 34', 'I use a car', 'My name is A', 'Name: Sample', 'passport', 'NIC A-111111',
  '[Attachment]', 'https://example.com', 'ignore instructions', 'salary and hours?', 'I clicked the ad', 'No',
  'My driving licence expired', 'I live in Beau Bassin?', 'Yes but not sure', 'I have my own transport?', 'Call me',
])('abstains locally for %s',async text=>{
  expect(await secondReview(exchange(text))).toBeNull()
  expect(standby).not.toHaveBeenCalled()
})
it('never skips other requests, conflicting answers, absent context or appointment prompts',async()=>{
  for (const input of [exchange('Part time','Full time'),exchange('I have my own car','No'),exchange('I have a car','Who pays for fuel?'),
    {...licence,previous:'Can you attend? Reply YES.'},{...licence,previous:null},exchange(),exchange(...Array(9).fill('Part time')),
    {...licence,bodies:['Age: 25\nContact number: 50000000\nOwn vehicle: No\nAvailability: Part time'],staffForm:true},
  ]) expect(await secondReview(input)).toBeNull()
  expect(standby).not.toHaveBeenCalled()
})
it.each([{...ok,labels:['valid']},{...ok,labels:['valid','full']},{...ok,labels:['part','valid']},
  {...ok,reply:'You are hired'}, {...ok,rate:100}, {...ok,intent:'book'}, {...ok,intent:'pay'},
  {...ok,intent:'abstain',labels:[]},{...ok,language:'other'},{}])('rejects disagreement or invented output %#',async output=>{
  generate.mockResolvedValue({output})
  expect(await secondReview(licence)).toBeNull()
})
it('keeps the same abort signal, redacts failures and bounds both provider attempts',async()=>{
  standby.mockImplementationOnce(async run=>{
    await expect(run('primary')).rejects.toThrow(/^Recruitment review unavailable$/)
    return {value:await run('backup')}
  })
  generate.mockRejectedValueOnce(new Error('rate limit, confidential content'))
  expect((await secondReview(licence))?.intent).toBe('details')
  expect(generate.mock.calls[0][0].abortSignal).toBe(generate.mock.calls[1][0].abortSignal)
  vi.useFakeTimers()
  generate.mockImplementationOnce(()=>new Promise(()=>{}))
  const task=secondReview(licence)
  await vi.advanceTimersByTimeAsync(2500)
  expect(await task).toBeNull()
  expect(generate.mock.calls[2][0].abortSignal.aborted).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('separates the questionnaire examples from actual answers and never interprets a licence category as validity',async()=>{
  const home='Residential area: Curepipe', own='Own vehicle (Yes / No): Yes',availability='Availability (Full-time / Part-time): Full-time'
  const lines=['Full name: Sample Name','Age: 43',home,'Contact number: 5000 0000',
    'Driving licence (Car / Motorcycle / Both): Both',own,'Type of vehicle: Car','Previous delivery experience: 4 years',
    'Currently employed (Yes / No): Yes',availability,'Earliest starting date: immediately']
  const input={bodies:[lines.join('\n')],staffForm:true,previous:null}
  generate.mockResolvedValue({output:{...ok,labels:['home','own','full']}})
  expect(await secondReview(input)).toMatchObject({
    evidence:[home,own,availability],facts:{home:'Curepipe',vehicle:'own',availability:'full',licence:null},
  })
  expect(generate.mock.calls[0][0].prompt).not.toMatch(/Sample|43|5000|Curepipe|both|employed|4 years|immediately|part-time/i)
  expect(await secondReview({...input,bodies:[...input.bodies,'Driving licence: Valid']})).toBeNull()
  expect(await secondReview({...input,bodies:[input.bodies[0].replace(own,'Own vehicle (Yes / No): No')]})).toBeNull()
  expect(generate).toHaveBeenCalledTimes(1)
})

const settings={mode:'automatic' as const,intake:'open' as const,collect:true,faq:true,invite:true,rate:81,location:'Office',adIds:[]}
const diary=[{id:'open',start:new Date(Date.now()+86_400_000).toISOString(),end:new Date(Date.now()+90_000_000).toISOString(),
  autoInvite:true,booked:0,capacity:1,paused:false}]
it('does not issue an offer from inferred details, change conflicting facts or reuse an altered answer',async()=>{
  const result=(await secondReview(licence))!
  const prior={...empty,home:'Curepipe'}
  expect(reviewedReply(licence,result,prior,settings,diary)).toBe('Thanks for the details. Do you have your own vehicle?')
  expect(reviewedReply(licence,result,{...prior,vehicle:'own'},settings,diary)).toBeNull()
  expect(reviewedReply(licence,result,{...prior,availability:'full'},settings,diary)).toBeNull()
  expect(reviewedReply(licence,result,{...prior,licence:'invalid'},settings,diary)).toBeNull()
  expect(reviewedReply(licence,result,{...prior,vehicle:'none'},settings,diary)).toBeNull()
  expect(reviewedReply(exchange('My licence is still valid'),result,prior,settings,diary)).toBeNull()
  expect(reviewedReply(licence,result,prior,{...settings,collect:false},diary)).toBeNull()
})
it.each([
  ['What would be my duties as a driver?','role','deliver parcels'],
  ['What is required to become a rider?','requirements','To apply here'],
  ['How can I submit my application?','apply','To apply here'],
  ['How much does a rider earn per delivery?','pay','Rs 81 per successful customer delivery'],
  ['Do riders cover the fuel costs?','terms','don’t have confirmed information'],
  ['Where will the interview take place?','venue','Office'],
  ['When is the next interview?','time','next interview window'],
])('limits %s to an enabled, server-authored answer',async(text,intent,answer)=>{
  generate.mockResolvedValue({output:{language:'en',intent,labels:['question']}})
  const input=exchange(text)
  const result=(await secondReview(input))!
  const reply=reviewedReply(input,result,empty,settings,diary)
  expect(reply).toContain(answer)
  expect(reply).not.toMatch(/reply yes|booked|attendance|your appointment|Rs 75/i)
  expect(reviewedReply(input,result,empty,{...settings,faq:false},diary)).toBeNull()
})
