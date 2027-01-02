import { wantsAnotherItem, wantsDifferentItem } from '@/lib/inbox/after-sales'
import { statesOrderAddition } from '@/lib/inbox/assist-prompt'
import { declinesPurchase, hasCancellationClaim, isCancellationRequest } from '@/lib/inbox/cancellation-review'
import { fold, isAddOnInvitation } from '@/lib/inbox/confirmation-gate'
import { lastCustomerNumber } from '@/lib/inbox/number-in-text'
import { orderQuantityClaim } from '@/lib/inbox/quantity-change-review'
import { stripOfferSuffix, stripSetSuffix } from '@/lib/orders/order-lines'
import { matchesProductLabel } from '@/lib/product-label'
import type { ScanOrder, Signal } from './order-contract'

// These are reasons to compare the live order with the chat. Never return
// quantities to write, customer text, phone numbers or a cancellation decision.
type Finding = { signal: Signal; at: string }
const counts: Record<string, number> = {
  one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10,
  un:1, une:1, deux:2, trois:3, quatre:4, cinq:5, enn:1, de:2, trwa:3,
}
const amount = '(?:[1-9]\\d{0,2}|' + Object.keys(counts).join('|') + ')'
const total = new RegExp(
  '\\b(?:(?:make|change|update|increase|reduce|adjust|amend|switch|replace|changer?|modifier|sanz|chanj) ' +
  '(?:(?:my|the|mo|la) )?(?:it|that|this|order|qty|quantity|commande|komann|li)? *(?:from \\d+ )?(?:to |a |pou )?' +
  '|(?:i |we )?(?:only )?(?:want|need|would like|will take|vais prendre|veux|voudrais|bizin|le|anvi) ' +
  '|(?:qty|quantity|quantite|total|only|just|seulement|zis) *[:=]? *)' +
  '(?:(?:only|just|a total of) )?(' + amount + ')\\b',
)
const withUnit = new RegExp('^(' + amount + ') (?:in total|total|only|instead|pcs?|pieces?|units?|sets?|packs?|pairs?)\\b')
const timeOrPrice = /^(?:[/:.,-]\d| *(?:am|pm|h\d*|o'clock|days?|minutes?|hours?|weeks?|months?|years?|jan\w*|feb\w*|mar(?:ch)?|apr\w*|may|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*|for rs|rs|mur|more info|more details|free|get|-?in[- ]1|lane|street|road|avenue|rd|st|rue|route)\b)/
const relative = /\b(?:(?:one|two|three|a|an|\d+) (?:more|extra|additional)|another|encore (?:un|une|enn|\d+)|de plus|en plus)\b/
const addVerb = /\b(?:add|include|rajoute\w*|ajoute\w*|azout\w*)\b/
const notItem = /\b(?:address|adress|adresse|phone|contact|number|note|notes|instruction|location|pin|landmark|details|information|info|pictures?|photos?|minutes?|hours?|days?|weeks?|time|question|delivery date|discount|payment)\b/
const enquiry = /\b(?:if|maybe|not yet|just asking|how much|how many|what price|what time|is it available|do you (?:have|sell)|in stock|combien|ki pri|i want to know)\b/
const negated = /\b(?:do not|don't|dont|never|no need to|not to|don't want to|do not want to|pa|pas) (?:please )?(?:add|include|change|update|move|postpone|reschedule|swap|rajoute\w*|ajoute\w*|azout\w*|sanz|chanj)\b/
const day = /\b(?:today|tomorrow|next week|zordi|demin|demain|monday|tuesday|wednesday|thursday|friday|saturday|sunday|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|lindi|merkredi|zedi|vandredi|samdi|dimans|\d{1,2}[/-]\d{1,2}|\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*)\b/
const dateChange = /\b(?:postpone|reschedule|re-schedule|reporter|deplacer|change (?:my |the )?(?:delivery |order )?(?:date|day|time)|sanz zour|changez la date)\b/
const addressChange = /\b(?:(?:change|correct|new|wrong|update|another|different|changer|modifier|sanz|nouvelle?) (?:my |the |mo |la |delivery )*(?:address|adresse?|locality|location|area|place|pin|ladres)|(?:deliver|send it|bring it|leave it|drop (?:it )?off) (?:it )?(?:at|to|in|near) (?!me\b|myself\b)[a-z0-9]+|(?:livrer?|livrez|livraison) (?:a|chez|kot|dan) [a-z]+|(?:my|delivery) (?:address|location)(?: is|: *(?=\w))|location shared)\b/
const phoneChange = /\b(?:(?:new|change|wrong|other|alternative|correct|another|update|sanz|nouveau) (?:my |the |mo |contact |phone |mobile )*(?:number|phone|numero|nimero|contact)|(?:number|phone|contact) (?:is )?(?:wrong|incorrect))\b/
const option = /\b(?:black|white|blue|grey|gray|red|green|pink|purple|beige|brown|yellow|orange|silver|gold|noire?|blanc\w*|bleue?|rouge|verte?|rose|grise?|violet|mauve|jaune|marron|small|medium|large|xl|xxl)\b/
const variant = /\b(?:(?:different|wrong|change|other|another) (?:the |my |a |to )?(?:colou?r|size|model|variant|product|item|couleur|taille)|(?:colou?r|size|couleur|taille) (?:please|to|is|in)|(?:swap|replace|exchange) (?:it|this|the|my)|(?:change|switch) (?:it|that|my order) (?:to|for) [a-z]+)\b/

function packaging(order: ScanOrder) {
  const label = order.label || order.product || ''
  if (!/\b(?:b1g1|(?:set|pack) of \d+)\b/i.test(label)) return 1
  // A mixed set, a set plus gift or a different product label has no
  // reliable piece multiplier. Never consult a newer advert for an old sale.
  if ((order.product && !matchesProductLabel(order.product, label)) ||
      /[&,;+]|\b\d+\s*[x×]\s*set|\b(?:set|pack) of \d+.*\bb1g1\b|\bb1g1 free\b/i.test(label)) return null
  if (/\bb1g1\b/i.test(label)) return 2
  return Number(/\b(?:set|pack) of (\d+)\b/i.exec(label)?.[1]) || null
}

function desiredCount(text: string, previous: string) {
  const match = total.exec(text) ?? withUnit.exec(text) ??
    (/\b(?:how many|quelle quantite|combien|ki kantite)\b/.test(previous)
      ? new RegExp('^(' + amount + ')(?: please| pls| svp)?[.!]*$').exec(text) : null)
  if (!match || /\b(?:don't|dont|do not|never|didn't|didnt|did not|pas|pa) *$/.test(text.slice(0,match.index)) || timeOrPrice.test(text.slice(match.index + match[0].length))) return null
  return counts[match[1]] ?? Number(match[1])
}

function countSignal(order: ScanOrder, n: number, text: string, incoming: boolean, paidOffers: boolean): Signal | null {
  const size = packaging(order)
  if (paidOffers && size && size > 1 && order.qty && !order.multi) {
    return n === order.qty ? null : 'quantity'
  }
  const packs = /\b(?:packs?|sets?|offers?|paquets?)\b/.test(text)
  const pieces = /\b(?:pcs?|pieces?|units?)\b/.test(text) || (!packs && /\b(?:total|antou)\b/.test(text))
  if (size === null || (packs && pieces) || (packs && size === 1)) return 'pack'
  if (!order.qty || order.multi) return size > 1 ? 'pack' : 'quantity'
  if (size === 1 || packs) return n === order.qty ? null : 'quantity'
  if (pieces) return n === size * order.qty ? null : 'quantity'
  // A named quantity in a seller's promise may describe packs or contents.
  // Never interpret an ambiguous incoming number as a pack instruction.
  if (incoming) return 'pack'
  return n === order.qty || n === size * order.qty ? null : 'quantity'
}

function addition(text: string, product: string | null) {
  if ((!wantsAnotherItem(text) && !addVerb.test(text)) || notItem.test(text)) return null
  if (!addVerb.test(text) && !relative.test(text) &&
      !/\b(?:need|want|take|order|bring|deliver|send|bizin|voudrais|acheter|[1-9]\d? (?:pcs?|pieces?))\b/.test(text)) return null
  const name = fold(stripSetSuffix(stripOfferSuffix(product ?? '')))
  const same = !!name && (' ' + text.replace(/[.!?,]/g, ' ') + ' ').includes(' ' + name + ' ')
  const bare = /\b(?:one more|two more|\d+ more|another one|another \d+|encore (?:un|enn)|add (?:one|two|\d+))(?: of (?:the )?same| please| pls| svp| to my order)*[.!?]*$/.test(text)
  return same || bare || /\b(?:same product|same item|same one)\b/.test(text) ? 'quantity' : 'extra'
}

export function orderSignals(order: ScanOrder): Finding[] {
  const found = new Map<Signal,string>()
  if (order.cancelledCall) found.set('cancellation', order.createdAt)
  if (order.link === 'linked') {
    const start = Date.parse(order.createdAt)
    let previous = ''
    const ordered = order.messages.filter(m => Date.parse(m.at) > start).sort((a,b) => Date.parse(a.at) - Date.parse(b.at))
    for (const message of ordered) {
      const {at, direction} = message
      const raw = message.text.trim()
      if (!raw) continue
      const text = fold(raw)
      const edited = (...fields:string[]) => order.edits.some(edit =>
        fields.includes(edit.field) && Date.parse(edit.at) > Date.parse(at))
      const count = (n:number, paidOffers = false) => {
        const signal = countSignal(order,n,text,direction === 'in',paidOffers)
        // Only a later unambiguous customer total supersedes an earlier
        // quantity request. An acknowledgement alone proves no amendment.
        if (direction === 'in' && !order.multi && !order.incomplete && signal !== 'pack') {
          for (const key of ['quantity','pack'] as const) {
            if (Date.parse(found.get(key) ?? '') < Date.parse(at)) found.delete(key)
          }
        }
        if (signal) found.set(signal,at)
      }
      if (direction === 'out') {
        previous = text
        if (hasCancellationClaim(raw)) found.set('cancellation',at)
        if (statesOrderAddition(raw,{requireMoney:false}) && !/\b(?:not|never|cannot|can't|won't|didn't)\b/.test(text)) {
          found.set('extra',at)
        }
        const promised = orderQuantityClaim(raw)
        if (promised) count(promised.count,promised.paidOffers)
        continue
      }
      const prompt = previous
      previous = ''
      if (isCancellationRequest(raw) || declinesPurchase(raw)) found.set('cancellation',at)
      if (negated.test(text)) continue

      const date = dateChange.test(text) || (day.test(text) &&
        /\b(?:deliver|send|come|bring|move|make it|change|instead|not available|can't|cannot|livr\w*|vinn)\b/.test(text) &&
        !/^(?:will|are|when|what|is|do|did|where|ki ler|quelle heure)\b/.test(text))
      if (date && !edited('delivery_date','rescheduled_to','active_date')) found.set('date',at)
      const address = /\b(?:maps\.app\.goo\.gl|maps\.google\.[a-z.]+|google\.[a-z.]+\/maps|goo\.gl\/maps|maps\.apple\.com)\//i.test(raw) ||
        (addressChange.test(text) && !/^(?:where|do you|what|when|how much)\b/.test(text))
      if (address && !edited('locality','address','delivery_address')) found.set('address',at)
      const number = phoneChange.test(text) || (/^(?:\+?230[ .-]?)?(?:5[ .-]?)\d(?:[ .-]?\d){6}$/.test(text) ||
        /\b(?:call|contact|phone|tel|numero|nimero|reach me|whatsapp)\b/.test(text)) &&
        !!lastCustomerNumber([{fromBusiness:false,text}])
      if (number && !edited('contact_1','contact_2')) found.set('number',at)
      if (enquiry.test(text)) continue

      // Only the customer's own request or a direct reply
      // to the latest option question suggests a variant change.
      const request = desiredCount(text,prompt)
      const choice = option.test(text) && !address && !date &&
        (/\b(?:want|need|prefer|choose|please|pls|instead|rather|take|voudrais|veux|bizin|only|\d+)\b/.test(text) ||
          /\b(?:which|what|quelle?|ki) (?:colou?r|size|option|couleur|taille|kouler|tay)\b/.test(prompt))
      const swap = (wantsDifferentItem(text) || variant.test(text)) && !date && !address && !number && request === null
      if ((choice || swap) && !edited('products','product_id','variant_id','colour','size')) found.set('product',at)
      if (swap) continue
      const add = (!date && !address && !number) || addVerb.test(text) ? addition(text,order.product) : null
      if (add === 'extra' || (isAddOnInvitation(prompt) && /^(?:yes|oui|wi)(?: please| pls| svp)?[.!]*$/.test(text))) {
        found.set('extra',at)
      } else if (add === 'quantity') {
        if (!edited('qty')) found.set(packaging(order) === 1 ? 'quantity' : 'pack',at)
      } else if (request !== null) count(request)
    }
  }
  return Array.from(found,([signal,at]) => ({signal,at}))
}
