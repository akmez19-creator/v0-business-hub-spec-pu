import 'server-only'
import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import { needsReplyWithin } from '@/components/inbox/inbox-behavior'
import { metaRecentlyPaused } from '@/lib/facebook/rate-pause'
import { latestRunRequestsCancellation } from '@/lib/inbox/cancellation-review'
import { orderInvitation } from '@/lib/inbox/confirmation-gate'
import type { LeadMessage } from '@/lib/inbox/lead-actions'
import { classifyReplyOrigin, type ReplyAudit } from '@/lib/inbox/reply-audit'
import { ENQUIRY_GAP } from '@/lib/inbox/thread-subject'
import type { UnifiedThread } from '@/lib/inbox/unified'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { checkedPrice, openingAdQuote } from './checked-price'
import { quantityQuote } from './quantity-quote'
import { jobReply, salesView } from '@/lib/recruitment/sales-guard'
import { isRecruitmentAdName } from '@/lib/recruitment/routing'
import { businessOfThread, REPLY_WINDOW_MS, type BusinessCode, type AgentConfig } from './contract'
import { sendReply, sendRequest, type AgentHttp } from './client'
import { decide } from './gate'
import { isProviderHold } from './provider-retry'
import { directPriceRequest, discussed, heldClarification, openingAdQuestion } from './held-clarification'
import { confirmReview, earlierAdProduct, linkedAdItem, nextHolds, previousReview, recordReviews, reserveReview, type Finding, type HeldTurn, type LinkedItem } from './held-review-store'
import type { Candidate } from './candidates'
import { checkSalesAction, type SalesScope } from './sales-policy'
import { verifySalesOffer } from './sales-offers'

type Transcript={messages:LeadMessage[],readVersion:string|null}
type ReviewOptions={
  http:AgentHttp, identity:string, today:string, deadline:number, limit:number,
  configs:Record<BusinessCode,AgentConfig>, businesses:BusinessCode[], remaining:Map<BusinessCode,number>,
  queued:Map<string,Candidate>, presence:Map<string,string>, paused:Set<string>, released:Set<string>,
  resolve:(key:string)=>Promise<UnifiedThread|null>,
  read:(c:Candidate,deep:true)=>Promise<Transcript>,
  mark:(c:Candidate,t:Transcript)=>Promise<void>
}
const wait=(reason:'busy'|'capacity'|'verification'):Finding=>({status:'waiting',reason})
const protect=(reason:Extract<Finding,{status:'protected'}>['reason']):Finding=>({status:'protected',reason})
const supported=new Set(['sales_offer_unverified','product_unmatched','reply_rejected','no_draft','attachment_unread','locality_unmatched'])

// The WhatsApp standalone price probe uses CONTEXT_INCOMPLETE when its
// first lookup fails. Only allow a fresh, single, native text proof below.
const waPriceProbe=(t:HeldTurn)=>t.channel==='whatsapp' && t.reason==='attachment_unread' &&
  t.assist?.code==='CONTEXT_INCOMPLETE' && !t.assist.order &&
  /^can you check the price of a product[?]?$/i.test(t.customer_text??'')

function preliminary(t:HeldTurn,opt:ReviewOptions):Finding|null {
  if (t.channel==='comment') return protect('public')
  if (t.newer) return protect(t.newer==='prior_reply'?'prior_reply':t.newer==='other_turn'?'other_turn':'history')
  if (t.reason==='window_closed' || !t.inbound_at || t.inbound_at.getTime()<=Date.now()-REPLY_WINDOW_MS+600_000) return protect('closed')
  if (t.reason==='send_unavailable') return protect('uncertain')
  if (t.reason==='agent_has_it' && t.reason_detail?.startsWith('Recruitment enquiry.')) return protect('recruitment')
  if (t.guarded || opt.paused.has(t.thread_key) || ['paused_by_agent','agent_has_it'].includes(t.reason)) return protect('manual')
  if (!t.reason) return protect('unsafe')
  if (t.reason.includes('order') || t.reason==='confirmation_incomplete' || t.assist?.readyToOrder) return protect('order')
  if (isProviderHold({decision:'held',reason:t.reason,reasonDetail:t.reason_detail})) return wait('verification')
  if (!supported.has(t.reason) || !t.assist || t.assist.afterSales!==false || t.assist.readyToOrder!==false ||
      t.assist.intent==='complaint' || t.assist.specGap || t.assist.liveWordingId || t.assist.addition ||
      (t.assist.code==='CONTEXT_INCOMPLETE' && !waPriceProbe(t)) || t.assist.servedBy==='gemini') return protect('unsafe')
  const order=t.assist.order as Record<string,unknown>|null
  if (order && (order.salesType!=='sale' || order.notes || order.contact2 || order.region || order.sourceDeliveryId ||
      (order.contact1 && (t.channel!=='whatsapp' || order.contact1!==t.thread_key.slice(-8))))) return protect('order')
  if (opt.presence.has(t.thread_key) || opt.released.has(t.thread_key)) return wait('busy')
  const cfg=opt.configs[t.business]
  if (!cfg || cfg.mode!=='live' || cfg.killedAt || cfg.channels[t.channel]!==true) return protect('manual')
  return null
}

// An older ad must never supply the price or product for today's enquiry.
// Only permit one separate, verified historical product ad. The reservation
// checks the complete native history and both referrals again before sending.
async function priorAd(db:Client,thread:UnifiedThread,messages:LeadMessage[],page:string) {
  const clicks=thread.adHistory??[]
  if (clicks.some(c=>c.adId===thread.adId && c.productId && c.productId!==thread.productId)) return false
  const older=clicks.filter(c=>c.adId!==thread.adId)
  if (!older.length) return null
  const last=messages.at(-1)
  const click=older[0]
  if (!last || !thread.adId || !thread.adClickedAt || !thread.productId ||
      !directPriceRequest([last.text]) || ![1,3].includes(messages.length) ||
      !/^\d{1,32}$/.test(click.adId) || older.length!==1 ||
      !(Date.parse(thread.adClickedAt)-Date.parse(click.clickedAt)>=ENQUIRY_GAP)) return false
  const product=await earlierAdProduct(db,click.adId,page)
  if (!product?.name?.trim() || !product.id || (click.productId && click.productId!==product.id) ||
      (click.product && click.product!==product.name) || isRecruitmentAdName(product.name) ||
      isRecruitmentAdName(product.ad_name)) return false
  return {ad:click.adId, ...product}
}

// Recognise the exact earlier invitation, including its question. Its price
// is used only to reconstruct that sentence, never to price the new enquiry.
function earlierQuote(product:string, prior:string|null, separate:boolean) {
  const digits=prior?.match(/\b(?:rs|mur)\s*([1-9][0-9,]{0,7})/i)?.[1]
  if (!prior || !digits) return false
  if (discussed(product,prior)) return true
  if (!separate) return false
  const amount=Number(digits.replace(/,/g,''))
  return prior===orderInvitation(product,amount,0,null,'English') ||
    prior===orderInvitation(product,amount,0,null,'French')
}
function cleanBurst(messages:LeadMessage[],t:HeldTurn,thread:UnifiedThread,priorProduct:string|undefined) {
  const last=messages.at(-1)
  // Only a complete old price question and its answer can precede a
  // restarted enquiry. Keep every row for recruitment, audit and claim.
  const restarted=messages.length===3 && messages[1].fromBusiness &&
    Date.parse(last?.createdAt??'')-Date.parse(messages[1].createdAt??'')>=ENQUIRY_GAP &&
    Date.parse(messages[1].createdAt??'')-Date.parse(messages[0].createdAt??'')<=REPLY_WINDOW_MS
  if (!last || last.id!==t.inbound_message_id || last.fromBusiness || !last.createdAt ||
      Date.parse(last.createdAt)!==t.inbound_at?.getTime() || !t.customer_text ||
      (last.text.trim() || (last.attachments.length?'('+last.attachments[0].type+')':''))!==t.customer_text ||
      messages.length>6 || new Set(messages.map(m=>m.id)).size!==messages.length ||
      messages.some((m,i)=>!m.id || /^local[:-]/i.test(m.id) || m.deleted || m.unavailable || m.edited || m.reaction ||
        !Number.isFinite(Date.parse(m.createdAt??'')) || (i>0 && Date.parse(m.createdAt!)<=Date.parse(messages[i-1].createdAt!)) ||
        (!restarted && Date.parse(last.createdAt!)-Date.parse(m.createdAt!)>REPLY_WINDOW_MS) ||
        m.attachments.length>1 || (m.attachments.length && (m!==last || !/^(image|audio)(?:\/|$)/i.test(m.attachments[0].type))))) return null
  // The only permitted previous reply is our own verified quote to a
  // simple opening question. Never continue a staff exchange automatically.
  const index=messages.findIndex(m=>m.fromBusiness)
  const quoteFollowUp=!restarted && index===1 && messages.length===3 && openingAdQuestion([messages[0].text])
  if (index!==-1 && (index!==1 || messages.slice(2).some(m=>m.fromBusiness) ||
      (!directPriceRequest([messages[0].text]) && !quoteFollowUp &&
        !(priorProduct && restarted && openingAdQuestion([messages[0].text]))))) return null
  const previousOutbound=messages[index]?.text??null
  const textOnlyPrice=t.reason==='attachment_unread' && !last.attachments.length
  const strictPrice=restarted || textOnlyPrice || !!priorProduct
  if (waPriceProbe(t) && (!textOnlyPrice || messages.length!==1)) return null
  if (strictPrice) {
    const assist=t.assist
    const order=assist?.order as {qty?:number}|null
    if (!thread.adId || !thread.productId || !thread.product || !thread.adClickedAt ||
        thread.messageCount!==messages.length || thread.snippet.trim()!==last.text.trim() ||
        messages.some(m=>m.attachments.length || m.reaction!=null) || !directPriceRequest([last.text]) ||
        (!restarted && messages.length!==1) || (restarted && !earlierQuote(priorProduct??thread.product,previousOutbound,!!priorProduct)) ||
        (textOnlyPrice ? assist?.code!=='ATTACHMENT_UNREAD' && !waPriceProbe(t) : !!assist?.code) ||
        assist?.deliveryPinCheck || assist?.addressReview || (assist?.unmatched as {locality?:unknown}|null)?.locality ||
        (assist?.intent!=null && !['price_enquiry','other'].includes(String(assist.intent))) ||
        (order?.qty!=null && order.qty!==1)) return null
  }
  return {prior:restarted?null:previousOutbound,previousOutbound,strictPrice,textOnlyPrice,quoteFollowUp,
    texts:messages.slice(index+1).map(m=>m.text),attachment:!!last.attachments.length}
}

// Only the new server marker can explain a populated date. A blank
// prefill keeps the old path. Neither path may send a delivery promise.
function quantityDateAllowed(t:HeldTurn,item:LinkedItem,today:string) {
  const order=t.assist?.order as Record<string,unknown>|null
  const day=order?.deliveryDate
  const marker=t.assist?.quoteDefaultDate
  if (marker===undefined) return day==null || day===''
  if (typeof day!=='string' || marker!==day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day<today ||
      order?.productId!==item.id || order.productName!==item.name) return false
  const time=Date.parse(day+'T00:00:00Z')
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10)===day
}

type Result=Finding|'sent'|'uncertain'
// Only failed reads before a reservation may take this path. A missing
// record, an incomplete transcript or a failed claim is not a read error.
function retryRead(t:HeldTurn):Finding {
  const failures=previousReview(t)?.readFailures??0
  if (failures!==0 && failures!==1) return protect('history')
  console.warn('[ai-agent] Sales hold read deferred before reservation.')
  return {status:'waiting',reason:'verification',readFailures:failures+1}
}

async function checkTurn(db:Client,t:HeldTurn,opt:ReviewOptions):Promise<Result> {
  const key=t.thread_key
  let thread:UnifiedThread|null
  try { thread=opt.queued.get(key)?.thread??await opt.resolve(key) }
  catch { return retryRead(t) }
  if (!thread || thread.channel==='comment' || thread.channel!==t.channel) return protect('history')
  const business=businessOfThread(thread)
  const owner=thread.channel==='messenger'?thread.pageId:thread.phoneNumberId
  if (!business || business.code!==t.business || !owner || !thread.recipientId ||
      !/^\d{5,30}$/.test(thread.recipientId) || key!==[thread.channel,owner,thread.recipientId].join(':') ||
      Date.parse(thread.updatedAt??'')!==t.inbound_at?.getTime()) return protect('history')
  if (thread.recruitment || thread.recruitmentContext || thread.recruitmentCustomerReview || thread.jobAdFollowup ||
      thread.jobAdReview || [thread.product,thread.campaignName,thread.adName,...(thread.adHistory??[]).map(a=>a.adName)]
        .some(s=>isRecruitmentAdName(s) || /\b(?:apply now|recruitment|job vacancy|delivery rider)\b/i.test(s??''))) return protect('recruitment')
  if (thread.orderOnFile || thread.orderConfirmedLast) return protect('order')
  if (!needsReplyWithin(thread,REPLY_WINDOW_MS) || thread.mark || thread.star || thread.call || thread.done ||
      thread.closingAck || thread.adClickOnly || thread.additionalCopiesOnly || thread.additionalCopyCount) return protect('manual')
  if (thread.outsideWindow) return protect('closed')
  if (thread.channel==='whatsapp' && (thread.canSend!==true || !/^2305\d{7}$/.test(thread.recipientId))) return wait('verification')
  const c={thread,key,business}
  let transcript:Transcript
  try { transcript=await opt.read(c,true) }
  catch { return retryRead(t) }
  const messages=transcript.messages
  const previousAd=await priorAd(db,thread,messages,business.pageId)
  if (previousAd===false) return protect('history')
  const burst=cleanBurst(messages,t,thread,previousAd?.name)
  if (!burst || latestRunRequestsCancellation(messages)) return protect('history')
  const view=salesView(messages)
  if (view.held || view.messages.length!==messages.length || await jobReply({channel:t.channel,text:t.customer_text,
      inboundId:t.inbound_message_id,outboundId:null,adId:thread.adId,adName:thread.adName,campaignName:thread.campaignName})) return protect('recruitment')

  let item:LinkedItem|null=null
  if (thread.adId) {
    const elapsed=Date.parse((burst.strictPrice?messages.at(-1)!:messages[0]).createdAt!)-Date.parse(thread.adClickedAt??'')
    if (!thread.product || !thread.productId || !Number.isFinite(elapsed) || elapsed < -60_000 || elapsed>600_000) return protect('history')
    item=await linkedAdItem(db,thread.adId,business.pageId,thread.productId)
    if (!item) return wait('verification')
    if (thread.product!==item.name && !(openingAdQuote(item,thread.product) &&
        (item.is_b1g1 || Number(item.price)===0))) return protect('history')
  } else if (thread.adHistory?.length || thread.adName || thread.campaignName || thread.campaignId || thread.product ||
      thread.productId || thread.adClickedAt) return protect('history')
  const original=t.assist?.order as Record<string,unknown>|null
  const displayLabel=item && thread.product!==item.name
  const previous=previousReview(t)
  if (((previous?.version===3 && previous.status==='protected') || previous?.requiresOlderAd) && !previousAd) return protect('history')
  const priceOnly=!!previousAd || displayLabel || previous?.priceOnly || (previous?.version===2 && previous.status==='protected')
  if ((original?.productId && original.productId!==item?.id) ||
      (original?.productName && original.productName!==item?.name &&
        !(displayLabel && original.productName===thread.product))) return protect('unsafe')

  let response=heldClarification({...burst,reason:t.reason,product:item?.name??null})
  let scope:SalesScope={kind:'support'}
  const cleanText=thread.messageCount===messages.length && thread.snippet.trim()===messages.at(-1)!.text.trim() &&
    messages.every(m=>!m.attachments.length && m.reaction==null) &&
    !t.assist?.code && !t.assist?.deliveryPinCheck && !t.assist?.addressReview &&
    !(t.assist?.unmatched as {locality?:unknown}|null)?.locality
  const opening=messages.length===1 && cleanText &&
    (original?.qty==null || original.qty===1 || (item && original.qty===openingAdQuote(item,thread.adName)?.qty)) &&
    (t.assist?.intent==null || ['price_enquiry','other','product_enquiry'].includes(String(t.assist.intent)))
  const info=opening && openingAdQuestion(burst.texts)
  const quoteAllowed=!t.assist?.deliveryPinCheck && !t.assist?.addressReview &&
    !(t.assist?.unmatched as {product?:string}|undefined)?.product && !t.assist?.notice &&
    (burst.textOnlyPrice || !t.assist?.error) &&
    (burst.textOnlyPrice || ['sales_offer_unverified','no_draft','reply_rejected'].includes(t.reason))
  // Only one original ad turn, or an audited AI offer followed by one
  // quantity question. Never inherit a price from that previous message.
  const quantity=item && cleanText && quoteAllowed && !burst.strictPrice &&
    (messages.length===1 || (messages.length===3 && burst.prior)) &&
    quantityDateAllowed(t,item,opt.today) &&
    (t.assist?.intent==null || ['price_enquiry','other','product_enquiry','order'].includes(String(t.assist.intent)))
    ? quantityQuote(item,thread.adName,messages.at(-1)!.text,burst.prior) : null
  if (item && quantity) {
    const one=openingAdQuote(item,thread.adName)
    if (!one || (original?.amount && original.amount!==one.amount && original.amount!==quantity.amount) ||
        (original?.qty!=null && ![1,2,one.qty,quantity.qty].includes(Number(original.qty)))) return protect('unsafe')
    response={kind:'price',text:quantity.reply}
    scope={kind:'offer',productId:item.id,productName:item.name,amount:quantity.amount,qty:quantity.qty,requiredAdId:thread.adId,labels:[]}
  } else if (burst.quoteFollowUp) return protect('history')
  else if (item && !burst.attachment && !burst.prior && (info || directPriceRequest(burst.texts)) &&
      quoteAllowed) {
    const verified=info || priceOnly || waPriceProbe(t) ? openingAdQuote(item,thread.adName) :
      checkedPrice(item,thread.adName) ?? (opening ? openingAdQuote(item,thread.adName) : null)
    if (verified) {
      response={kind:'price',text:verified.reply}
      scope={kind:'offer',productId:item.id,productName:item.name,amount:verified.amount,qty:verified.qty,requiredAdId:thread.adId,labels:[]}
    } else if (!response) return protect('unsafe')
  }
  if (!response || ((priceOnly || burst.strictPrice) && response.kind!=='price') ||
      (priceOnly && !burst.strictPrice && !cleanText)) return protect('unsafe')
  const {text,kind}=response
  // Recovery for a newly supported offer must come from the original
  // referral. Never apply this path to a multi-part or mixed request.
  const referralPrice=kind==='price' && (priceOnly || quantity || info || item?.is_b1g1 || Object.keys(item?.bundle_prices??{}).length>0 ||
    t.customer_text?.toLowerCase().includes('check the price of a product'))
  const quantityFollowUp=!!quantity && messages.length===3
  if (referralPrice && !burst.strictPrice && messages.length!==1 && !quantityFollowUp) return protect('history')
  const gate=decide({channel:t.channel,business:t.business,thread,ordersEnabled:false,openOrders:0,previousOutbound:burst.previousOutbound,
    today:opt.today,assist:{success:true,reply:text,readyToOrder:false,salesScope:scope}})
  if (gate.kind!=='send' || gate.order || gate.reply!==text) return protect('unsafe')
  if (await checkSalesAction(scope,null,false,offer=>verifySalesOffer(business.pageId,offer))) return wait('verification')
  if (thread.channel==='messenger' && await metaRecentlyPaused()) return wait('busy')
  const audit:ReplyAudit={customerName:null,customerText:t.customer_text,business:t.business,aiDraft:text,aiNotice:null,aiError:null,
    ...classifyReplyOrigin({draftOrigin:'ai',aiDraft:text,sentText:text}),orderAction:'none',salesType:null,
    aiOrder:null,sentOrder:null,touchedFields:[],amendments:null,hasAttachment:false}
  const request=sendRequest(thread,text,audit)
  if ('error' in request) return wait('verification')
  if (Date.now()+75_000>=opt.deadline) return wait('capacity')
  const claim=randomUUID()
  if (!await reserveReview(db,t,messages,opt.identity,claim,kind,item,thread.adId,business.pageId,
      burst.strictPrice || !!referralPrice,quantityFollowUp,previousAd)) return wait('verification')
  try {
    const {ok,body}=await sendReply(opt.http,request)
    if (!ok || body?.success!==true || body.error || body.warning || body.viaPrivateReply || body.usedHumanAgentTag ||
        body.savedLocally===false || !await confirmReview(db,t,claim,text,body.messageId??body.id??null,opt.identity)) return 'uncertain'
    await opt.mark(c,transcript).catch(()=>{})
    return 'sent'
  } catch { return 'uncertain' }
}

export async function reviewSalesHolds(opt:ReviewOptions) {
  const db=await connectInboxDatabase()
  const checks:{turn:HeldTurn,finding:Finding}[]=[]
  const results:{business:BusinessCode,status:'sent'|'uncertain'}[]=[]
  try {
    const waiting=Array.from(opt.queued.values()).flatMap(({key,thread})=>
      thread.channel!=='comment' && thread.updatedAt && Number.isFinite(Date.parse(thread.updatedAt))
        ? [{key,at:new Date(thread.updatedAt).toISOString()}] : [])
    const batch=await nextHolds(db,opt.businesses,waiting)
    let reads=0
    for (const turn of batch) {
      let result:Result|null=preliminary(turn,opt)
      if (!result) {
        if (reads>=12 || results.length>=opt.limit || (opt.remaining.get(turn.business)??0)<=0 ||
            Date.now()+75_000>=opt.deadline) result=wait('capacity')
        else {
          reads++
          try { result=await checkTurn(db,turn,opt) }
          catch {
            result=wait('verification')
            console.warn('[ai-agent] Held message verification unavailable.')
          }
          // A legacy protected finding has one new verification attempt.
          // Deferrals and bounded read failures do not spend it. A failed
          // native claim must not keep returning every ten minutes.
          const prior=previousReview(turn)
          if (typeof result!=='string' && result.reason==='verification' && result.readFailures===undefined &&
              (prior?.status==='protected' || prior?.recheckOf)) result=protect('history')
        }
      }
      if (typeof result==='string') {
        results.push({business:turn.business,status:result})
        opt.remaining.set(turn.business,opt.remaining.get(turn.business)!-1)
      } else checks.push({turn,finding:result})
    }
    await recordReviews(db,checks)
    // Only the fixed reason codes go to the scheduler log. No message
    // text, identifiers, order details or contact information.
    const skipped:Partial<Record<Finding['reason'],number>>={}
    for (const {finding} of checks) skipped[finding.reason]=(skipped[finding.reason]??0)+1
    return {results,checked:checks.length+results.length,skipped}
  } finally { await db.end().catch(()=>{}) }
}
