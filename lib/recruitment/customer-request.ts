// The scanner can claim short replies on an existing application. A possible
// purchase there needs a person, never a Sales draft. Match complete requests,
// not an applicant's phone, date, pay question, vehicle count or shift length.
const count = '(?:[1-9]\\d?|one|two|three|four|five|six|seven|eight|nine|ten|un|une|deux|trois|quatre|cinq)'
const units = '(?:pcs?|pieces?|units?|sets?|pairs?|packs?|box(?:es)?|kits?)'
const request = '(?:(?:i |we )?(?:want|need|take)|i(?: would| d) like|(?:can|could|may) (?:i|we) (?:have|get)|' +
  'send me|je (?:veux|voudrais|prends)|mo (?:bizin|pran|oule))'
const quantityRequest = new RegExp('^(?:' + request + ' ' + count + '(?: of (?:these|those|them))?|' +
  '(?:' + request + ' )?' + count + ' ?' + units + '|x ?[1-9]\\d?)$')
const amountQuestion = new RegExp('^how much (?:is (?:this|it|that)|does (?:this|it|that) cost|for (?:these|those|both|' + count + '))$')

export function possiblePurchase(body:string) {
  const text = body.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/['’,]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '').trim()
    .replace(/^(?:hi|hello|please|bonjour) /, '').replace(/ (?:please|pls|plz|svp|thanks|merci)$/, '')
  return quantityRequest.test(text) || amountQuestion.test(text)
}
