import { expect, it } from 'vitest'
import { applicationReceipt, explainReview, isProgressQuestion, receiptLanguage } from './application'
import { acceptedWindow, languages } from './invitations'

const window = { id:'open', autoInvite:true, paused:false, capacity:1, booked:4,
  start:'2088-01-05T06:00:00Z', end:'2088-01-05T08:00:00Z' }
const place='La Marie'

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
