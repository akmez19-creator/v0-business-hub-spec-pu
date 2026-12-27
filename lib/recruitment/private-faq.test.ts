import { expect, it } from 'vitest'
import type { Settings, Slot } from './contract'
import { acceptedWindow, invitation } from './invitations'
import { privateFaq } from './private-faq'

const settings:Settings={mode:'automatic',intake:'open',collect:true,faq:true,invite:false,location:'Example office',rate:75,adIds:[]}
const window:Slot={id:'test-slot',start:'2099-12-29T06:00:00Z',end:'2099-12-29T08:00:00Z',autoInvite:true,paused:false,capacity:1,booked:8}
const invite='Thanks for sending your rider application details.\n\n'+invitation(window,settings.location,'en')
const vehicle='Thanks for the details. Do you have your own vehicle?'
const shift='I understand you’d like to know the part-time hours before applying. I don’t have a confirmed shift time to share yet. You’re welcome to check back here before deciding.'
const pay='For rider recruitment with your own vehicle, the rate is Rs 75 per successful customer delivery.'
const contact='You can reach our recruitment team right here in this chat. I don’t have a verified phone number to share. I’ve noted your request for the team.'
const alternative='Thanks for letting me know. I haven’t booked anything for Monday. What day and time would be better for you?'
const licence='Sorry for asking again. You already confirmed your licence for cars and motorcycles. I can confirm Rs 75 per successful customer delivery with your own vehicle. I don’t have confirmed shifts.'
const preference='Thanks. I’ve noted your preferred work areas – South. This is a preference only.'
const info='Thanks for clarifying. Which vehicle could you use for deliveries with a valid driving licence?'
const rateQuestion='Ok and rate per delivery'
const cases=[
  ['Yess\nWhat kind of delivery',vehicle,/deliver parcels/],
  ['I can use my sister car\nCan i know the condition and remunation pls',info,/Rs 75 per successful customer delivery.*can’t confirm whether a borrowed car/],
  [rateQuestion,preference,/Rs 75 per successful customer delivery/],
  ['Yes\nWhat you mean by successful customer delivery pls',licence,/customer has received the parcel.*Rs 75/],
  ['Okay\nIf ever you know the time Can you plz reach out to me',shift,/working hours are still unconfirmed/],
  ['Okay can i call on this number tomorrow morning for more details please? Yes i do have my valid driving license. (CAR)',pay,/can’t confirm whether this number accepts calls/],
  ['Yes my private car.\nIs it foodstuff or ordered parcel delivery.',pay,/deliver parcels/],
  ['I dnt hv morality yet',invite,/attend the interview and apply for your Certificate of Character.*afterwards.*don’t send documents/],
  ['Can I come without my Certificate of Character?',invite,/attend the interview.*afterwards/],
  ['On Wednesday is it possible?\nOr tomorrow afternoon',invite,/29 December 2099, 10:00–12:00/],
  ['Hi I work 9am-4pm. Can it reschedule after 4pm?',invite,/10:00–12:00/],
  ['Tuesday afternoon work for me\nAs of noon till anytime',alternative,/10:00–12:00/],
  ['Can I come earlier like 8am',contact,/10:00–12:00/],
  ['Can it be part time',vehicle,/preference for part-time.*don’t have confirmed shifts/],
] as const

it.each(cases)('answers the entire verified question without inviting or booking · %#',(text,previous,expected)=>{
  const answer=privateFaq(text,previous,settings,[window])
  expect(answer).toMatch(expected)
  expect(answer).not.toMatch(/reply yes|Example office|test-slot|invited|your interview is confirmed|you are hired|you qualify/i)
  expect(acceptedWindow('YES',answer,[window],settings.location)).toBeNull()
  for (const suffix of ['Stop','I want 2','Where is my order?','No thanks','Cancel','Talk to staff','Yes I accept','@contact','88001111']) {
    expect(privateFaq(text+'\n'+suffix,previous,settings,[window])).toBeNull()
  }
})
it('uses only the current rate and does not assign a rate to a borrowed vehicle',()=>{
  const reply=privateFaq(rateQuestion,pay,{...settings,rate:91},[])
  expect(reply).toContain('Rs 91')
  expect(reply).not.toContain('75')
  expect(privateFaq('Can I know the conditions and pay?',info,settings,[])).not.toContain('borrowed car')
  for (const rate of [0,-5,1.2,10000,NaN])
    expect(privateFaq(rateQuestion,preference,{...settings,rate},[])).toBeNull()
})
it('checks the actual calendar without assuming daily availability or moving a visit',()=>{
  const text='Can I come earlier?'
  const options=[{...window,paused:true},{...window,autoInvite:false},{...window,start:'2020-01-01T00:00:00Z'},
    {...window,end:undefined},{...window,end:window.start},{...window,end:'2099-12-30T09:00:00Z'}]
  expect(privateFaq(text,invite,settings,options)).toContain('don’t have another published')
  expect(privateFaq(text,invite,{...settings,location:''},[window])).toBeNull()
  const other={...window,start:'2099-12-30T06:00:00Z',end:'2099-12-30T08:00:00Z'}
  expect(privateFaq(text,invite,settings,[other,...options,window])).toMatch(/29 December.*30 December/)
})
it('leaves consent, opt-outs, unclear questions and unrelated histories alone',()=>{
  for (const text of ['OK','Yes','No','Ok yes','Can I attend?','On Wednesday','Can I come 8am?','Yes, I confirm',
    'I cannot attend','Cancel the appointment','Stop','No more messages','Speak to an agent','Can I come earlier for my order?',
    'Yes\nWhat you mean by successful customer delivery pls','Tuesday afternoon work for me\nAs of noon till anytime',
    'Ok and rate per delivery','Question about the price','I have ID 1234567','What kind of delivery?\u200d']) {
    expect(privateFaq(text,invite,settings,[window])).toBeNull()
  }
  for(const text of ['Can I come earlier?','I dnt hv morality yet','Can you please reach out to me?'])
    expect(privateFaq(text,vehicle,settings,[window])).toBeNull()
  for (const previous of ['','Do you need delivery?','This is about a product for riders.','Your order was cancelled.'])
    expect(privateFaq(rateQuestion,previous,settings,[window])).toBeNull()
})
it('honours the current admin switches',()=>{
  for(const patch of [{faq:false},{mode:'paused' as const},{mode:'drafts' as const},{intake:'waitlist' as const},{collect:false}])
    expect(privateFaq(rateQuestion,preference,{...settings,...patch},[window])).toBeNull()
})

it('uses absolute dates from the live calendar after a two-day preference without recording a booking',()=>{
  const prior='The only interview date I can offer right now is Tuesday, 29 December 2099, 10:00–12:00. Which day would suit you better?'
  const text='Tomorrow or Wednesday'
  const answer=privateFaq(text,prior,settings,[window])
  expect(answer).toMatch(/29 December 2099, 10:00–12:00/)
  expect(answer).not.toMatch(/tomorrow|booked|Reply YES/i)
  expect(privateFaq(text,prior,settings,[{...window,paused:true}])).not.toMatch(/29 December/)
  expect(privateFaq(text,vehicle,settings,[window])).toBeNull()
  expect(privateFaq(text+' I want to cancel',prior,settings,[window])).toBeNull()
})
