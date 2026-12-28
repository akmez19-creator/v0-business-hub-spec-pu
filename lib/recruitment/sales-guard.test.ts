import { describe, expect, it, vi } from 'vitest'
import { salesView, jobReply, previousReplyId } from './sales-guard'
import { recruitmentSignal, freshJobClue } from './lookup'
import { fromMessenger } from '@/lib/inbox/unified'
import { normaliseMessages } from '@/lib/inbox/lead-actions'
import { isWaitingOnUs, newestConversations, presentTranscript } from '@/components/inbox/inbox-behavior'

vi.mock('./lookup', () => ({ recruitmentSignal: vi.fn(async () => true), freshJobClue: vi.fn(async () => false) }))

const incoming = (text: string) => ({ text, direction: 'in' as const })
const ours = (text: string) => ({ text, direction: 'out' as const })
const invite = ours('Please attend a recruitment interview on Monday at La Marie.')

describe('separate recruitment from sales in a shared conversation', () => {
  it('stops a product pitch before the recruitment scan, including a repeated delivery contractor request', async () => {
    const application = incoming('Hello wanted to be your contractor for delivery')
    const ad = ours('Nail Free Glue is Rs 475. Would you like to order one?')
    const purchase = incoming('I want to buy the glue now')
    expect(salesView([application])).toEqual({held:true,messages:[]})
    expect(salesView([application,ad,application])).toEqual({held:true,messages:[]})
    expect(salesView([application,ad,application,incoming('I have a car'),purchase])).toEqual({held:false,messages:[purchase]})
    expect(await jobReply({channel:'messenger',inboundId:'new',text:application.text,adName:'MBM - Nail Free Glue - B1G1 - 3'})).toBe(true)
    expect(recruitmentSignal).not.toHaveBeenCalled()
  })
  it.each([
    'Can I apply to be a delivery rider?',
    'Mo kapav travay avek zot kouma driver?',
    'Je voudrais travailler chez vous comme chauffeur livreur.',
  ])('holds a fresh candidate before the scanner has recorded the turn: %s', async text => {
    const request = incoming(text)
    expect(salesView([request])).toEqual({ held: true, messages: [] })
    expect(salesView([{ fromBusiness: false, text }]).held).toBe(true)
    expect(salesView([{ from: 'customer', text }]).held).toBe(true)
    expect(salesView([ours(text)]).held).toBe(false)
    for (const channel of ['whatsapp', 'messenger']) {
      expect(await jobReply({channel, inboundId:'fresh', text})).toBe(true)
    }
    expect(recruitmentSignal).not.toHaveBeenCalled()
    const prior = incoming('Can you change my order?')
    const sales = incoming('I want to buy the fan')
    const pending = [prior, request, incoming('Hello'), ours('Thanks'), incoming('Curepipe 50000000')]
    expect(salesView(pending)).toEqual({held:true,messages:[prior]})
    expect(salesView([...pending,sales])).toEqual({held:false,messages:[prior,sales]})
    // Sales is paused, but waiting customers must remain visible until
    // Recruitment verifies this exact exchange.
    const unverified = fromMessenger({id:'fresh', snippet:text, lastFromCustomer:true, updatedTime:new Date().toISOString()})
    expect(newestConversations([unverified], 'needs-reply-24h')).toEqual([unverified])
  })
  it('leaves ordinary customer references to a driver and product instructions alone', () => {
    const messages = ['Can I apply the glue?', 'Where is my driver?', 'I need a delivery rider', 'How do I apply this product?'].map(incoming)
    expect(salesView(messages)).toEqual({held:false,messages})
  })
  it.each(['I will be present', 'Mo pou vini', 'Oui, merci', 'Phoenix 50000000', '', 'Cancel it please'])('holds an interview reply %s', text => {
    expect(salesView([ours('Your fan is Rs 875'), invite, incoming(text)]).held).toBe(true)
  })
  it('a second inbound bubble does not hide a job request', () => {
    expect(salesView([incoming('I want to apply for a delivery rider job'), incoming('Here is my number'), incoming('50000000')]).held).toBe(true)
  })
  it('holds mixed requests and preserves prior standalone customer issues', () => {
    const order = incoming('Cancel my order please')
    const request = incoming('Can I apply for a job? My order arrived damaged.')
    expect(salesView([order, request])).toEqual({ held: true, messages: [order] })
  })
  it.each(['Where is my delivery rider?', 'Please cancel my order', 'I want to buy a portable fan', 'Ki pri humidifier la?'])('returns a customer enquiry to sales: %s', text => {
    const order = incoming('Order number AK-1000000')
    const issue = incoming(text)
    const view = salesView([order, invite, incoming('My address is Phoenix, 50000000'), ours('Thanks'), issue])
    expect(view).toEqual({ held: false, messages: [order, issue] })
  })
  it('does not follow up on a staff invitation or a short staff acknowledgement', () => {
    expect(salesView([incoming('Are you hiring?'), ours('Sure. Send your details.')]).held).toBe(true)
    expect(salesView([incoming('I want to buy a portable fan'), invite]).held).toBe(true)
  })
  it('protects vehicle details from a previous ad when the applicant answers the recruitment message', async () => {
    const question = ours('Thanks for your interest in working with us as a delivery contractor. Do you have your own vehicle, and which town or village do you live in?')
    const answer = incoming('Yes i have an ak 12 march i live in curepipe')
    const sales = incoming('Please check my order AK-1023456')
    const thread = [incoming('Hello wanted to be your contractor for delivery'),ours('Nail Free Glue is Rs 475'),question,answer]
    expect(salesView(thread)).toEqual({held:true,messages:[]})
    expect(salesView([question,answer]).held).toBe(true)
    expect(salesView([...thread,sales])).toEqual({held:false,messages:[sales]})
  })
  it('keeps the full Lead Desk timeline, clears waiting when answered and reopens for the next inbound', () => {
    const texts = ['Hello wanted to be your contractor for delivery', 'Nail Free Glue is Rs 475.',
      'Hello wanted to be your contractor for delivery', 'Thanks for your interest in rider recruitment. Do you have your own vehicle?',
      'Yes i have an ak 12 march i live in curepipe', 'Do you have a valid driving licence?',
      'Can you check my order AK-1023456?']
    const raw = texts.map((text,i)=>({text,id:String(i),fromPage:i%2===1,createdTime:new Date(Date.now()-(8-i)*1000).toISOString()}))
    const thread = (i:number) => fromMessenger({id:'same',snippet:texts[i],product:'Nail Free Glue',messageCount:i+1,
      lastFromCustomer:!raw[i].fromPage, updatedTime:raw[i].createdTime,unreadCount:raw[i].fromPage?0:1})
    const answered = thread(5)
    expect(newestConversations([answered],'all')).toEqual([answered])
    expect(newestConversations([answered],'needs-reply-24h')).toEqual([])
    expect(isWaitingOnUs(thread(4))).toBe(true)
    expect(isWaitingOnUs(thread(6))).toBe(true)
    const display = presentTranscript(normaliseMessages(answered,{messages:[...raw].reverse()}))
    expect(display.map(m=>m.text)).toEqual(texts)
    expect(display[5].fromBusiness).toBe(true)
    expect(salesView(display).messages.map(m=>m.text)).toEqual([texts[6]])
  })
  it('does not attach an old application to a fresh customer thread', () => {
    const old = { ...invite, id: 'invite', createdAt: '2026-11-10T10:00:00Z' }
    const latest = { ...incoming('Hello, is this available?'), id: 'question', createdAt: '2026-12-24T10:00:00Z' }
    expect(salesView([old, latest])).toEqual({ held: false, messages: [latest] })
    expect(previousReplyId([old, latest])).toBeNull()
    expect(previousReplyId([{ ...old, createdAt: '2026-12-24T09:00:00Z' }, latest])).toBe('invite')
  })
  it('keeps a normal sales conversation unchanged', () => {
    const messages = [incoming('I want to buy two fans.'), ours('We offer free delivery'), incoming('My rider called me at work'), incoming('Yes')]
    expect(salesView(messages)).toEqual({ held: false, messages })
  })
  it('supports both Lead Desk and server draft transcript shapes', () => {
    expect(salesView([{ from: 'business', text: invite.text }, { from: 'customer', text: 'Yes' }]).held).toBe(true)
    expect(salesView([{ fromBusiness: true, text: invite.text }, { fromBusiness: false, text: 'Yes' }]).held).toBe(true)
  })
  it('uses current ad and exact message evidence, never a person-wide block', async () => {
    const input = { channel: 'messenger', inboundId: 'turn', text: 'Interested' }
    expect(await jobReply({ ...input, adName: 'MBM - Delivery Rider - 1' })).toBe(true)
    expect(recruitmentSignal).not.toHaveBeenCalled()
    expect(await jobReply({ ...input, text: 'I want to buy a portable fan', adName: 'MBM - Delivery Rider - 1' })).toBe(false)
    expect(recruitmentSignal).not.toHaveBeenCalled()
    expect(await jobReply(input)).toBe(true)
    expect(recruitmentSignal).toHaveBeenCalledWith(input)
  })
})

describe('Private rider openings before the first recruitment scan',()=>{
  it.each(['whatsapp','messenger'])('requires an exact lookup for a bare vehicle clue on %s',async channel=>{
    vi.clearAllMocks()
    const input={channel,inboundId:'bare',text:'Am interested I have my own car'}
    const clue={...incoming(input.text),at:Date.now()-1000}
    vi.stubEnv('BUILD_AT',new Date(Date.now()-60_000).toISOString())
    try {
      // Being first in a truncated transcript does not establish a job.
      expect(salesView([clue])).toEqual({held:false,messages:[clue]})
      vi.mocked(freshJobClue).mockResolvedValueOnce(true)
      expect(await jobReply(input)).toBe(true)
      expect(freshJobClue).toHaveBeenCalledExactlyOnceWith(input)
      expect(recruitmentSignal).not.toHaveBeenCalled()
      vi.mocked(recruitmentSignal).mockResolvedValueOnce(false)
      const other={...input,inboundId:'other'}
      expect(await jobReply(other)).toBe(false)
      expect(freshJobClue).toHaveBeenLastCalledWith(other)
      expect(recruitmentSignal).toHaveBeenCalledExactlyOnceWith(other)
    } finally {vi.unstubAllEnvs()}
  })
  it.each([{adId:'product'}, {adName:'Mini fan'}, {campaignName:'Portable Fan'}, {outboundId:'last-offer'}])(
    'does not treat a licence or vehicle clue as context-free with %j',async source=>{
      vi.clearAllMocks()
      const request={channel:'messenger',inboundId:'candidate',text:'Interested I have a van',...source}
      vi.mocked(recruitmentSignal).mockResolvedValueOnce(false)
      expect(await jobReply(request)).toBe(false)
      expect(freshJobClue).not.toHaveBeenCalled()
      expect(recruitmentSignal).toHaveBeenCalledExactlyOnceWith(request)
    })
  it('does not look up a private opening for a public comment',async()=>{
    vi.clearAllMocks()
    vi.mocked(recruitmentSignal).mockResolvedValueOnce(false)
    expect(await jobReply({channel:'comment',inboundId:'note',text:'Interested I have a van'})).toBe(false)
    expect(freshJobClue).not.toHaveBeenCalled()
  })
  it('keeps job corrections separate across a release without claiming the next sale',()=>{
    const text='No im asking for the work application'
    const now=Date.now()
    vi.stubEnv('BUILD_AT',new Date(now-60_000).toISOString())
    try {
      const prior=ours('Which product are you asking about?')
      const sale=incoming('I want to buy the glue now')
      for (const job of [incoming(text),{...incoming(text),at:now-5*3600000}]) {
        const pending=[prior,job,incoming('Curepipe')]
        expect(salesView(pending)).toEqual({held:true,messages:[prior]})
        expect(salesView([...pending,sale])).toEqual({held:false,messages:[prior,sale]})
      }
      expect(salesView([ours(text)]).held).toBe(false)
    } finally {vi.unstubAllEnvs()}
  })
  it.each(['No im asking for the work application','No, I’ve seen the post for delivery driver!',
    'I have a van how much do you pay per parcel?'])(
    'separates an explicit correction despite the product ad and returns the next standalone sale · %s',async text=>{
      vi.clearAllMocks()
      const now=Date.now()
      vi.stubEnv('BUILD_AT',new Date(now-60_000).toISOString())
      try {
        const before={...ours('The glue costs Rs 475.'),at:now-10_000}
        const correction={...incoming(text),at:new Date(now-9000).toISOString()}
        const application=[before,correction,{...ours('Which town do you live in?'),at:now-8000},
          {...incoming('Curepipe 55550000'),at:now-7000}]
        expect(salesView(application)).toEqual({held:true,messages:[before]})
        const after={...incoming('I want to buy the glue.'),at:now-6000}
        expect(salesView([...application,after])).toEqual({held:false,messages:[before,after]})
        for (const channel of ['whatsapp','messenger']) {
          const context={channel,inboundId:'role',adId:'product',adName:'Nail Free Glue',text}
          expect(await jobReply(context)).toBe(true)
          expect(await jobReply({...context,inboundId:'sale',text:after.text})).toBe(false)
        }
        expect(freshJobClue).not.toHaveBeenCalled()
        expect(recruitmentSignal).not.toHaveBeenCalled()
      } finally {vi.unstubAllEnvs()}
    })
})
