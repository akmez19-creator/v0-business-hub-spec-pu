/**
 * Reads a conversation and returns BOTH a draft reply and the order fields the
 * customer has already given, so opening a lead pre-fills the Quick Order form
 * instead of the agent re-reading the thread and retyping it.
 *
 * Nothing here sends or saves anything - the agent approves every action. The
 * model is deliberately not trusted with the final values either: whatever it
 * returns for product and locality is re-matched against the real catalogue
 * below, because a hallucinated locality becomes a real failed delivery.
 */

import { productFromAdName } from '@/lib/facebook/ad-product-name'
import { createHash } from 'node:crypto'
import { generateText, Output } from 'ai'
import { describeProviderFailure, standbyNotice, standbyTiersOf, withStandbyModel, type StandbyTier } from '@/lib/ai/standby'
import { salesView } from '@/lib/recruitment/sales-guard'
import { applicantUploads, messengerRecruitmentGreeting } from '@/lib/inbox/draft-recruitment'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'
import { exactSalesProducts, namedSalesProducts, resolveSalesAdProduct, resolveSalesRequest, salesOfferLabels, standalonePriceProduct, type SalesScope } from '@/lib/inbox-ai-agent/sales-policy'
import { ambiguousLocalityIn, broadTownAsk, matchAddress, matchLocality, normaliseLocality, workingHoursLocality } from '@/lib/inbox/locality-match'
import { mayReuseDeliveryAddress } from '@/lib/inbox/address-history'
import { addressConversation, areaQuestion, explicitDestination, includeDeliveryArea, reviewAddress, type AddressReview } from '@/lib/inbox/address-review'
import { hasAddressSignal, resolveLocality, resolveLocalityWithModel, type LocalityHint } from '@/lib/inbox/locality-resolve'
import { customerOnFile } from '@/lib/inbox/customer-on-file'
import { customerLanguage } from '@/lib/inbox/customer-language'
import { hasReadableCustomerWords, UNREADABLE_OPENER } from '@/lib/inbox/opener'
import { asksForPhoneNumber, buildAssistSystemPrompt, confirmationDayLabel, containsConfirmationTemplate, enforceConfirmationReply, enforceExchangeReply, enforceTradeInReply, isOrderConfirmationMessage, mentionsOption, optionQuestion, productOptions, statesOrderAddition, type KnownPhoneSource, type PromptCatalogueProduct } from '@/lib/inbox/assist-prompt'
import { isClosingAcknowledgement } from '@/lib/inbox/acknowledgement'
import { acknowledgesColourList, fixedColourDecision, fixedColourReply, readColourExceptions, removeLocalityMentions } from '@/lib/inbox/product-colour-policy'
import { confirmationHold, currentPurchaseConsent, deliveryTimeAnswer, describeHold, isAddOnInvitation, isOrderConfirmation, missingFactsQuestion, mobileAlsoLine, orderInvitation, prefersFrench, turnsOf, withoutConfirmation, type MissingFact } from '@/lib/inbox/confirmation-gate'
import { conflictsWithDropDay, openOrderDays } from '@/lib/inbox/open-order-day'
import { setFollowUp } from '@/lib/inbox/set-follow-up'
import { dateStatedIn, regionStatedIn } from '@/lib/inbox/order-amendment'
import { confirmedOnThread, currentEnquiry, decideProduct, enquiryOpenedByAdClick, enquiryTranscript, isAdClickGreeting, pitchedProducts, restateSetCount, setUnits, type DatedTurn } from '@/lib/inbox/thread-subject'
import { matchName, matchProductName, normalise } from '@/lib/inbox/name-match'
import { settle } from '@/lib/orders/follow-up'
import { asksDeliveryAt, latestCustomerRun, reportsFault, twoInsteadOfOne, wantsAnotherItem, wantsDifferentItem } from '@/lib/inbox/after-sales'
import { getAdPostLink } from '@/lib/inbox/ad-post-link'
import { getAdClickHistory } from '@/lib/messenger/ad-refs'
import { clip, wellFormed } from '@/lib/text/well-formed'
import { coversTopic, productFactsPrompt, specQuestion, type SpecGap } from '@/lib/inbox/product-facts'
import { loadProductFacts } from '@/lib/inbox/product-facts-store'
import { productNamedIn, shortlistForPrompt } from '@/lib/inbox/prompt-catalogue'
import { amendableOrders, needsOrderDateReview, rideableOrders } from '@/lib/inbox/ride-with'
import { mentionsExistingBooking, openOrderChangedInPlace, openOrderChangeReply, requestsExistingOrderChange, saysDetailsAlreadyShared } from '@/lib/inbox/open-order-change'
import { isAfterSalesMessage, isExchangeThread, requestedDeliveryDay } from '@/lib/inbox/after-sales'
import { readCustomerAttachments, type AttachmentTurn } from '@/lib/inbox/attachment-reader'
import { todayInMauritius, mauritiusNow } from '@/lib/business-date'
import { loadWhatsAppDraftContext, assertWhatsAppDraftContextCurrent, unreadWhatsAppContext, type WhatsAppDraftContext } from '@/lib/whatsapp/draft-context'
import { ATTACHMENT_MARKER, MISSING_TEXT_MARKER, TRUNCATED_MARKER, UNAVAILABLE_MARKER, WhatsAppDraftBlocked } from '@/lib/whatsapp/draft-policy'
import { WhatsAppScopeError } from '@/lib/whatsapp/number-scope'
import { verifiedPinClarification } from '@/lib/inbox-ai-agent/pin-clarification'
import { askForPinClarification, askForPinLocality } from '@/lib/whatsapp/delivery-pin'
import { checkWhatsAppDeliveryPin } from '@/lib/whatsapp/delivery-pin-check'
import {
  deliveryDayLabel,
  extractLandlines,
  extractPhone,
  extractPhones,
  offerLabel,
  priceFor,
  setSize,
  upcomingDeliveryDates,
  type Holiday,
  type QuickOrderProduct,
  type QuickOrderVariant,
} from '@/lib/orders/quick-order'

// The AI SDK must not run on the edge runtime.
export const runtime = 'nodejs'

/**
 * Model choice and the standby order (own OpenAI key -> same model via AI
 * Gateway -> Gemini) live in lib/ai/standby.ts. The shop's key is limited to
 * 30k tokens/minute, which two agents drafting together exhaust in a few clicks.
 */

type Turn = AttachmentTurn

/**
 * Lines Meta or our own automation inject into a Messenger thread. Nobody said them,
 * and their links carry long digit ids that read as phone numbers (the opt-in notice
 * ends in .../564030381383143 -> "5640 3038" filled a stranger's number into an order).
 */
const PLATFORM_NOTICE = /would like to send you messages|Auto-label added:|You are responding to a user comment|facebook\.com\/help\/messenger-app/i
const isPlatformNotice = (text: string) => PLATFORM_NOTICE.test(text)

/** Numeric post/reel/video ids inside a shared Facebook link. */
function customerNamesCatalogueProduct(text: string, product: { name: string; shownAliases?: string[] }): boolean {
  const words = ` ${normalise(text)} `
  return [product.name, ...(product.shownAliases ?? [])].some((label) => words.includes(` ${normalise(label)} `))
}

function facebookObjectIds(url: string): string[] {
  return [...new Set([...url.matchAll(/(?:(?:reel|videos?|posts?|permalink)\/|story_fbid=)(\d{6,})/g)].map((m) => m[1]))]
}

/**
 * Which product the reel/post the customer just shared is about, or null.
 *
 * The permalink is tried first because these are our own ads: page_post_ads
 * maps the reel id straight to the product that ad sells, so it is a lookup
 * rather than a guess. Only when the link is unknown does the caption headline
 * get matched against the catalogue, and that match is deliberately strict.
 *
 * Null means "no better idea than the ad they clicked" - never a guess, since
 * this value outranks the ad and a wrong answer pitches the wrong item.
 */
async function resolveSharedProduct(
  supabase: Awaited<ReturnType<typeof createClient>>,
  catalogue: QuickOrderProduct[],
  shares: Array<{ url: string | null; caption: string }>,
): Promise<string | null> {
  for (const share of shares) {
    const ids = share.url ? facebookObjectIds(share.url) : []
    for (const id of ids) {
      try {
        const { data } = await supabase
          .from('page_post_ads')
          .select('product')
          .not('product', 'is', null)
          .like('permalink_url', `%${id}%`)
          .limit(1)
          .maybeSingle()
        if (data?.product) return data.product as string
      } catch {
        // A failed lookup just means we fall through to the caption.
      }
    }
  }
  for (const share of shares) {
    const named = share.caption ? productNamedIn(catalogue, share.caption) : null
    if (named) return named.name
  }
  return null
}

/** Turn an unknown failure into something the agent can act on, without leaking internals. */
function describeAssistFailure(err: { name?: string; message?: string; statusCode?: number }): string {
  const name = err?.name ?? ''
  const message = err?.message ?? ''
  if (/NoObjectGenerated|JSONParse|TypeValidation|InvalidResponseData/i.test(name) || /schema|parse/i.test(message) && /output|object/i.test(message)) {
    return 'The AI reply did not come back in the expected shape. Retry AI assistance once; if it repeats, reply manually.'
  }
  const providerFailure = describeProviderFailure(err)
  if (providerFailure) return providerFailure
  if (/relation|column|function .* does not exist|permission denied/i.test(message)) return 'A database read behind the draft failed. Tell the admin.'
  return 'Failed to analyse conversation. Retry AI assistance; if it repeats, reply manually.'
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
    const automated = user.email?.toLowerCase() === AI_AGENT_EMAIL

    const body = (await request.json()) as {
      messages?: Turn[]
      customerName?: string
      pageName?: string
      /** Messenger Page id: needed to refresh expired media links with the page token. */
      pageId?: string | null
      channel?: string
      waId?: string
      phoneNumberId?: string
      expectedContextVersion?: number
      productHint?: string | null
      adName?: string | null
      adId?: string | null
      commentPostId?: string
      /** PSID on Messenger, wa_id on WhatsApp: the key of their ad-click history. */
      customerId?: string | null
      /** The agent has looked at the photos/stickers in this thread and asked to draft anyway. */
      attachmentsReviewed?: boolean
      /** Business code of the Quick order (MBM/DBM): open orders of the other business are not additions. */
      business?: string | null
    }

    let whatsappContext: WhatsAppDraftContext | null = null
    if (body.channel === 'whatsapp') {
      whatsappContext = await loadWhatsAppDraftContext(body.waId, body.phoneNumberId, body.expectedContextVersion, {
        attachmentsReviewed: !automated && body.attachmentsReviewed === true,
        allowStandaloneQuote: automated,
        checkRecruitment: true,
      })
    }
    // Sales drafts never use application details as order fields. Keep the
    // original WhatsApp context for its version, attachment and pin checks.
    const incoming = salesView(Array.isArray(body.messages) ? body.messages.filter(Boolean) : [])
    const waSales = whatsappContext ? salesView(whatsappContext.turns) : null
    // A later purchase can reopen Sales after an application. Never send a
    // verified earlier application photo to the reader, including its cache.
    const recent = incoming.messages.slice(-25)
    const uploads = body.channel === 'messenger' && !incoming.held
      ? await applicantUploads('messenger', body.pageId, body.customerId,
        recent.flatMap(t => t.from === 'customer' && t.attachments?.length && typeof t.id === 'string' && t.id ? [t.id] : []))
      : new Set<string>()
    if ((waSales?.held ?? incoming.held) || whatsappContext?.recruitmentReview || uploads.has(recent.at(-1)?.id ?? '') ||
        (body.channel === 'messenger' && await messengerRecruitmentGreeting(body.pageId, body.customerId, incoming.messages.at(-1)))) {
      return NextResponse.json({ success: false, code: 'RECRUITMENT_REVIEW',
        error: 'Recruitment enquiry. Review it separately and check any order issue with Lead Desk.' }, { status: 422 })
    }
    const rawTurns = incoming.messages
    // Messenger: look at the customer's photos, videos and shared reels first,
    // so the draft works from what they actually sent rather than pausing.
    const attachmentRead = body.channel !== 'whatsapp'
      ? await readCustomerAttachments(typeof body.pageId === 'string' ? body.pageId : null, recent.filter(t => !uploads.has(t.id ?? '')))
      : null
    if (attachmentRead && attachmentRead.latestUnread > 0 && body.attachmentsReviewed !== true) {
      return NextResponse.json(
        { success: false, code: 'ATTACHMENT_UNREAD', error: 'The customer\u2019s latest photo or video could not be opened by the AI. Review it yourself, then use "draft anyway".' },
        { status: 422 },
      )
    }
    if (attachmentRead && attachmentRead.latestUnreadable > 0 && body.attachmentsReviewed !== true) {
      return NextResponse.json(
        { success: false, code: 'ATTACHMENT_UNREAD', error: 'The customer\u2019s latest message is a voice note or file the AI cannot read. Listen to or open it yourself, then use "draft anyway".' },
        { status: 422 },
      )
    }
    const turns = attachmentRead ? attachmentRead.turns.slice(-25) : rawTurns
    const datedTurns = waSales?.messages ?? turns
      .filter((t) => t && typeof t.text === 'string' && t.text.trim() && !isPlatformNotice(t.text))
      .slice(-25)
      .map((t): DatedTurn => {
        const at = typeof t.createdAt === 'string' ? Date.parse(t.createdAt) : NaN
        return {
          from: t.from === 'business' || t.from === 'agent' || t.from === 'out' ? 'business' : 'customer',
          text: clip(t.text!.trim(), 500),
          at: Number.isFinite(at) ? at : undefined,
        }
      })
    const readableTranscript = whatsappContext && datedTurns.length === whatsappContext.turns.length
      ? whatsappContext.transcript : enquiryTranscript(datedTurns)
    // A Messenger thread whose only message Meta never delivered (a sticker or
    // unsupported item) used to be refused here as "No conversation to read
    // yet." The customer still opened a chat: it is read as the same gap marker
    // a WhatsApp thread carries, and gets the team's opener below.
    const transcript = readableTranscript || `Customer: ${UNAVAILABLE_MARKER}`

    // Catalogue + settings, loaded in parallel - all of them ground the model.
    const [{ data: products }, { data: variantRows }, { data: localities }, { data: settingsRow, error: settingsError }, { data: aliasRows }, { data: hintRows }] = await Promise.all([
      // Manual drafts keep the existing stock behaviour. Automatic sales check
      // a fresh catalogue row and Meta status before any reply or booking.
      supabase
        .from('products')
        .select('id, name, price, bundle_prices, is_b1g1, sold_out, has_variants')
        .eq('is_active', true)
        .order('name'),
      // The options a product is sold in (colours) - about 70 rows in total, so
      // they ride with the catalogue rather than per product. Read regardless of
      // has_variants: the Sun Protection Sleeve lists colours but stays a simple
      // product for stock counting, so its colour goes into notes, not the line.
      supabase
        .from('product_variants')
        .select('id, product_id, attribute_name, attribute_value')
        .eq('is_active', true)
        .order('attribute_value'),
      supabase.from('localities').select('name, district').eq('is_active', true).order('name'),
      supabase
        .from('extension_settings')
        .select('ai_reply_prompt, cutoff_time, delivery_day_scheme, holidays, pinned_delivery_date')
        .eq('id', 1)
        .single(),
      // The other names a product goes by: ad names, old names, what customers
      // type. 656 rows that imports and ads already used, but the inbox never
      // read them - so "air fryer basket" became a Silver Crest Air Fryer and
      // "Mini irom" had "no price" (inbox_reply_audits #130, #88).
      supabase.from('product_aliases').select('alias_name, product_id, source'),
      // What addresses taught us: phrases the team set and every locality a
      // rider corrected on a booked order (see lib/inbox/locality-resolve.ts).
      supabase.from('locality_hints').select('id, phrase, locality, wrong_locality, source, delivery_id, hits').order('hits', { ascending: false }).limit(2000),
    ])

    if (settingsError) {
      console.error('[ai-assist] business settings unavailable', settingsError.code)
      return NextResponse.json({ success: false, error: 'The saved customer reply instructions could not be loaded. Try drafting again.' }, { status: 503 })
    }
    const variantsByProduct = new Map<string, QuickOrderVariant[]>()
    for (const v of (variantRows ?? []) as QuickOrderVariant[]) {
      variantsByProduct.set(v.product_id, [...(variantsByProduct.get(v.product_id) ?? []), v])
    }
    // Supplier listing names (po_import) are noise to a customer conversation;
    // they still match words silently but are not shown to the model.
    const aliasesByProduct = new Map<string, string[]>()
    const shownAliasesByProduct = new Map<string, string[]>()
    for (const a of (aliasRows ?? []) as Array<{ alias_name: string | null; product_id: string | null; source: string | null }>) {
      if (!a.alias_name?.trim() || !a.product_id) continue
      aliasesByProduct.set(a.product_id, [...(aliasesByProduct.get(a.product_id) ?? []), a.alias_name.trim()])
      if (a.source !== 'po_import') shownAliasesByProduct.set(a.product_id, [...(shownAliasesByProduct.get(a.product_id) ?? []), a.alias_name.trim()])
    }
    type CatalogueProduct = PromptCatalogueProduct & { variants: QuickOrderVariant[]; aliases: string[] }
    const catalogue: CatalogueProduct[] = ((products ?? []) as QuickOrderProduct[]).map((p) => ({
      ...p,
      variants: variantsByProduct.get(p.id) ?? [],
      aliases: aliasesByProduct.get(p.id) ?? [],
      shownAliases: shownAliasesByProduct.get(p.id) ?? [],
    }))
    // The catalogue row a free-text name means (lib/inbox/name-match): exact
    // name or alias first, then the strict near-miss matcher over both.
    const matchProduct = (guess: string | null | undefined): CatalogueProduct | null => matchProductName(guess, catalogue)
    const businessContext =
      typeof settingsRow?.ai_reply_prompt === 'string' ? settingsRow.ai_reply_prompt.trim() : ''

    // Real delivery days, computed from the admin's cut-off/scheme/closures, handed to the
    // model as facts. Without them "never invent delivery dates" leaves it unable to answer
    // the most common question in the inbox.
    const holidays: Holiday[] = Array.isArray(settingsRow?.holidays) ? settingsRow.holidays : []
    const scheme = (settingsRow?.delivery_day_scheme as Record<string, string>) || {}
    const cutoff = settingsRow?.cutoff_time || '20:00'
    const pinned = typeof settingsRow?.pinned_delivery_date === 'string' ? settingsRow.pinned_delivery_date : null
    const deliveryOptions = upcomingDeliveryDates(mauritiusNow(), cutoff, scheme, holidays, 4, pinned)
    const deliveryFacts = deliveryOptions.map((d) => `${deliveryDayLabel(d)} (${d})`).join(', ')
    const nextDelivery = deliveryOptions[0] ? `${confirmationDayLabel(deliveryOptions[0])} (${deliveryOptions[0]})` : ''

    // Facts the model must not ask for again. The phone is read by regex from the
    // transcript (the model kept overlooking "tel.57026126"), and on Messenger the
    // profile name IS the customer's name - the team never asks for a "full name".
    // On WhatsApp the customer is writing FROM their number (the thread's waId), so it
    // is known before they type anything - asking "contact number please?" reads as odd.
    const waPhone = body.channel === 'whatsapp' && body.waId ? extractPhone(body.waId.replace(/^230/, '')) : null
    const typedPhone = extractPhone(transcript)
    // A fixed line is a contact number too - the team books orders on them (46
    // of 9,532 orders in 90 days) - so it counts when no mobile was typed and
    // the thread is not itself a WhatsApp line. Geraldine (12 Oct) wrote
    // "6868850 Floreal" twice and was asked for a contact number twice.
    const typedLandline = typedPhone || waPhone ? null : extractLandlines(transcript)[0] ?? null
    const knownName = body.customerName && body.customerName !== 'Facebook user' && !/^\+?\d[\d\s]*$/.test(body.customerName) ? body.customerName : ''
    // A Messenger thread carries no number, and a returning customer does not
    // retype it: the one on their previous orders is found from the profile name
    // (the same rule the Quick Order panel already uses to show their history).
    // Marie-Ange, 9 Oct: her 31 Aug confirmation sat on this very thread and the
    // panel had filled Sodnac, yet the draft asked for her number and address.
    const onFile = typedPhone || waPhone || typedLandline ? null : await customerOnFile(createAdminClient(), knownName).catch(() => null)
    const knownPhone = typedPhone ?? waPhone ?? typedLandline ?? onFile?.phone ?? null
    const knownPhoneSource: KnownPhoneSource = typedPhone ? 'conversation' : waPhone ? 'whatsapp' : typedLandline ? 'landline' : 'record'
    if (typedLandline) console.info('[ai-assist] contact number is a fixed line', { phone: typedLandline })
    if (onFile) console.info('[ai-assist] customer found on file by name', { name: knownName, locality: onFile.locality })

    // The post the clicked ad boosts (usually a Reel): lets the model answer
    // "where is the video?" with the real link instead of "we don't have one".
    // Orders already confirmed on this number and still to be delivered. Without them
    // "Will need one floor cleaner too" reads as a fresh lead and the model restarts the
    // whole flow (asks which product, re-asks the address, resends the confirmation).
    // Only orders the new item can actually ride with count: delivery day today or
    // later (Mauritius) and the same business. A pending order dated last week, or
    // the other page's order, is a fresh-order situation, not an addition.
    // Older pending rows inform ad history only. A missed day is never proof
    // that the customer received the item.
    // Looked up under EVERY number the thread carries, not only the one read as
    // the phone: Mamzelle Da typed "59528577/ 57547825", corrected herself to
    // 59428577 six minutes later, and the order was created under the correction
    // - the first number owned nothing, so the AI never saw her open order and
    // drafted a second confirmation. Which number is "the" phone is unchanged.
    const orderPhones = [...new Set([...extractPhones(transcript), ...extractLandlines(transcript), waPhone, onFile?.phone].filter((p): p is string => Boolean(p)))].slice(0, 4)
    const loadOrders = async () => {
      if (!orderPhones.length) return { open: [], past: [], complete: true, noOrderRows: true }
      try {
        const results = await Promise.all(orderPhones.map((p) => supabase.rpc('get_client_open_orders', { p_phone: p })))
        if (results.some(r => r.error || !Array.isArray(r.data))) return null
        const seen = new Set<string>()
        const rows = results
          .flatMap((r) => (r.data ?? []) as Array<{ id: string | null; products: string | null; qty: number | null; amount: number | string | null; delivery_date: string | null; locality: string | null; medium: string | null }>)
          .filter((o) => {
            const key = o.id ?? `${o.products ?? ''}|${o.delivery_date ?? ''}|${o.qty ?? ''}`
            if (seen.has(key)) return false
            seen.add(key)
            return true
          })
        if (!rows.length) return { open: [], past: [], complete: true, noOrderRows: true }
        const ids = rows.map(o => o.id).filter((id): id is string => Boolean(id))
        if (ids.length !== rows.length) return null
        const { data, error } = await supabase.from('deliveries')
          .select('id, status, delivery_date, active_date, rescheduled_to, reschedule_requested_to, reschedule_validated_at').in('id', ids)
        const days = !error && openOrderDays(ids, data)
        if (!days) return null
        const all = rows.map((o) => ({ id: o.id, products: o.products, qty: o.qty, amount: Number(o.amount || 0), ...days.get(o.id!)!, locality: o.locality, business: o.medium }))
        if (all.some(needsOrderDateReview)) return null
        const open = rideableOrders(all, todayInMauritius(), typeof body.business === 'string' ? body.business : null)
        const today = todayInMauritius()
        const past = all.filter((o) => o.deliveryDate && o.deliveryDate.slice(0, 10) < today)
        return { open, past, complete: true, noOrderRows: false }
      } catch {
        return null
      }
    }
    // A click identifies an ad; a public comment identifies the promoted post.
    // In either case use the same saved attribution the Inbox and Ads use.
    const commentPostId = automated && body.channel === 'comment' && typeof body.commentPostId === 'string'
      && body.commentPostId.match(/^(\d+)_\d+$/)?.[1] === body.pageId ? body.commentPostId : null
    const loadAdProducts = async () => {
      if (!body.adId && !commentPostId) return []
      if (automated && (typeof body.pageId !== 'string' || !/^\d+$/.test(body.pageId))) return []
      if (!commentPostId && (typeof body.adId !== 'string' || !/^\d+$/.test(body.adId))) return []
      // The Ads index is service-readable; only the authenticated inbox agent gets this scoped lookup.
      const db = automated ? createAdminClient() : supabase
      let query = db.from('page_post_ads').select('ad_name, product, product_id, match_confidence').not('product', 'is', null)
      query = commentPostId ? query.eq('post_id', commentPostId) : query.eq('ad_id', body.adId)
      if (body.pageId) query = query.eq('page_id', body.pageId)
      const limit = commentPostId ? 51 : 1
      const { data, error } = await query.limit(limit)
      return error || (commentPostId && data?.length === limit) ? [] : data ?? []
    }
    // Every ad this customer clicked before the current one, with what it sold.
    // The thread's ad is the LATEST click; these are the returning customer's past.
    const loadAdHistory = async () => {
      const customerId = body.channel === 'whatsapp' ? body.waId : body.customerId
      const channel = body.channel === 'whatsapp' ? 'whatsapp' : 'messenger'
      if (!customerId) return { earlier: [], currentClickedAt: null }
      const clicks = (await getAdClickHistory(channel, [customerId])).get(customerId) ?? []
      const currentClickedAt = clicks.find((c) => c.adId === body.adId)?.clickedAt ?? null
      const earlier = clicks.filter((c) => c.adId !== body.adId)
      if (!earlier.length) return { earlier: [], currentClickedAt }
      const { data } = await supabase.from('page_post_ads').select('ad_id, product').in('ad_id', earlier.map((c) => c.adId)).not('product', 'is', null)
      const productOf = new Map((data ?? []).map((r) => [r.ad_id as string, r.product as string]))
      return { currentClickedAt, earlier: earlier.map((c) => ({ ...c, product: productOf.get(c.adId) ?? productFromAdName(c.adName) ?? null, clickedAt: c.clickedAt, adName: c.adName })) }
    }
    const [adPost, orders, cachedAds, adClicks] = await Promise.all([getAdPostLink(body.adId).catch(() => null), loadOrders(), loadAdProducts().catch(() => []), loadAdHistory().catch(() => ({ earlier: [], currentClickedAt: null }))])
    if (!orders) return NextResponse.json({ success: false, error: 'Could not verify current delivery dates. Refresh before replying.' }, { status: 503 })
    const adHistory = adClicks.earlier
    const cachedAd = cachedAds[0]
    const adName = automated ? cachedAd?.ad_name || adPost?.adName || body.adName || null : body.adName || adPost?.adName || null
    // The Ads hub link the owner maintains ("ads are always linked to a product"):
    // exact or strong is the team's own attribution; weaker rows fall back to the name.
    const savedProduct = (row: (typeof cachedAds)[number] | undefined) => row?.product_id && (row.match_confidence === 'exact' || row.match_confidence === 'strong')
      ? catalogue.find((p) => p.id === row.product_id) ?? null : null
    const adRowProduct = savedProduct(cachedAd)
    const adLabel = productFromAdName(adName)
    const adProductOf = (row: (typeof cachedAds)[number] | undefined, label: string | null) =>
      savedProduct(row) ?? resolveSalesAdProduct(label ?? row?.product, catalogue) ?? matchProduct(label) ?? matchProduct(row?.product)
    const postProductIds = new Set(cachedAds.map((row) => adProductOf(row, productFromAdName(row.ad_name))).filter((p) => p !== null).map((p) => p.id))
    const linkedAdProduct = !automated ? null : commentPostId
      ? postProductIds.size === 1 ? catalogue.find((p) => postProductIds.has(p.id)) ?? null : null
      : body.adId ? adProductOf(cachedAd, adLabel) : null
    const adProductHint = automated
      ? linkedAdProduct?.name ?? ((!body.adId && !commentPostId) ? body.productHint ?? null : null)
      : adRowProduct?.name || body.productHint || cachedAd?.product || adLabel || null
    // A reel the customer just shared IS them naming the product, and it beats
    // the ad that first brought them in - that ad can be days old and about
    // something else. MEASURED 23 Sep: Zeness clicked a USB Light ad, then
    // shared our Wireless Visual Earpick reel; the draft quoted USB Light at
    // Rs 475 because the ad hint was the only product the prompt named.
    //
    // Resolved in two steps, strongest evidence first:
    //  1. The reel's permalink against page_post_ads. These are OUR OWN ads, so
    //     this is a lookup, not a guess - exact for 24 of the 71 shared links
    //     we hold.
    //  2. Failing that, the caption's headline against the catalogue.
    // Text matching alone could not have fixed Zeness: the caption says "VISUAL
    // EAR CLEANER" and the catalogue says "Wireless Visual Earpick", which is
    // also why the old draft invented a product name that does not exist.
    const sharedProductName = await resolveSharedProduct(supabase, catalogue, attachmentRead?.latestShares ?? [])
    if (sharedProductName && sharedProductName !== adProductHint) {
      console.log('[v0] shared reel overrides the clicked ad:', { ad: adProductHint, shared: sharedProductName })
    }
    const enquiry = currentEnquiry(datedTurns, adClicks.currentClickedAt)
    const currentTranscript = enquiryTranscript(enquiry.turns) || transcript
    const onlyTurn = enquiry.turns.length === 1 && enquiry.turns[0].from === 'customer' ? enquiry.turns[0] : null
    const quoteAd = enquiry.freshAd || commentPostId ? linkedAdProduct : null
    if (automated && whatsappContext && onlyTurn && !sharedProductName && enquiry.freshAd && body.adId) {
      const { isWhatsAppAdPriceQuestion, verifiedWhatsAppAdPrice } = await import('@/lib/inbox-ai-agent/whatsapp-ad-price')
      if (isWhatsAppAdPriceQuestion(onlyTurn.text)) {
        const quote = orders.complete && !orders.open.length && Array.isArray(variantRows) && adRowProduct && !adRowProduct.variants.length
          ? await verifiedWhatsAppAdPrice({ context: whatsappContext, turn: onlyTurn, business: body.business,
            pageId: body.pageId, adId: body.adId, clickedAt: adClicks.currentClickedAt, product: adRowProduct })
          : null
        if (!quote) throw unreadWhatsAppContext()
        await assertWhatsAppDraftContextCurrent(whatsappContext)
        return NextResponse.json(quote)
      }
    }
    const quoteProduct = automated && onlyTurn && !sharedProductName && (!attachmentRead || !attachmentRead.latestUnread && !attachmentRead.latestUnreadable)
      && (body.channel !== 'comment' || commentPostId) ? standalonePriceProduct(onlyTurn.text, catalogue, quoteAd) : null
    if (quoteProduct && onlyTurn) {
      if (whatsappContext) await assertWhatsAppDraftContextCurrent(whatsappContext)
      const pack = setSize(quoteProduct)
      const qty = pack || 1
      const amount = priceFor(quoteProduct, qty)
      const salesScope: SalesScope = {
        kind: 'offer', productId: quoteProduct.id, productName: quoteProduct.name, qty, amount,
        requiredAdId: quoteProduct.id === quoteAd?.id ? body.adId ?? null : null,
        ...(commentPostId ? { requiredPostId: commentPostId } : {}),
        labels: salesOfferLabels(quoteProduct, catalogue),
      }
      return NextResponse.json({
        success: true,
        reply: amount > 0 ? orderInvitation(quoteProduct.name, amount, pack, onlyTurn.text, null, Boolean(quoteProduct.is_b1g1)) : '',
        notice: amount > 0 ? null : 'No selling price is set for this product.',
        intent: 'price_enquiry',
        readyToOrder: false,
        salesScope,
      })
    }
    if (whatsappContext?.standaloneQuoteOnly) throw unreadWhatsAppContext()
    const hasConfirmation = confirmedOnThread(transcript)
    const restartedEnquiry = enquiry.restarted || (hasConfirmation && enquiry.freshAd)
    const deliveryPin = whatsappContext?.deliveryPinSince(enquiry.turns[0]?.at) ?? null
    const productHint = sharedProductName || adProductHint
    // Nothing readable from the customer and no ad to pitch: the team's opener
    // goes out as-is instead of an error (greg, 9 Oct) or a model guessing from
    // a marker. With an ad known, the model pitches it as for any first message.
    if (!hasReadableCustomerWords(currentTranscript) && !productHint && !deliveryPin) {
      const regionOnFile = onFile?.locality ? matchLocality(onFile.locality, (localities ?? []) as { name: string }[], (l) => l.name)?.row ?? null : null
      console.info('[ai-assist] nothing readable from the customer and no ad - team opener', { channel: body.channel ?? 'messenger' })
      return NextResponse.json({
        success: true,
        reply: UNREADABLE_OPENER,
        salesScope: automated && !body.adId && !adName && body.channel !== 'comment' ? { kind: 'support' } : undefined,
        servedBy: null,
        notice: null,
        intent: 'other',
        readyToOrder: false,
        missing: ['product', ...(!knownPhone ? ['phone'] : []), ...(!regionOnFile ? ['locality'] : [])],
        afterSales: false,
        order: {
          customerName: knownName,
          contact1: knownPhone ?? '',
          contact2: '',
          region: regionOnFile?.name ?? '',
          productId: null,
          productName: '',
          qty: 1,
          amount: 0,
          notes: '',
          deliveryDate: deliveryOptions[0] ?? '',
          salesType: 'sale' as const,
          sourceDeliveryId: null,
        },
        deliveryOptions,
        unmatched: { product: null, locality: null },
      })
    }
    const openOrders = orders.open
    // This lookup currently returns pending/assigned lines only. Never let
    // them stand in for a delivered exchange or trade-in source.
    const deliveredOrders = orders.past.filter(order => order.status === 'delivered')
    const lastCustomerText = enquiry.turns.findLast((turn) => turn.from === 'customer')?.text ?? ''
    // Their whole point, not just the final bubble: an address or a new day is
    // often written one message before the one that closes the thought.
    const customerNow = latestCustomerRun(currentTranscript) || lastCustomerText
    const consent = currentPurchaseConsent(enquiry.turns, (text) => {
      const named = namedSalesProducts(text, catalogue)
      if (named.length !== 1) return null
      return automated || customerNamesCatalogueProduct(text, named[0]) ? named[0].id : null
    }, enquiry.freshAd || commentPostId ? (automated ? linkedAdProduct : matchProduct(adProductHint))?.id ?? null : null,
    (text) => Boolean(matchLocality(text, (localities ?? []) as { name: string }[], (l) => l.name, { allowAmbiguous: true })?.row || hasAddressSignal(text)))
    // A recent exchange follow-up can be terse; an exchange from another enquiry cannot.
    const afterSales = isAfterSalesMessage(lastCustomerText) || (!consent.priceQuestion && isExchangeThread(restartedEnquiry ? currentTranscript : transcript))
    // "Size of pastry mat" (Naseemah, 8 Oct): a specification the catalogue
    // line cannot answer. It is a question for the gate, and below it decides
    // which facts the prompt carries and whether the panel flags a gap.
    const specAsk = afterSales ? null : specQuestion(customerNow)
    // Is this turn an order at all? "Postage how much ?", "Please cancel my
    // order", "No delivery yet" were each answered with a fresh confirmation
    // because product, phone and locality were all known (8 Oct audit). The
    // latest run is read in code; the model is told and the template is
    // withheld below even if it ignores that.
    const conversation = turnsOf(transcript)
    const lastCustomerIndex = conversation.findLastIndex((turn) => turn.from === 'customer')
    const previousReply = lastCustomerIndex > 0 ? conversation.slice(0, lastCustomerIndex).findLast((turn) => turn.from === 'business')?.text ?? '' : ''
    const factsFromRecord = Boolean(onFile && knownPhone && knownPhone === onFile.phone)
    const liveOrders = amendableOrders(openOrders, todayInMauritius())
    const liveOpenOrder = liveOrders.length > 0
    const alreadyOrdered = mentionsExistingBooking(customerNow)
    const detailsAlreadyShared = saysDetailsAlreadyShared(customerNow)
    const acknowledgement = isClosingAcknowledgement(customerNow) && !consent.consent
    const returning = hasConfirmation || openOrders.length > 0 || orders.past.length > 0 || enquiry.restarted || factsFromRecord || alreadyOrdered || detailsAlreadyShared
    const isAddition = consent.consent && (wantsAnotherItem(customerNow) || Boolean(consent.invitation && isAddOnInvitation(consent.invitation)))
    const messageHold = confirmationHold(customerNow, { hasOpenOrder: !enquiry.freshAd && (openOrders.length > 0 || alreadyOrdered || hasConfirmation) })
    const existingChange = liveOrders.length === 1 && !restartedEnquiry && !enquiry.freshAd && !consent.consent && !consent.priceQuestion
      && !messageHold && !specAsk && !afterSales && requestsExistingOrderChange(customerNow, previousReply)
    // A fresh callback request can share a phone with someone else's
    // delivery. Keep their order out of both the prompt and the draft.
    const latest = rawTurns.at(-1)
    if (body.channel === 'messenger' && onlyTurn && latest && !sharedProductName &&
        !afterSales && !isAddition && !alreadyOrdered && !specAsk && (!messageHold || messageHold === 'question') &&
        latest.text?.trim() === onlyTurn.text && /call +me/i.test(latest.text)) {
      const { adCallback } = await import('@/lib/inbox/ad-callback')
      const callback = adCallback({
        message: latest, pageId: body.pageId, adId: body.adId, clickedAt: enquiry.freshAd ? adClicks.currentClickedAt : null,
        earlier: adHistory, savedProduct: adRowProduct, adLabel: cachedAd?.product, catalogue,
      })
      if (callback) return NextResponse.json(callback)
    }
    // Explicit consent is the RETURNING customer's rule (AK-1017155, 24 Nov). On a
    // fresh lead the owner's rule stands: product + phone + locality = the order.
    // Asmita (25 Nov): "Hi can I have 2 plz" -> quote -> "Riviere du rempart" ->
    // "Two" was asked three times whether she wanted to order.
    const requireConsent = !existingChange && (returning || acknowledgement)
    const clarifyOpenOrder = liveOpenOrder && !existingChange && !isAddition && consent.consent
    const hold = afterSales
      ? null
      : messageHold ?? (alreadyOrdered && !isAddition && !existingChange ? 'delivery_status' : null) ??
        (specAsk ? 'question' : null) ??
        (consent.priceQuestion || clarifyOpenOrder || (requireConsent && !consent.consent) ? 'no_intent' : null)

    const pinEvidence = !afterSales && !openOrders.length ? deliveryPin : null
    const pinCheck = pinEvidence ? await checkWhatsAppDeliveryPin(supabase, pinEvidence, localities ?? []) : null
    if (automated && whatsappContext && pinEvidence && pinCheck && pinCheck.state !== 'ready' &&
        !hold && !returning && !isAddition && !afterSales && !sharedProductName && orders.complete &&
        waPhone && knownPhone === waPhone && enquiry.freshAd && enquiry.turns.length === whatsappContext.turns.length) {
      const ask = await verifiedPinClarification({context:whatsappContext, evidence:pinEvidence, check:pinCheck,
        business:body.business, pageId:body.pageId, adId:body.adId, clickedAt:adClicks.currentClickedAt, product:adRowProduct}).catch(() => null)
      if (ask) {
        await assertWhatsAppDraftContextCurrent(whatsappContext)
        return NextResponse.json({...ask, deliveryOptions})
      }
    }
    const pinNeedsAreaPrompt = pinCheck?.state === 'needs_locality' && !hold
    if (whatsappContext && pinEvidence && pinCheck && pinCheck.state !== 'ready' && (pinCheck.state === 'review' || (!automated && pinNeedsAreaPrompt))) {
      await assertWhatsAppDraftContextCurrent(whatsappContext)
      const language = customerLanguage(pinEvidence.customerTexts.slice(-3)) ?? customerLanguage(turnsOf(transcript).filter((t) => t.from === 'business').slice(-2).map((t) => t.text))
      const review = pinCheck.state === 'review' ? pinCheck.detail : null
      return NextResponse.json({
        success: true,
        reply: review ? askForPinClarification(language) : askForPinLocality(language),
        notice: review,
        intent: 'other',
        readyToOrder: false,
        missing: ['locality'],
        deliveryPinCheck: pinCheck,
        deliveryOptions,
        unmatched: null,
      })
    }

    const attachmentNote = whatsappContext?.attachmentsReviewed && (whatsappContext.attachmentCount > 0 || transcript.startsWith(TRUNCATED_MARKER))
      ? `\n\nGAPS IN THE TRANSCRIPT: ${whatsappContext.attachmentCount} turn(s) are markers instead of words. The agent has read the whole thread in WhatsApp and asked you to draft anyway. "${ATTACHMENT_MARKER}" = a photo or sticker you cannot see: work from the caption, the ad and the text; a screenshot of our own ad simply means the ad's product; never describe or guess what a photo shows. "${UNAVAILABLE_MARKER}" = a reaction or a deleted message: treat it as if nothing was said there. "${MISSING_TEXT_MARKER}" = a message whose words did not reach you: do not guess them; answer the readable turns and, if the missing words would change the answer (e.g. an address or product you need), ask the customer to repeat that one thing in a natural way. "${TRUNCATED_MARKER}" at the top = older turns omitted: the readable ones are the most recent. If the text alone does not identify the product, ask which product they mean instead of inventing one.`
      : ''
    // Only products this thread can be about go to the model; the full
    // catalogue stays on the server for re-grounding its answer below.
    const promptCatalogue = shortlistForPrompt({
      catalogue, productHint, adName, transcript,
      orderProductNames: [...openOrders, ...orders.past].map((o) => o.products),
    })
    console.log('[v0] ai-assist prompt catalogue:', promptCatalogue.length, 'of', catalogue.length, 'products')
    // What this part of the thread is about, before the model reads it. The
    // clicked ad opens a thread; once we have confirmed an order on it (or the
    // customer already holds its product) the ad is history, and the product
    // OUR OWN replies named since that confirmation is the subject. Adav
    // Ramloul (9 Oct): W23 ad on 20 Sep, delivered; a new comment on the Sun
    // Protection Sleeve reel on 8 Oct, our reply named the sleeve and his
    // colours; "Montagne blanche" + number -> "3 x Car Phone Holder - Rs 0".
    const adProduct = automated ? linkedAdProduct : matchProduct(productHint) ?? matchProduct(adName)
    const heldBefore = (p: { name: string } | null) => Boolean(p && orders.past.some((o) => matchName(o.products, [p], (x) => x.name)))
    const adConverted = Boolean(adProduct) && !sharedProductName && !enquiry.freshAd && (hasConfirmation || heldBefore(adProduct) || enquiry.restarted)
    const pitched = pitchedProducts(currentTranscript, catalogue)
    const pitchedOne = pitched.length === 1 ? pitched[0] : null
    // A click recorded on the new enquiry outranks a completed order, even if
    // their only message on the new click is "Price pls".
    const freshAdClick = Boolean(adProduct) && !adConverted && (enquiry.freshAd || enquiryOpenedByAdClick(currentTranscript))
    // Peace And Love (21 Oct): HeadBand tap, our reply pitched the Grip Tape,
    // and every later draft kept describing the Grip Tape. Our own replies
    // after the tap that name another product are a mix-up to correct.
    const currentCustomerTurns = enquiry.turns.filter((t) => t.from === 'customer')
    const customerSaid = normalise(currentCustomerTurns.map((t) => t.text).join(' '))
    const wrongPitch = adProduct && freshAdClick
      ? pitched.filter((p) => p.id !== adProduct.id && !customerSaid.includes(normalise(p.name))).map((p) => p.name)
      : []
    if (adConverted || pitchedOne) console.info('[ai-assist] thread subject', { ad: adProduct?.name ?? null, adConverted, pitched: pitched.map((p) => p.name) })
    // What the model may say about the subject product beyond name and price:
    // the team's saved lines, the supplier's 1688 listing, what our replies
    // already told other customers. Without this the caption was paraphrased
    // as if it were a spec sheet. The lookups never block a draft.
    const sharedProduct = sharedProductName ? matchProduct(sharedProductName) : null
    const subjectProduct = sharedProduct ?? (freshAdClick ? adProduct : null) ?? pitchedOne ?? (adConverted ? null : adProduct)
    const facts = subjectProduct
      ? await loadProductFacts(createAdminClient(), subjectProduct).catch((error) => {
          console.warn('[ai-assist] product facts unavailable', (error as Error)?.message)
          return null
        })
      : null
    const specGap: SpecGap | null = specAsk && subjectProduct && !coversTopic(facts, specAsk.topic)
      ? {
          productId: subjectProduct.id, productName: subjectProduct.name, topic: specAsk.topic, phrase: specAsk.phrase, canLookup: facts?.canLookup ?? false,
          unverified: (facts?.unverified ?? []).slice(0, 3).map((t) => `"${t.text.slice(0, 80)}" (${new Date(t.lastAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })})`),
        }
      : null
    if (specAsk) console.info('[ai-assist] spec question', { topic: specAsk.topic, phrase: specAsk.phrase, product: subjectProduct?.name ?? null, onFile: facts ? facts.catalogue.length + facts.listing.length + facts.told.length : 0, gap: Boolean(specGap) })
    const factsNote = productFactsPrompt({ productName: subjectProduct?.name ?? null, facts, ask: specAsk })
    // What the customer typed since our last confirmation, read by the CODE:
    // the place they named and the language they write in. The model read
    // "Amaury" on a line of its own as a surname and asked where to deliver
    // (Supramarien, 11 Oct) while the panel already had the order routed.
    // Exact names only - the typo pass turned "the amount" into The Mount. An
    // open order's address stands (holdLocality below), so nothing is offered
    // to the model then.
    const customerTextsSince = currentCustomerTurns.map((t) => t.text)
    const localityRows = (localities ?? []) as { name: string }[]
    const { texts: addressTexts, alreadyAsked: askedAddress } = addressConversation(enquiry.turns, localityRows)
    const addressText = addressTexts.join('\n')
    // "Working hours - Forest Side / after work - Eau Coulee": the rider comes
    // in the day, so the working-hours place is the address (S@b, 22 Oct).
    const openLocality = openOrders.find(o => o.locality)?.locality ?? null
    const currentAddress = openLocality ? addressConversation([{ from: 'customer', text: customerNow }], localityRows).texts.join(' ') : addressText
    const directedArea = explicitDestination(openLocality ? [currentAddress] : addressTexts, localityRows)
    const hoursPlace = workingHoursLocality(currentAddress
      .replace(/\s+\/\s+(?=(?:after|working|office|business|evening|weekend|apres|apre)\b)/gi, '\n'), localityRows.map((l) => l.name))
    const namedLocality = pinCheck
      ? (pinCheck.state === 'ready' ? localityRows.find((row) => row.name === pinCheck.locality) ?? null : null)
      : openOrders.some((o) => o.locality)
        ? null
        : (hoursPlace ? matchLocality(hoursPlace, localityRows, (l) => l.name, { allowAmbiguous: true })?.row ?? null : null)
          ?? (directedArea ? localityRows.find(row => row.name === directedArea) : null)
          ?? matchAddress(addressText, localityRows, (l) => l.name, { fuzzy: false })?.row ?? null
    if (hoursPlace) console.info('[ai-assist] working-hours place read from the customer text', { to: hoursPlace })
    // "Reunion" / "Riverside" alone name several places (riders got Petit
    // Raffray parcels on the Vacoas route): ask which one, never confirm on it.
    const ambiguousPlace = openOrders.some((o) => o.locality) || namedLocality ? null : ambiguousLocalityIn(addressText, localityRows, (l) => l.name)
    const ambiguityNote = ambiguousPlace
      ? `\n\nAMBIGUOUS LOCALITY: the customer wrote "${ambiguousPlace.name}", which is the name of several places we deliver to: ${ambiguousPlace.options.join(' / ')}. The locality is NOT known yet. Do NOT send the ORDER CONFIRMATION TEMPLATE and do not pick one yourself. Ask in one short line, in their language, which one they mean, naming the options (e.g. "${ambiguousPlace.options.join(' or ')}?"). Answer anything else they asked first. When they choose, return locality exactly as the option they chose, without the brackets (e.g. "${ambiguousPlace.options[0].replace(/\s*\(.*\)$/, '')}").`
      : ''
    if (ambiguousPlace) console.info('[ai-assist] ambiguous locality named', ambiguousPlace)
    // No exact locality in what they wrote, but an address: pick the best
    // predefined region from the street / landmark / neighbouring village
    // (hints and rider corrections first, then the grounded model). Only a
    // confident answer books; anything else becomes a question to the customer.
    const resolved =
      pinCheck || openOrders.some((o) => o.locality) || namedLocality || ambiguousPlace?.name === 'Bois Cheri' || !hasAddressSignal(addressText)
        ? null
        : await resolveLocality(addressText, localityRows, (hintRows ?? []) as LocalityHint[], {
            checkCorrection: hint => mayReuseDeliveryAddress(createAdminClient(), hint.delivery_id, hint.locality),
          })
    const resolvedLocality = resolved?.locality && resolved.confidence === 'high' ? matchLocality(resolved.locality, localityRows, (l) => l.name, { allowAmbiguous: true })?.row ?? null : null
    const unsureOptions = resolved && !resolvedLocality ? Array.from(new Set([...(resolved.locality ? [resolved.locality] : []), ...resolved.alternatives])).slice(0, 3) : []
    if (resolved) console.info('[ai-assist] locality resolved', { source: resolved.source, confidence: resolved.confidence, candidate: resolvedLocality?.name ?? null })
    if (resolved?.hintId) {
      const used = ((hintRows ?? []) as LocalityHint[]).find((h) => h.id === resolved.hintId)
      void supabase
        .from('locality_hints')
        .update({ hits: ((used as { hits?: number } | undefined)?.hits ?? 0) + 1, last_hit_at: new Date().toISOString() })
        .eq('id', resolved.hintId)
        .then(() => undefined, () => undefined)
    }
    const resolutionNote = resolvedLocality
      ? `\n\nDELIVERY LOCALITY: from the address the customer gave, the delivery locality is "${resolvedLocality.name}" (${resolved!.why}). Use exactly this name as locality and say it in the confirmation so they can correct it.`
      : unsureOptions.length && !ambiguousPlace
        ? `\n\nLOCALITY UNSURE: the address the customer gave does not clearly match one of our localities (${resolved!.why}). The best candidates are ${unsureOptions.join(' / ')}. Do NOT send the ORDER CONFIRMATION TEMPLATE and do not pick one yourself. Ask in one short line, in their language, which of these is their area (e.g. "${unsureOptions.join(' or ')}?"), or the nearest village/town if none fits. Answer anything else they asked first. When they answer, return locality exactly as the name they chose.`
        : resolved && !ambiguousPlace && !resolvedLocality
          ? `\n\nLOCALITY UNKNOWN: the address the customer gave ("${addressText.slice(0, 120).replace(/\s+/g, ' ')}") does not say which of our localities it is in. Do NOT send the ORDER CONFIRMATION TEMPLATE. Ask, in one short line in their language, for their village or town (region). Answer anything else they asked first.`
          : ''
    const language = customerLanguage(customerTextsSince.slice(-3))
    // For the team's own lines (missing-fact question, order invitation, the
    // mobile invitation): the customer's latest messages, else all of them,
    // else the language WE were already writing to them in - "6868850
    // Floreal" says nothing, but our opener to Geraldine was French - and
    // last the French-word test on the text the line is appended to.
    const businessTextsSince = enquiry.turns.filter((t) => t.from === 'business').map((t) => t.text)
    const threadLanguage = language ?? customerLanguage(customerTextsSince) ?? customerLanguage(businessTextsSince.slice(-2))
    // "Curepipe" alone: ask ONCE where exactly (the town has eight delivery
    // areas of its own). An area in the answer is the locality - the container
    // rule in matchAddress already prefers it; anything else keeps the town
    // and goes to notes, never a second question. Open orders keep their address.
    const areaAsk = namedLocality && !ambiguousPlace && !pinCheck ? broadTownAsk({ named: namedLocality, nameOf: (l) => l.name, businessTexts: businessTextsSince }) : null
    const askingArea = Boolean(areaAsk && !areaAsk.asked)
    const areaAnswerRaw = customerNow.trim().replace(/\s+/g, ' ')
    const areaAnswer = areaAsk?.asked && areaAnswerRaw && normaliseLocality(areaAnswerRaw) !== normaliseLocality(areaAsk.name) && !/^(ok|oui|yes|wi|d'accord|okay)\b/i.test(areaAnswerRaw) ? areaAnswerRaw.slice(0, 80) : null
    const areaNote = areaAsk && askingArea
      ? `\n\nAREA IN ${areaAsk.name.toUpperCase()}: the customer wrote "${areaAsk.name}", a large town with several delivery areas of its own (${areaAsk.options.join(' / ')}). The locality is not settled yet: do NOT send the ORDER CONFIRMATION TEMPLATE in this reply. Ask ONCE, in one short line in their language, where exactly in ${areaAsk.name} they are, naming three or four areas (e.g. "${areaAsk.options.slice(0, 4).join(', ')} or ${areaAsk.name} centre?"). Answer anything else they asked first. When they answer with one of these areas, return locality exactly as that area; a street, a landmark, "centre" or "don't know" means locality "${areaAsk.name}" with their words in notes as "Area: ...".`
      : areaAsk && areaAnswer
        ? `\n\nAREA IN ${areaAsk.name.toUpperCase()}: we already asked where exactly in ${areaAsk.name}; their answer ("${areaAnswer}") is not one of our delivery areas. Do NOT ask again. The locality is "${areaAsk.name}" and their answer goes in notes as "Area: ${areaAnswer}". Carry on with the order as normal.`
        : ''
    if (areaAsk) console.info('[ai-assist] broad town', { town: areaAsk.name, asked: areaAsk.asked, answer: areaAnswer })
    if (namedLocality || language) console.info('[ai-assist] read from the customer text', { namedLocality: namedLocality?.name ?? null, language })
    const adHistoryForPrompt = adHistory.map((h) => ({
      adName: h.adName, product: h.product, clickedAt: h.clickedAt,
      ordered: Boolean(h.product) && [...orders.past, ...openOrders].some((o) => matchName(o.products, [{ name: h.product as string }], (x) => x.name)),
    }))
    const system = buildAssistSystemPrompt({ pageName: body.pageName, productHint, sharedProductName, adName, adPost, adConverted, adClickedAt: adClicks.currentClickedAt, freshAdClick: freshAdClick, wrongPitch, adHistory: adHistoryForPrompt, pitchedProduct: pitchedOne?.name ?? null, catalogue: promptCatalogue, businessContext, deliveryFacts, nextDelivery, knownName, knownPhone, knownPhoneSource, knownLocality: onFile?.locality ?? null, namedLocality: namedLocality?.name ?? null, customerLanguage: language, openOrders, pastOrders: deliveredOrders, afterSales, hold }) + attachmentNote + factsNote + ambiguityNote + resolutionNote + areaNote
      + '\nA delivery destination must be supported by the customer. BBassin, B. Bassin and Bbasssin mean Beau Bassin. Bassin is a different locality. A street or a workplace mention alone does not change a delivery address. Never invent a missing area or choose between two unresolved destinations.'

    // nullable(), not optional() - OpenAI strict mode requires every key present.
    const schema = z.object({
      reply: z.string().describe('The message to send to the customer now.'),
      customerName: z.string().nullable(),
      phone: z.string().nullable(),
      phone2: z.string().nullable(),
      locality: z.string().nullable(),
      productName: z.string().nullable(),
      ...(automated ? { customerRequestedProduct: z.string().nullable().describe('The latest product the customer explicitly asks about or wants to buy in the current enquiry, quoted verbatim from the customer, even when it is not listed or differs from the clicked ad. Null if they did not name a product. A quantity or packaging unit for the current advertised item, e.g. “1 bucket” on a Waterproof Sealer ad, is not a new product name. Ignore past orders, products they rejected, and business messages. For example, if they wrote "mo le smart 8", return "smart 8".') } : {}),
      qty: z.number().int().min(1).max(50),
      notes: z.string().nullable().describe('Delivery instructions, special requests, and the chosen option when the product lists options, as "Colour: Black" or "Colours: Black, White, Blue".'),
      intent: z.enum(['price_enquiry', 'ready_to_order', 'delivery_question', 'complaint', 'other']),
      readyToOrder: z.boolean(),
      missing: z.array(z.enum(['product', 'name', 'phone', 'locality'])),
    })

    const generate = () =>
      withStandbyModel((model) =>
        generateText({
          model,
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(25_000),
          // Whatever any input carried, the body the providers parse holds no
          // unpaired surrogate (their 400 is "Invalid body: failed to parse JSON value").
          system: wellFormed(system),
          messages: [
            {
              role: 'user',
              content: wellFormed(`Conversation so far (newest last):\n\n${restartedEnquiry && !afterSales ? currentTranscript : transcript}\n\nWrite the reply to send now and extract the order details.`),
            },
          ],
          experimental_output: Output.object({ schema }),
        }),
      )
    // A thin, ad-less opener ("Can I get more info on this?") occasionally yields an
    // object that fails the schema; one retry recovers it far more often than it costs.
    let out: z.infer<typeof schema>
    let servedBy: StandbyTier
    // What one draft costs: the catalogue and 25 turns go in, a short JSON comes out.
    // `prefix` fingerprints the invariant rules block (the part OpenAI can cache
    // across threads): a changing value here means something per-thread leaked
    // into the rules and `cached` will read 0.
    const prefixHash = createHash('sha1').update(system.slice(0, 13_000)).digest('hex').slice(0, 8)
    const logUsage = (tier: StandbyTier, usage: { inputTokens?: number; outputTokens?: number; inputTokenDetails?: { cacheReadTokens?: number } } | undefined, attempt: number) =>
      console.info('[ai-assist] usage', { tier, attempt, input: usage?.inputTokens ?? null, cached: usage?.inputTokenDetails?.cacheReadTokens ?? null, output: usage?.outputTokens ?? null, systemChars: system.length, transcriptChars: transcript.length, prefix: prefixHash })
    try {
      const first = await generate()
      out = first.value.experimental_output
      servedBy = first.tier
      logUsage(first.tier, first.value.usage, 1)
    } catch (first) {
      const name = (first as { name?: string })?.name ?? ''
      if (!/NoObjectGenerated|JSONParse|TypeValidation/i.test(name)) throw first
      console.warn('[ai-assist] structured output failed once, retrying', { name })
      const second = await generate()
      out = second.value.experimental_output
      servedBy = second.tier
      logUsage(second.tier, second.value.usage, 2)
    }

    // Re-ground the model's guesses against the real catalogue. On a FRESH LEAD
    // the ad the customer clicked outranks the model when their own words never
    // touch the product the model picked (Roshni, 16 Sep: "2 pou moi a Mare Tabac"
    // on a Magnetic Window Cleaner ad was drafted as 2 x Cat Cardboard Cutter).
    // "Touch" is by word, not by full name: "ems massager" names the EMS Foot
    // Massager (16 Sep: that thread's older Whitening Toothpaste ad was wrongly
    // swapped in). After-sales never uses the ad - the customer holds the item
    // they describe, and a past order for the model's pick is proof enough.
    // Only the customer's words SINCE our last confirmation count as naming a
    // product: the confirmed order's name is history, not this turn's ask.
    const customerWords = new Set(customerSaid.split(/\s+/))
    const modelProduct = matchProduct(out.productName)
    // By the catalogue name or by any other name the item goes by.
    const nameTokens = (label: string) => normalise(label).split(/\s+/).filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !['b1g1', 'set', 'pcs', 'the', 'and', 'with', 'for'].includes(t))
    // How many catalogue rows a word belongs to. A word only ONE product carries
    // ("headband" -> Bluetooth HeadBand) names it on its own; Chitra (21 Oct)
    // wrote "Need headband only" and the two-word rule let her August Grinding
    // Head ad win the order while the reply talked about the headband.
    const tokenOwners = new Map<string, Set<string>>()
    for (const p of catalogue) for (const label of [p.name, ...(p.aliases ?? [])]) for (const t of nameTokens(label)) tokenOwners.set(t, (tokenOwners.get(t) ?? new Set()).add(p.id))
    const customerNamesIt = (p: { id?: string; name: string; aliases?: string[] } | null) => {
      if (!p) return false
      return [p.name, ...(p.aliases ?? [])].some((label) => {
        const tokens = nameTokens(label)
        const hit = tokens.filter((t) => customerWords.has(t))
        if (tokens.length > 0 && hit.length >= Math.min(2, tokens.length)) return true
        return hit.some((t) => t.length >= 5 && (tokenOwners.get(t)?.size ?? 0) === 1)
      })
    }
    const decided = decideProduct({ modelProduct, adProduct, adConverted, pitched, afterSales, adGreeted: freshAdClick, customerNamesIt: (p) => customerNamesIt(p), heldBefore })
    const extractedProduct = typeof out.customerRequestedProduct === 'string' ? out.customerRequestedProduct : null
    const currentAdProduct = freshAdClick || commentPostId ? adProduct : null
    const salesRequest = automated && !afterSales
      ? resolveSalesRequest(currentCustomerTurns.filter((t) => !isAdClickGreeting(t.text)).map((t) => t.text).reverse(), extractedProduct, catalogue, sharedProduct ? null : currentAdProduct)
      : null
    const modelSalesProduct = automated && out.productName ? exactSalesProducts(out.productName, catalogue) : []
    const latestNamed = !automated && modelProduct && customerNamesIt(modelProduct) ? modelProduct : null
    const consentedProduct = consent.productId ? catalogue.find((entry) => entry.id === consent.productId) : null
    const currentProduct = salesRequest?.detail ? null : salesRequest?.product ?? latestNamed
      ?? (automated ? sharedProduct ?? currentAdProduct ?? consentedProduct : consentedProduct ?? sharedProduct ?? currentAdProduct)
      ?? pitchedOne ?? (!returning && !adConverted ? adProduct : null)
    const strictSale = !afterSales && (requireConsent || consent.priceQuestion)
    const existingProduct = existingChange ? matchProduct(liveOrders[0]?.products) : null
    const threadProduct = salesRequest?.product ?? (afterSales ? decided.product : sharedProduct ?? (enquiry.freshAd && !customerNamesIt(modelProduct) ? adProduct : null) ?? decided.product)
    // 24 Nov: the strict chain alone left `product` empty on "Cash", "On delivery",
    // a phone number or "this one" sent after our own quote of the clicked ad
    // (121 "matched no catalogue product" holds in a day). The thread's subject
    // still stands for the AI; the sales scope below decides whether that subject
    // is grounded and promoted today, so nothing is sold on the fallback alone.
    const product = existingChange
      ? (wantsDifferentItem(customerNow) ? salesRequest?.product ?? latestNamed ?? existingProduct : existingProduct)
      : strictSale || (automated && !afterSales && (currentAdProduct || salesRequest?.detail)) ? currentProduct ?? (!salesRequest?.detail ? threadProduct : null)
        : threadProduct
    const invitationProducts = consent.invitation ? pitchedProducts(`Business: ${consent.invitation}`, catalogue) : []
    const consentMatchesProduct = (!consent.productId || consent.productId === product?.id)
      && (!consent.invitation || (invitationProducts.length === 1 && invitationProducts[0].id === product?.id))
    if (decided.source !== 'model' && (modelProduct || product)) console.info('[ai-assist] product decided', { source: decided.source, model: modelProduct?.name ?? null, product: product?.name ?? null })
    // Localities get typo tolerance and Mauritian shorthand ("Cpe", "Vallee des
    // pretres"); products keep the strict matcher because a near-miss there is money.
    const modelLocality = matchLocality(out.locality, (localities ?? []) as { name: string }[], (l) => l.name)?.row ?? null
    // An order already has an address the customer chose. Naming another place
    // ("I live at rose hill", "I work at ebene") explains where they are; it
    // does not re-route the parcel. Hold the order's address unless they
    // actually ask for delivery somewhere else. A fresh lead has no open order,
    // so the place they mention is still the one we deliver to.
    const holdLocality = Boolean(openLocality && !hoursPlace && !directedArea && !asksDeliveryAt(currentAddress, out.locality))
    const recordLocality = onFile?.locality ? matchLocality(onFile.locality, localityRows, l => l.name)?.row ?? null : null
    let addressReview: AddressReview | null = null
    if (pinCheck?.state === 'ready' && namedLocality) {
      addressReview = { status: 'verified', source: 'pin', locality: namedLocality.name, reason: 'WhatsApp location and delivery area checked' }
    } else if (holdLocality && openLocality) {
      const kept = matchLocality(openLocality, localityRows, l => l.name, { allowAmbiguous: true })?.row
      if (kept) addressReview = { status: 'verified', source: 'open', locality: kept.name, reason: 'Existing order destination' }
    } else if (!afterSales && !pinCheck && !askingArea) {
      const texts = openLocality ? [currentAddress] : addressTexts
      const named = openLocality ? matchAddress(currentAddress, localityRows, l => l.name, { fuzzy: false })?.row : namedLocality
      addressReview = await reviewAddress({
        texts, rows: localityRows, proposed: modelLocality?.name ?? null, named: named?.name ?? null,
        resolved, ambiguous: ambiguousPlace, workingHours: hoursPlace,
        record: openLocality ? null : recordLocality?.name, temporary: !openLocality && onFile?.addressNeedsReview,
      }, async () => {
        if (!product || hold || (!named && !hasAddressSignal(texts.join('\n')) && !out.readyToOrder)) {
          return { locality: null, confidence: 'low', alternatives: [], source: 'none', why: 'No delivery decision needed.' }
        }
        return resolveLocalityWithModel(texts.join('\n'), localityRows, { timeoutMs: 6000 })
      })
    }
    // Include the independent read in the stale-message guard.
    if (whatsappContext) await assertWhatsAppDraftContextCurrent(whatsappContext)
    // A change to a count is neither an exchange nor a new sale. A single
    // matching line allows a question about the total, never a write or
    // assurance that the quantity, price or van load has already changed.
    if (!afterSales && (twoInsteadOfOne(customerNow) || twoInsteadOfOne(lastCustomerText)) &&
        (body.channel === 'messenger' || body.channel === 'whatsapp')) {
      const row = liveOrders.length === 1 ? liveOrders[0] : null
      const clear = row?.qty === 1 && orderPhones.length === 1 && twoInsteadOfOne(customerNow) &&
        !sharedProductName && !deliveryPin && !messageHold && !isAddition && !specAsk &&
        Array.isArray(variantRows) && product && row.products?.trim().toLowerCase() === product.name.trim().toLowerCase() &&
        !product.is_b1g1 && !setSize(product) && !product.has_variants && !product.variants.length &&
        !/\b(?:b1g1|pack|set|pair|free)\b/i.test(product.name) &&
        !wrongPitch.length && !salesRequest?.detail && out.intent !== 'complaint'
      const detail = 'Check the existing order and the requested total before changing the quantity.'
      return NextResponse.json({
        success: true, servedBy, readyToOrder: false, addition: false, intent: 'other', afterSales: false,
        quantityCorrection: true, order: null, replyOnly: Boolean(clear), missing: [], deliveryOptions,
        salesScope: clear ? { kind: 'support' } : { kind: 'review', detail },
        notice: clear ? standbyNotice(servedBy) : detail,
        reply: !clear ? '' : prefersFrench(customerNow, threadLanguage)
          ? 'Vous souhaitez deux articles en tout au lieu d’un sur votre commande en cours, c’est bien ça ?'
          : 'Just to check, you’d like two in total instead of one on your existing order, correct?',
      })
    }
    const locality = afterSales
      ? (holdLocality ? localityRows.find(l => l.name === addressReview?.locality) : null) ?? modelLocality ?? namedLocality ?? resolvedLocality ?? recordLocality
      : localityRows.find(l => l.name === addressReview?.locality) ?? null
    // Asked, and the answer is not one of our areas: the town stays and the
    // answer rides on the row, whether or not the model wrote it into notes.
    if (areaAsk && areaAnswer && locality && normaliseLocality(locality.name) === normaliseLocality(areaAsk.name)) {
      const have = normaliseLocality(out.notes ?? '')
      if (!have.includes(normaliseLocality(areaAnswer))) {
        out.notes = [out.notes?.trim(), `Area: ${areaAnswer}`].filter(Boolean).join(' | ')
        console.info('[ai-assist] area answer kept in notes', { town: locality.name, areaAnswer })
      }
    }

    // Trust a regex over the model for phone numbers: the transcript is the
    // source of truth and a digit-perfect match matters more than fluency.
    const phone = extractPhone(out.phone ?? '') ?? knownPhone ?? null
    const phone2 = extractPhone(out.phone2 ?? '') ?? extractLandlines(out.phone2 ?? '')[0] ?? null

    let qty = Math.min(Math.max(1, out.qty || 1), 50)
    // qty is UNITS (a Set of 3 booked as 3). The customer's own words decide
    // how many sets: "3 pairs" / "2 black, 1 cream" are the pieces of ONE set,
    // only "2 sets" multiplies - the model booked 3 sets (Rs 1,425) on 39
    // sleeve sends in 14 days when the customer wanted one.
    const modelQty = qty
    const setFix = product ? setUnits({ modelQty: qty, setSize: setSize(product), customerTexts: customerTextsSince }) : null
    if (setFix && setFix !== qty) {
      console.info('[ai-assist] set product quantity from the customer text', { product: product?.name, modelQty: qty, units: setFix })
      qty = Math.min(setFix, 50)
    }
    // Keep the approved drop for an existing order. A rider proposal alone never sets it.
    const currentDrop = !afterSales && !restartedEnquiry && !enquiry.freshAd && liveOrders.length === 1 &&
      liveOrders[0].originalDeliveryDate !== liveOrders[0].deliveryDate ? liveOrders[0].deliveryDate : null
    const delivery = { date: currentDrop ?? deliveryOptions[0] }

    // Product + phone + locality known = the reply is decided, not drafted. The
    // model still asked "confirm the contact number?" on WhatsApp threads where the
    // number is the line they write from; the team's confirmation is built here.
    let reply = (out.reply || '').trim()
    let readyToOrder = out.readyToOrder
    let missing = out.missing ?? []
    let notice = standbyNotice(servedBy)
    // The prose must say what the order says: "3 x ... - Rs 1,425" written for
    // what is now one set reads "1 x ... - Rs 475".
    if (product && qty !== modelQty) {
      reply = restateSetCount(reply, { productName: product.name, setSize: setSize(product), fromQty: modelQty, toQty: qty, fromAmount: priceFor(product, modelQty), toAmount: priceFor(product, qty) })
    }

    const option = product ? productOptions(product) : null
    const fixedColour = product && !afterSales ? readColourExceptions(businessContext).fixedColourFor(product.name) : null
    const catalogueColours = option?.label === 'colour' ? option.values : []
    const localityNames = localityRows.map((row) => row.name)
    const cleanCustomer = removeLocalityMentions(customerNow, localityNames)
    const cleanPrevious = removeLocalityMentions(previousReply, localityNames)
    // Faadhil (25 Nov): "Port Louis, Route des Pamplemousses, before 1200, Patisserie
    // Puit d'Amour" booked as locality "Port Louis" with empty notes - the rider got
    // nothing. The street / landmark / time the customer wrote rides on the order.
    if (locality && !afterSales && !existingChange) {
      // A street, landmark, building or number - not just "deliver" ("you can deliver on late
      // afternoon" is a time note, already kept in notes by the model).
      const ADDRESS_DETAIL = /\b(?:road|rd|street|str|lane|ln|ave|avenue|morcellement|morc|cite|camp|near|pres|kot|lakaz|residence|res|apt|appartement|appt|batiment|bloc|block|route|rte|royal|coastal|lot|impasse|allee|ruelle|chemin|village|quartier|hospital|school|ecole|church|eglise|mosque|temple|shop|boutique|station|mall|pharmacy|clinic)\b|\bno\.?\s?\d|\d+\s*[a-z]?\s+(?:rue|route|avenue|road|lane|street)/i
      const addressLine = addressTexts
        .filter((text) => (hasAddressSignal(text) && ADDRESS_DETAIL.test(text)) || /\bch[aâ]teaux?\s+neuf\b/i.test(text))
        .map((text) => text.replace(/\+?\d[\d\s.-]{6,}\d/g, ' ').replace(/\s+/g, ' ').trim())
        .filter((text) => normaliseLocality(removeLocalityMentions(text, localityNames)).replace(/[^a-z0-9]/g, '').length >= 4)
        .join(' | ')
        .slice(0, 200)
      const noted = normaliseLocality(out.notes ?? '')
      if (addressLine && !noted.includes(normaliseLocality(addressLine).slice(0, 40))) {
        out.notes = [out.notes?.trim(), `Address: ${addressLine}`].filter(Boolean).join(' | ')
        console.info('[ai-assist] address text kept in notes', { locality: locality.name, chars: addressLine.length })
      }
    }
    const fixedDecision = fixedColour ? fixedColourDecision({
      customer: cleanCustomer, previousReply: cleanPrevious, fixed: fixedColour, catalogueColours,
      reply: removeLocalityMentions(reply, localityNames), notes: out.notes, language: threadLanguage, setSize: product ? setSize(product) : null,
    }) : null
    const ambiguousColour = !afterSales && !fixedColour && catalogueColours.length > 1 && acknowledgesColourList(cleanCustomer, cleanPrevious, catalogueColours)
    const colourHold = Boolean(fixedDecision?.hold || ambiguousColour)
    if (fixedDecision) out.notes = fixedDecision.notes || null
    if (fixedDecision?.replacement) reply = fixedDecision.replacement
    if (ambiguousColour && option) reply = optionQuestion(option, product ? setSize(product) ?? 0 : 0)
    if (colourHold) {
      readyToOrder = false
      missing = []
    }

    // THE TEXT DECIDES WHAT THE ORDER SAYS. The model may legitimately write
    // another day from DELIVERY DAYS AVAILABLE ("Saturday 10 October" because
    // the customer asked for Saturday) while the order JSON kept the default -
    // Salonee, 7 Oct: the panel said Friday, the message said Saturday, the
    // agent fixed the panel by hand. Only a day we actually deliver on counts.
    const statedDate = dateStatedIn(reply, deliveryOptions)
    if (statedDate && statedDate !== delivery.date && !currentDrop) {
      console.info('[ai-assist] delivery date follows the reply text', { from: delivery.date, to: statedDate })
      delivery.date = statedDate
    }
    // The generated reply is never evidence for a missing customer address.

    // An after-sales message (fault / exchange / return) is never a sale: the code
    // decides, not the model's intent field, so an ORDER confirmation can never
    // overwrite it. Nor is a turn the gate holds (a question, a complaint, a
    // cancellation). Automatic stock holds are applied separately by the Agent.
    // 585 of 889 active products carry no selling price (price 0, no set
    // price). Confirming one books a Rs 0 order - never: the agent sets the
    // price first, and the customer is told the team will confirm it.
    const unpriced = Boolean(product) && priceFor(product, qty) <= 0
    if (unpriced && product) notice = `"${product.name}" has no selling price in the catalogue (Rs 0) - the order cannot be confirmed until the price is set.`
    // An explicit add-on may also contain a question about the same product.
    const additionAgreed = hold === 'question' && openOrders.length > 0 && isAddition && Boolean(product) && statesOrderAddition(reply)
    const waitingForConsent = strictSale && (consent.priceQuestion || clarifyOpenOrder || !consent.consent || !product || !consentMatchesProduct)
  if (waitingForConsent) console.info('[ai-assist] consent', { consent: consent.consent, priceQuestion: consent.priceQuestion, consentProduct: consent.productId, product: product?.name ?? null, consentMatchesProduct, clarifyOpenOrder, requireConsent, returning, acknowledgement, turns: enquiry.turns.map((t) => `${t.from[0]}:${t.text.slice(0, 32)}`) })
    const turnHold = waitingForConsent ? hold ?? 'no_intent' : additionAgreed ? null : hold
    if (additionAgreed && !waitingForConsent) console.info('[ai-assist] question beside an agreed addition, booking proceeds', { text: customerNow.slice(0, 80) })
    const allKnown = Boolean(product && phone && locality && delivery.date) && out.intent !== 'complaint' && !afterSales && !turnHold && !unpriced && !colourHold

    // EXCHANGE, SAME LADDER AS A SALE. The delivered order already holds product,
    // phone and locality, so the only unknown is the day: the one the customer
    // named ("Pls come on Saturday") when we deliver then, else the next delivery
    // day - exactly what a sale does. The confirmation is built here, and the
    // panel gets an exchange prefill (Rs 0, faulty unit collected) instead of a
    // second sale of the same item (Preety, 15 Sep).
    // Newest delivered order first: "I ordered on Sunday" points at the latest one.
    const pastNewestFirst = [...deliveredOrders].sort((a, b) => (b.deliveryDate ?? '').localeCompare(a.deliveryDate ?? ''))
    const sameItemSource = product ? pastNewestFirst.find((o) => matchName(o.products, [product], (p) => p.name)) ?? null : null
    // TRADE-IN, NOT EXCHANGE - decided by the customer's WORDS, never by which
    // rows happen to be reachable: the wrong item was delivered (Vinaye got Grip
    // Tape for a Magnetic Window Cleaner) or they ask to swap for another model.
    // The delivered item comes back, the named one goes out, and the money is the
    // house rule from lib/orders/follow-up: credit = what they paid, only the
    // difference changes hands. A plain fault ("this apparatus is not working") is
    // an EXCHANGE of the item they name or the ad's item - even when its order row
    // is already delivered and out of reach (Luhmun, 16 Sep: his vacuum cleaner was
    // priced as a trade-in against an unrelated Aluminium Tape order).
    const isTradeIn = Boolean(afterSales && product && !sameItemSource && pastNewestFirst.length > 0 && wantsDifferentItem(lastCustomerText))
    const exchangeSource = !afterSales ? null : isTradeIn ? pastNewestFirst[0] : sameItemSource ?? (product ? null : pastNewestFirst[0] ?? null)
    const exchangeProduct = isTradeIn ? product : product ?? (exchangeSource ? matchName(exchangeSource.products, catalogue, (p) => p.name) : null)
    const exchangeLocality = exchangeSource?.locality
      ? matchLocality(exchangeSource.locality, (localities ?? []) as { name: string }[], (l) => l.name, { allowAmbiguous: true })?.row ?? locality
      : locality
    const requestedDay = requestedDeliveryDay(lastCustomerText, upcomingDeliveryDates(mauritiusNow(), cutoff, scheme, holidays, 7, pinned))
    const exchangeDate = requestedDay ?? delivery.date
    const returnQty = Math.max(1, exchangeSource?.qty ?? 1)
    const tradeIn = isTradeIn && exchangeSource && exchangeProduct
      ? settle({ kind: 'trade_in', orderAmount: exchangeSource.amount, orderQty: exchangeSource.qty, returnQty, outValue: priceFor(exchangeProduct, qty), allowance: 0 })
      : null
    // Evidence they HOLD the item: its order row, any past order on this number,
    // or a fault they describe. A fresh lead asking "can I return it if it
    // breaks?" has none of these and gets no confirmation.
    const holdsItem = Boolean(exchangeSource || pastNewestFirst.length > 0 || reportsFault(lastCustomerText))
    const exchangeReady = Boolean(afterSales && holdsItem && exchangeProduct && phone && exchangeLocality && exchangeDate)
    if (afterSales) {
      readyToOrder = exchangeReady
      if (exchangeReady && exchangeProduct) {
        reply = tradeIn && exchangeSource
          ? enforceTradeInReply({ reply, outLine: `${qty} x ${exchangeProduct.name}`, returnProductName: exchangeSource.products?.trim() || 'item you received', deliveryDate: exchangeDate, money: { credit: tradeIn.credit, amount: tradeIn.amount } })
          : enforceExchangeReply({ reply, productName: exchangeProduct.name, deliveryDate: exchangeDate })
        missing = []
      } else {
        missing = (['product', 'phone', 'locality'] as const).filter((k) => (k === 'product' ? !exchangeProduct : k === 'phone' ? !phone : !exchangeLocality))
      }
      console.info('[ai-assist] after-sales thread', { kind: isTradeIn ? 'trade_in' : 'exchange', ready: exchangeReady, requestedDay, source: exchangeSource?.deliveryDate ?? null, door: tradeIn?.amount ?? 0, text: lastCustomerText.slice(0, 80) })
    }
    // A colour (or other option) the product offers is never one of the three
    // facts that place the order - it is confirmed first and recorded in notes.
    // Chosen = the model wrote a listed value into notes; only the notes count,
    // because the customer's own words may name a colour they do NOT want
    // ("others colors than black") and that preference belongs in notes too.
    const askOption = option && !(fixedColour && option.label === 'colour') && !mentionsOption(out.notes, option) ? option : null
    // The product is already on a live open order and the customer is not
    // asking for more of it: "3 devenrent colour plz" (Mamzelle Da, 11 Oct)
    // changes THAT order. No second confirmation and no new order - the reply
    // states the change and the panel / the agent write it to the open row.
    const changedOrder = allKnown && product
      ? openOrderChangedInPlace({ openOrders, today: todayInMauritius(), productId: product.id, qty, customerNow, productIdOf: (name) => matchName(name, catalogue, (p) => p.name)?.id ?? null })
      : null
    if (changedOrder && product) {
      const rest = withoutConfirmation(reply).trim()
      reply = rest || openOrderChangeReply({ productName: product.name, qty, setSize: setSize(product), deliveryDate: changedOrder.deliveryDate, notes: out.notes })
      readyToOrder = false
      missing = []
      console.info('[ai-assist] open order changed in place, confirmation withheld', { order: changedOrder.id ?? null, deliveryDate: changedOrder.deliveryDate, keptModelText: rest.length > 0, text: customerNow.slice(0, 80) })
    } else if (allKnown && product) {
      // The line names the place whenever the order goes to the address on
      // file - whether the code filled it or the model echoed it from KNOWN
      // FACTS (Marie-Ange's draft said "5253 8118" but not Sodnac). A place
      // the customer named in this chat is theirs, not "the same as last time".
      const toRecordAddress = addressReview?.source === 'history' && !!recordLocality
      const fromRecord = onFile && phone === onFile.phone ? { phone, locality: toRecordAddress ? recordLocality!.name : null } : null
      const statedRegion = regionStatedIn(reply, localityNames)
      const rebuild = !openOrders.length && (pinCheck?.state === 'ready' ||
        (modelLocality && locality?.name !== modelLocality.name) || (statedRegion && statedRegion !== locality?.name))
      const enforced = enforceConfirmationReply({ reply: rebuild ? '' : reply, productName: product.name, qty, amount: priceFor(product, qty), deliveryDate: delivery.date, openOrders, isAddition, askOption, setSize: setSize(product), onFile: fromRecord })
      if (enforced) {
        console.info('[ai-assist] replaced model reply with confirmation', { askedForPhone: asksForPhoneNumber(reply), addition: openOrders.length > 0 && isAddition, askedOption: Boolean(askOption) })
        reply = enforced
      }
      if (!openOrders.length && locality && containsConfirmationTemplate(reply)) {
        reply = includeDeliveryArea(reply, locality.name, threadLanguage)
      }
      // Booked on a fixed line: the order stands on it, and the rider is
      // offered a mobile in one line under the first confirmation - never on
      // an addition, never as a condition, never asked again, and not twice
      // when the model already wrote the invitation itself. The language
      // comes from the model's own words when the customer typed only digits
      // ("6868850 Floreal"): it answered the French opener in French even
      // though the enforced template replaced that text.
      const mentionsMobile = /\b(mobile|portable|cellulaire|cell(?:phone)?)\b/i.test(reply)
      if (knownPhoneSource === 'landline' && phone === typedLandline && !phone2 && !openOrders.length && containsConfirmationTemplate(reply) && !mentionsMobile) {
        reply = `${reply}\n\n${mobileAlsoLine(prefersFrench([customerNow, withoutConfirmation(out.reply || '')].join('\n'), threadLanguage))}`
        console.info('[ai-assist] confirmation on a fixed line, mobile invited', { phone, language: threadLanguage })
      }
      if (fixedColour && (containsConfirmationTemplate(reply) || statesOrderAddition(reply))) {
        if (!reply.toLowerCase().includes(fixedColour.toLowerCase())) {
          reply = `${reply}\n\n${fixedColourReply(fixedColour, threadLanguage, 'inform', setSize(product))}`
        }
      }
      readyToOrder = true
      missing = []
    }

    // The model wrote the confirmation on a turn that must not have one. Measured
    // 5-8 Oct: 10 drafts carried the template with the phone or the locality
    // still missing (agents replaced them with "contact number?" / "where do
    // you want your products to be delivered at?"), and more on questions and
    // complaints. The template is cut out; what the model wrote around it is
    // kept, and the team's own question for the missing fact is appended.
    if (!afterSales && !allKnown && containsConfirmationTemplate(reply)) {
      const lacking: MissingFact[] = [
        ...(!product ? (['product'] as const) : []),
        ...(!phone ? (['phone'] as const) : []),
        ...(!locality ? (['locality'] as const) : []),
      ]
      const rest = withoutConfirmation(reply)
      // Nothing is missing on the record path, so the team's missing-fact
      // question has nothing to ask; the pitch and "would you like to order?"
      // stand in when the model wrote only the template.
      // The language of the thread, not of the latest line alone: "6868850
      // Floreal" says nothing, and the model's kept French was followed by
      // an English question (Geraldine, 12 Oct).
      const languageText = [customerNow, rest].join('\n')
      // The town is known, only the area is asked for: the generic "where to
      // deliver?" would be a second question about the same thing.
      const askFacts = askingArea ? lacking.filter((f) => f !== 'locality') : lacking
      const ask = askFacts.length
        ? missingFactsQuestion(askFacts, languageText, threadLanguage)
        : !lacking.length && turnHold === 'no_intent' && product && !rest ? orderInvitation(product.name, priceFor(product, 1), setSize(product), languageText, threadLanguage, Boolean(product.is_b1g1)) : ''
      reply = [rest, ask].filter(Boolean).join('\n\n')
      readyToOrder = false
      missing = lacking
      const reason = unpriced ? 'the product has no selling price in the catalogue' : turnHold ? `the customer's latest message is ${describeHold(turnHold)}` : lacking.length ? `${lacking.join(' and ')} still missing` : 'nothing is being ordered'
      if (!reply && !askingArea && addressReview?.status !== 'unresolved') notice = `The AI only produced an order confirmation, but ${reason} - write the answer yourself.`
      console.info('[ai-assist] confirmation withheld', { reason, hold: turnHold, lacking, unpriced, kept: rest.length > 0 })
    }
    // The area question leaves in THIS turn, whatever the model wrote around
    // it: on replay it answered "Contact number please" alone and the town
    // would have been asked about one message later.
    if (areaAsk && askingArea && !afterSales && !turnHold && !broadTownAsk({ named: namedLocality, nameOf: (l) => l.name, businessTexts: [reply] })?.asked) {
      const areas = areaAsk.options.slice(0, 4).join(', ')
      const line = prefersFrench([customerNow, reply].join('\n'), threadLanguage)
        ? `Où exactement à ${areaAsk.name} - ${areas} ou ${areaAsk.name} centre ?`
        : `Where exactly in ${areaAsk.name} - ${areas} or ${areaAsk.name} centre?`
      reply = [reply, line].filter(Boolean).join('\n\n')
      readyToOrder = false
      if (!missing.includes('locality')) missing = [...missing, 'locality']
      console.info('[ai-assist] area question appended', { town: areaAsk.name })
    }

    const french = prefersFrench(customerNow, threadLanguage)
    const supportOnly = !afterSales && !existingChange && !isAddition && (
      hold === 'delivery_status' || (waitingForConsent && (acknowledgement || (detailsAlreadyShared && !customerNow.includes('?'))))
    )
    const afterBookingSupport = waitingForConsent && turnHold === 'no_intent' && !supportOnly && !clarifyOpenOrder
      && (hasConfirmation || openOrders.length > 0) && !restartedEnquiry && !enquiry.freshAd
    // A customer may answer a quantity check and then send their locality.
    // Do not overwrite that count with a one-item pitch or a booking.
    const followUp = !afterSales && !existingChange && !isAddition && !openOrders.length && !supportOnly &&
      !afterBookingSupport && !colourHold && !askingArea && !pinCheck && !specGap && out.intent !== 'complaint' &&
      (!turnHold || turnHold === 'no_intent' || (turnHold === 'question' && consent.priceQuestion)) && (body.channel === 'messenger' || body.channel === 'whatsapp')
      ? setFollowUp({
          turns: enquiry.turns, product, needsInvitation: waitingForConsent || !allKnown, orderQty: allKnown ? qty : undefined, french,
          verified: Boolean(orders.complete && Array.isArray(variantRows) && product && !salesRequest?.detail && !wrongPitch.length &&
            (pitchedOne?.id === product.id || (freshAdClick && adRowProduct?.id === product.id))),
          competingProduct: () => namedSalesProducts(customerTextsSince.join(' '), catalogue).some(p => p.id !== product?.id),
          phone: knownPhone, locality: addressReview?.status === 'verified' ? locality?.name ?? null : null, day: deliveryOptions[0],
        }) : null
    const protectedTurn = Boolean(followUp) || waitingForConsent || supportOnly || (returning && Boolean(hold) && !additionAgreed)
    if (followUp) {
      readyToOrder = false
      if ('review' in followUp) {
        reply = ''
        notice = followUp.review
        missing = []
      } else {
        qty = followUp.qty
        reply = followUp.reply
        missing = followUp.missing
      }
    } else if (protectedTurn || existingChange) {
      readyToOrder = false
      missing = []
      if (supportOnly) {
        reply = hold === 'delivery_status'
          ? (liveOpenOrder && !enquiry.freshAd ? deliveryTimeAnswer(customerNow, french) : null)
            ?? (french ? 'Nous allons vérifier votre commande et revenir vers vous.' : 'We’ll check your existing order and get back to you.')
          : french ? 'Merci, c’est noté.' : 'Thanks, noted.'
      } else if (clarifyOpenOrder && turnHold === 'no_intent') {
        reply = french ? 'Est-ce pour la commande déjà en cours ou pour une nouvelle commande ?' : 'Is this about your existing order, or would you like to place a new one?'
      } else if (afterBookingSupport) {
        // MC Varun (25 Nov): order confirmed, then "I will pay on delivery. Rs475 for
        // both" was answered with "Which product are you asking about?". After our
        // booking a turn without new intent is support: the model's answer stands,
        // minus any confirmation template; never a fresh quote or a product question.
        const kept = withoutConfirmation(reply).trim()
        reply = kept || (french ? 'Merci, c’est noté.' : 'Thanks, noted.')
      } else if (waitingForConsent && turnHold === 'no_intent') {
        qty = product ? setSize(product) || 1 : 1
        const quote = product ? priceFor(product, qty) : 0
        reply = product && quote > 0
          ? orderInvitation(product.name, quote, setSize(product), customerNow, threadLanguage, Boolean(product.is_b1g1))
          : product ? '' : french ? 'De quel produit parlez-vous ?' : 'Which product are you asking about?'
      } else if (isOrderConfirmationMessage(reply) || isOrderConfirmation(reply) || statesOrderAddition(reply, { requireMoney: false })) {
        reply = ''
        notice = 'This turn did not authorize a new booking. Review the existing order before sending a reply.'
      }
    }

    if (automated && pinNeedsAreaPrompt && pinEvidence && !waitingForConsent) {
      const language = customerLanguage(pinEvidence.customerTexts.slice(-3)) ?? customerLanguage(turnsOf(transcript).filter((t) => t.from === 'business').slice(-2).map((t) => t.text))
      reply = askForPinLocality(language)
      readyToOrder = false
      missing = ['locality']
    }

    // A genuine ambiguity gets one short question. A non-answer cannot
    // confirm a guess, trigger a loop, or overwrite support / consent replies.
    const reviewNeeded = addressReview?.status === 'unresolved' && !afterSales && !protectedTurn &&
      !turnHold && !colourHold && !askingArea && !pinCheck && !!product && !unpriced && !specGap
    const clarifyingAddress = reviewNeeded && !askedAddress && !openOrders.length
    if (reviewNeeded) {
      readyToOrder = false
      if (!missing.includes('locality')) missing = [...missing, 'locality']
      if (clarifyingAddress) reply = areaQuestion(addressReview?.options ?? [], threadLanguage)
      else reply = ''
    }

    // Recheck the final text after substitutions. A matching draft field
    // alone cannot prevent an unsupported day from being sent in prose.
    if (currentDrop && conflictsWithDropDay(reply, currentDrop, liveOrders[0].originalDeliveryDate, deliveryOptions)) {
      return NextResponse.json({ success: false, error: 'The reply conflicts with the approved delivery day. Verify the date with Dispatch before replying.' }, { status: 409 })
    }

    let salesScope: SalesScope | undefined
    if (automated) {
      const support = supportOnly || afterBookingSupport || (clarifyOpenOrder && turnHold === 'no_intent') || ((openOrders.length > 0 || hasConfirmation) && !isAddition && !readyToOrder
        && (hold === 'cancel' || hold === 'thanks'
          || (liveOpenOrder && out.intent === 'delivery_question' && !salesRequest?.product)))
      // Asking "existing order or a new one?" is support; the words that made us
      // ask ("tw0 guns") are not a product problem to hold on.
      const clarifying = clarifyOpenOrder && turnHold === 'no_intent'
      const detail = clarifying ? null : salesRequest?.detail
        ?? (out.productName && !modelProduct && modelSalesProduct.length !== 1 && !salesRequest?.product ? 'The named product did not match the catalogue; do not fall back to the clicked ad.' : null)
      const draftProduct = modelSalesProduct.length === 1 ? modelSalesProduct[0] : modelProduct
      const codeQuoted = waitingForConsent && turnHold === 'no_intent' && !supportOnly && !clarifyOpenOrder
      const wrongDraftProduct = product && ((!codeQuoted && ((draftProduct && draftProduct.id !== product.id) || modelSalesProduct.length > 1))
        || namedSalesProducts(reply, catalogue).some((p) => p.id !== product.id))
      const shared = sharedProductName && product?.name === sharedProductName
      const usesAdSource = !salesRequest?.product && !shared && adProduct && adProduct.id === product?.id && !adConverted
      const refersToExistingItem = !salesRequest?.product || openOrders.some((order) => matchProduct(order.products)?.id === salesRequest.product?.id)
      const grounded = Boolean(salesRequest?.product || shared || usesAdSource || (product && pitchedOne?.id === product.id) || customerNamesIt(product))
      if (followUp && 'review' in followUp) salesScope = { kind: 'review', detail: followUp.review }
      else if (afterSales || (support && !detail && refersToExistingItem)) salesScope = { kind: 'support' }
      else if (detail || wrongDraftProduct || !product || !grounded) {
        salesScope = { kind: 'review', detail: detail ?? (wrongDraftProduct ? 'The draft refers to a different product from the customer’s enquiry.' : 'No exact active-ad product could be identified for this enquiry.') }
      } else {
        salesScope = {
          kind: 'offer', productId: product.id, productName: product.name, qty, amount: priceFor(product, qty),
          requiredAdId: usesAdSource || currentAdProduct?.id === product.id ? body.adId ?? null : null,
          ...(commentPostId ? { requiredPostId: commentPostId } : {}),
          labels: salesOfferLabels(product, catalogue),
        }
      }
    }

    // Quick Order preselects the first delivery option even on a price
    // enquiry. Only the server can identify that default. A proposed day
    // (even the same day), an existing order or a confirmation is never one.
    const dateEvidence = [lastCustomerText, out.reply, reply].join('\n')
    const quoteDefaultDate = automated && !!body.adId && (body.channel === 'messenger' || body.channel === 'whatsapp') &&
      orders.complete && orders.noOrderRows && !returning && !existingChange && !isAddition &&
      !protectedTurn && !colourHold && !afterSales && !readyToOrder && out.readyToOrder === false &&
      !pinCheck && !addressReview && !locality && !out.notes?.trim() && !phone2 &&
      product && product.id === adRowProduct?.id && !sharedProductName &&
      !currentDrop && !requestedDay && !statedDate && !requestedDeliveryDay(dateEvidence, deliveryOptions) &&
      !deliveryOptions.some(day => dateStatedIn(dateEvidence, [day])) &&
      !/\b(today|tomorrow|demain|demin|azordi|aujourd.hui)\b/i.test(dateEvidence) &&
      ![reply, out.reply || ''].some(text => isOrderConfirmationMessage(text) || isOrderConfirmation(text)) &&
      delivery.date && delivery.date === deliveryOptions[0] ? delivery.date : undefined

    return NextResponse.json({
      success: true,
      reply,
      servedBy,
      salesScope,
      quoteDefaultDate,
      notice,
      specGap: colourHold && fixedDecision?.replacement ? null : specGap,
      intent: afterSales ? 'complaint' : followUp ? 'other' : waitingForConsent && consent.priceQuestion ? 'price_enquiry' : waitingForConsent || colourHold ? 'other' : allKnown && readyToOrder ? 'ready_to_order' : out.intent,
      readyToOrder,
      // The CUSTOMER asked for a second item and the reply books it. The gate
      // books an addition only on this flag: the model saying "we'll add..." on
      // its own (Gervais, 15 Oct: an image, no words, "2 Stone Bath Mats") is not.
      addition: readyToOrder && isAddition && openOrders.length > 0,
      missing,
      afterSales,
      addressReview: addressReview ?? undefined,
      deliveryPinCheck: pinCheck ? { state: pinCheck.state, since: enquiry.turns[0]?.at } : undefined,
      order: protectedTurn || colourHold ? null : afterSales
        ? {
            // Exchange prefill: the delivered order's product and locality, no charge,
            // the faulty unit comes back with the rider. The panel creates it as
            // sales_type 'exchange' linked to the source row - never as a second sale.
            customerName: out.customerName?.trim() || body.customerName || '',
            contact1: phone ?? '',
            contact2: phone2 && phone2 !== phone ? phone2 : '',
            region: exchangeLocality?.name ?? '',
            productId: exchangeProduct?.id ?? null,
            productName: exchangeProduct?.name ?? '',
            // Trade-in: what goes out is the named item, and the door money is the
            // signed settlement (the server recomputes it from the source order).
            qty: tradeIn ? qty : 1,
            amount: tradeIn?.amount ?? 0,
            notes: out.notes?.trim() || '',
            deliveryDate: exchangeDate,
            salesType: tradeIn ? ('trade_in' as const) : ('exchange' as const),
            sourceDeliveryId: exchangeSource?.id ?? null,
          }
        : {
            customerName: out.customerName?.trim() || body.customerName || '',
            contact1: phone ?? '',
            contact2: phone2 && phone2 !== phone ? phone2 : '',
            region: locality?.name ?? '',
            // Null when nothing matched, so the form shows an empty picker rather
            // than a confidently wrong product.
            productId: product?.id ?? null,
            productName: product?.name ?? '',
            qty,
            amount: product ? priceFor(product, qty) : 0,
            notes: out.notes?.trim() || '',
            deliveryDate: delivery.date,
            salesType: 'sale' as const,
            sourceDeliveryId: null,
          },
      deliveryOptions,
      // Surfaced in the UI so the agent can see WHY a field is blank.
      unmatched: {
        product: !!out.productName && !product ? out.productName : null,
        // Only a place the customer actually named goes here (it is what the gate
        // holds on). A message with no address in it ("How can I order 1
        // please?", 21 Oct) is a normal "where to deliver?" question, not a hold.
        // A broad town being asked about ("Curepipe" -> which area?) is a known
        // row, not an unmatched one: the AI asks, the gate must not hold.
        locality: waitingForConsent || colourHold || pinCheck || locality || askingArea || clarifyingAddress || turnHold ? null
          : reviewNeeded ? addressReview?.reason : out.locality || ambiguousPlace?.name || null,
      },
    })
  } catch (error) {
    if (error instanceof WhatsAppDraftBlocked || error instanceof WhatsAppScopeError) {
      return NextResponse.json({ success: false, error: error.message, ...(error instanceof WhatsAppDraftBlocked ? { code: error.code } : {}) }, { status: error.status })
    }
    const err = error as { name?: string; message?: string; cause?: unknown; statusCode?: number; responseBody?: string }
    // Keep the message (never the transcript) so the Vercel log shows the real cause
    // instead of a blanket failure; the agent gets the same class of reason.
    console.error('[ai-assist] failed', { name: err?.name, message: err?.message, status: err?.statusCode, tiers: standbyTiersOf(err)?.map((t) => `${t.tier}: ${t.reason}`), body: typeof err?.responseBody === 'string' ? err.responseBody.slice(0, 300) : undefined })
    const reason = describeAssistFailure(err)
    return NextResponse.json({ success: false, error: reason }, { status: 500 })
  }
}
