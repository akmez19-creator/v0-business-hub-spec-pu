import { isAfterSalesMessage } from '../inbox/after-sales'
import { isCancellationRequest } from '../inbox/cancellation-review'
import { possiblePurchase } from './customer-request'
import { classifyRecruitment } from './routing'

const stop=/\b(?:stop|unsubscribe|opt out|no thanks|no thank you|no longer interested|not interested|don t contact|do not contact|withdraw\w*|cancel\w*|kansel\w*|anil\w*|annul\w*|pas interesse\w*|pa interese\w*|pa anvi|nepli|arrete\w*|human|staff|agent|manager|complain\w*|refund\w*|orders?|products?|purchase|parcel|client|customer|buy|ignore|instructions?|prompt|forwarded|edited)\b/
const quantity=/^(?:(?:i |we )?(?:want|need|take)|i d like|can i (?:have|get)|send me|mo (?:pran|bizin|oule)|je (?:veux|prends)) (?:\d+|one|two|three|four|five|un|une|deux|trois)\b/
export function protectedInput(body:string) {
  const text=body.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()
  return !text || stop.test(text) || possiblePurchase(body) || quantity.test(text) || /^(?:x ?\d+|\d+ ?(?:pcs?|pieces?|packs?|sets?|units?))$/.test(text) ||
    classifyRecruitment({text:body,recentJob:true})!=='job' || isAfterSalesMessage(body) || isCancellationRequest(body)
}

export const priorStop=(text:string)=>stop.test(text.toLowerCase())
