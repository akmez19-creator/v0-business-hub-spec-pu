import { expect, it } from 'vitest'
import { applicationReceipt, explainReview, isProgressQuestion, receiptLanguage } from './application'
import { acceptedWindow, alternateDateReply, languages } from './invitations'

const window = { id:'open', autoInvite:true, paused:false, capacity:1, booked:4,
  start:'2088-01-05T06:00:00Z', end:'2088-01-05T08:00:00Z' }
const place='La Marie'

it.each(languages)('requests the ID copy in person and still honours the exact earlier invitation (%s)', lang=>{
  const copy = {en:'photocopy of your National ID card',fr:'photocopie de votre carte nationale d’identité',mfe:'fotokopi ou kart idantite nasional'}[lang]
  const privacy = {en:'don’t send documents in chat',fr:'N’envoyez pas de documents ici',mfe:'Pa avoy dokiman isi'}[lang]
  const consent = {en:'YES',fr:'OUI',mfe:'WI'}[lang]
  const previous = {
    en:'Please bring your Certificate of Character (morality) and your BRN certificate if you have one. If you don’t have a BRN yet, you can still attend if you’re willing to apply for one. No need to send documents here.',
    fr:'Apportez votre certificat de moralité et votre certificat BRN si vous en avez un. Sans BRN, vous pouvez quand même venir si vous êtes prêt à en demander un. N’envoyez pas de documents ici.',
    mfe:'Amenn ou sertifika moralite ek ou sertifika BRN si ou ena enn. Si ou pena BRN, ou kapav vini si ou dispoze fer demars pou gagn enn. Pa avoy dokiman isi.',
  }[lang]
  const offer = applicationReceipt(false,lang,window,place)
  expect(offer).toContain(copy)
  expect(offer).toContain(privacy)
  expect(offer).toContain('BRN')
  expect(applicationReceipt(true,lang,window,place)).toContain(copy)
  expect(applicationReceipt(false,lang)).not.toContain(copy)
  const old = offer.split('\n')
  old[old.length-2] = previous
  for (const sent of [old.join('\n'),offer]) {
    expect(acceptedWindow(consent,sent,[window],place)?.slot).toBe(window)
    expect(acceptedWindow('Maybe',sent,[window],place)).toBeNull()
    expect(acceptedWindow(consent,sent,[{...window,paused:true}],place)).toBeNull()
    expect(acceptedWindow(consent,sent,[window],'Different venue')).toBeNull()
    expect(acceptedWindow(consent,sent.replace('10:00','11:00'),[window],place)).toBeNull()
    expect(acceptedWindow(consent,sent.replace('BRN','CV'),[window],place)).toBeNull()
    const pasted='Sorry for the delay. '+sent.replace(/\s+/gu,' ')
    expect(acceptedWindow(consent,pasted,[window],place)).toBeNull()
    for(const source of [sent,pasted]){
      const preference=alternateDateReply(source,[window],place)
      expect(preference).toContain('10:00–12:00')
      expect(acceptedWindow(consent,preference,[window],place)).toBeNull()
      expect(alternateDateReply(source,[{...window,paused:true}],place)).toBeNull()
      expect(alternateDateReply(source,[window],'Another venue')).toBeNull()
      expect(alternateDateReply(source.replace('10:00','11:00'),[window],place)).toBeNull()
    }
  }
})

it('compares dates in Mauritius and ignores disabled, paused, same-day and staff-only appointments',()=>{
  const offered={...window,start:'2088-01-04T21:00:00Z',end:'2088-01-04T22:00:00Z'}
  const next={...window,id:'other',start:'2088-01-06T06:00:00Z',end:'2088-01-06T08:00:00Z'}
  const sent=applicationReceipt(true,'en',offered,place)
  const sameDay={...window,id:'later'}
  for(const other of [sameDay,{...next,autoInvite:false},{...next,paused:true},{...next,end:undefined}]){
    const draft=alternateDateReply(sent,[offered,other],place)
    expect(draft).toContain('01:00–02:00')
    expect(draft).not.toContain('Reply YES')
  }
  const alternative=alternateDateReply(sent,[offered,sameDay,next],place)
  expect(alternative).toContain('6 January 2088')
  expect(alternative).toContain('photocopy of your National ID')
  expect(acceptedWindow('YES',alternative,[offered,sameDay,next],place)?.slot).toBe(next)
  const again=alternateDateReply(alternative!,[offered,sameDay,next],place)
  expect(again).toMatch(/which day/i)
  expect(again).not.toContain('Reply YES')
  expect(acceptedWindow('YES',alternative,[offered,sameDay],place)).toBeNull()
  expect(alternateDateReply('Can you come Monday?',[offered,next],place)).toBeNull()
})

it.each(languages)('keeps the receipt language and excludes prior invitations (%s)', lang=>{
  for(const part of [false,true]){
    const receipt=applicationReceipt(part,lang)
    expect(receiptLanguage(receipt)).toBe(lang)
    expect(receiptLanguage(receipt+' Please wait.')).toBeUndefined()
    expect(receiptLanguage(applicationReceipt(part,lang,window,place))).toBeUndefined()
    const offer=explainReview(lang,receipt,window,place)
    expect(receiptLanguage(offer)).toBeUndefined()
    expect(acceptedWindow({en:'YES',fr:'OUI',mfe:'WI'}[lang],offer,[window],place)?.slot).toBe(window)
    expect(acceptedWindow('??',offer,[window],place)).toBeNull()
    const review=explainReview(lang,receipt,undefined,place)!
    expect(explainReview(lang,review,undefined,place)).toBeNull()
    expect(explainReview(lang,receipt,{...window,paused:true},place)).toBe(review)
    expect(explainReview(lang,receipt,{...window,autoInvite:false},place)).toBe(review)
    expect(explainReview(lang,receipt,window,' ')).toBe(review)
  }
})

it('keeps question marks meaningful without treating other punctuation, employment decisions or orders as questions about the next step',()=>{
  for(const text of ['??',' ？ ？ ','Why ?','What’s next?','When is the interview?','Pourquoi ?', 'Kifer?', 'Ki prosenn etap?'])
    expect(isProgressQuestion(text),text).toBe(true)
  for(const text of ['', '  ', '!!!','👍','yes','no','Why was I rejected?', 'What next? Cancel my application',
    'When is my delivery?', '?? sold out', 'Why? I need a refund', 'What next?\nNo thanks','Why? 1234'])
    expect(isProgressQuestion(text),text).toBe(false)
})
