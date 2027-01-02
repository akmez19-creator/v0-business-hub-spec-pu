import 'server-only'
import { jobReply, previousReplyId, salesView } from '@/lib/recruitment/sales-guard'
import { cancellationInHistory, recentSnapshot, salesHistoryView, sameHistory } from './history-check'
import { isCancellationRequest } from '@/lib/inbox/cancellation-review'
import { reviewMatches } from '@/lib/inbox/address-review'
import { claimedOrderQuantity } from '@/lib/inbox/quantity-change-review'
import { findCachedCustomerConversations, findHeldMessengerConversation, listCachedMessages, listSalesCachedMessages } from '@/lib/messenger/cache'
import { markMessengerRead } from '@/lib/messenger/store'
import { listContactsForScopes, listMessages, listSalesMessages, markRead } from '@/lib/whatsapp/store'
import { fromMessenger, fromWhatsApp, type UnifiedThread } from '@/lib/inbox/unified'
import { normaliseMessages, toTurns, type LeadMessage } from '@/lib/inbox/lead-actions'
import { auditedOrder, classifyReplyOrigin, words, type ReplyAudit } from '@/lib/inbox/reply-audit'
import { isOrderConfirmationMessage } from '@/lib/inbox/assist-prompt'
import { whatsappIdentity } from '@/lib/inbox/whatsapp-identity'
import { lastCustomerNumber, localDigits } from '@/lib/inbox/number-in-text'
import { linkedOpenOrders } from './store'
import { amendableOrders, differentRecipients, needsOrderDateReview } from '@/lib/inbox/ride-with'
import { localContactDigits } from '@/lib/orders/quick-order'
import { todayInMauritius } from '@/lib/business-date'
import { createAdminClient } from '@/lib/supabase/server'
import { metaRecentlyPaused } from '@/lib/facebook/rate-pause'
import {
  AI_AGENT_BUSINESSES, PRESENCE_WINDOW_MS, REPLY_WINDOW_MS, businessOfThread, capRemaining,
  type AgentConfig, type AssistSnapshot, type BusinessCode, type RunSummary, type SkipReason,
} from './contract'
import { ensureAiAgentUser } from './identity'
import { agentBaseUrl, mintAgentSession } from './session'
import { amendOrder, assistBody, createOrder, extensionBody, fetchCustomerRecord, fetchExtensionSettings, fetchQueues, requestAssist, sendReply, sendRequest, type AgentHttp, type AssistOrder, type AssistResponse } from './client'
import { amendmentBody, describeAmendmentPlan, matchesDestination, planAmendments, primaryOpenOrder, promisedDestinations, type AmendmentPlan } from './amendments'
import { queueThreads, selectCandidates, type Candidate } from './candidates'
import { readQueueHeads, type QueueHead } from './queue-heads'
import { assistContextChanged, decide, type AddOnTarget } from './gate'
import { verifySalesOffer } from './sales-offers'
import { productQuestion, QUESTION } from './product-question'
import { liveProductRule, reserveLiveQuestion } from './live-product-question'
import { candidatePhrase } from '@/lib/mega-ai/live-wording'
import { possibleClarification, recoveryCandidates, recoverProductQuestion } from './product-recovery'
import { reviewJobComments } from '@/lib/recruitment/comment-review'
import { reviewSalesHolds } from './held-review'
import { checkSalesAction } from './sales-policy'
import { updateFollowups } from './followups'
import { awaitProbe, holdKey, newProviderState, retryableHolds, scheduleProviderRecovery, servedByMainModel, takeProbe, type ProviderHold, type ProviderState } from './provider-retry'
import {
  claimInbound, claimProviderRetry, countDrafts, decidedInboundIds, expireReleases, failStaleClaims, finishRun, humanHolds, humanPresence, lastSentReplies, loadConfigs,
  mauritiusDayStartIso, pausedThreadKeys, providerHolds, providerTurnStillWaiting, releaseClaim, releasedHolds, settleAction, claimReleasedRetry, startRun,
} from './store'

export type PassOptions = {
  /** Only these businesses (a webhook wake names the one whose message landed). */
  businesses?: BusinessCode[]
  /** Stop starting new drafts after this long; the cron route allows 300s. */
  budgetMs?: number
  /** Threads drafted per pass at most. */
  limit?: number
  /** Drafts in flight at once (the OpenAI key is shared with the agents' inbox). */
  concurrency?: number
  /** Released holds (console "Re-run held") taken into this pass as candidates, newest first. */
  releasedLimit?: number
  /** Only the production cron may consider a previously held product question. */
  recoverProductQuestions?: boolean
  /** Separately enabled by the authenticated production schedule. */
  reviewHeld?: boolean
}

const THREAD_KEY = /^(messenger|whatsapp):(\d{5,30}):(\d{5,30})$/

/** The inbox thread behind an action row's key, read the way the Lead Desk reads it. Null when the channel cache no longer has it. */
async function threadFromKey(key: string, heldReview = false): Promise<UnifiedThread | null> {
  const [, channel, owner, customer] = THREAD_KEY.exec(key) ?? []
  if (channel === 'messenger') {
    const row = heldReview ? await findHeldMessengerConversation(owner, customer)
      : (await findCachedCustomerConversations({ pageId: owner, psid: customer }))[0]
    return row ? { ...fromMessenger(row), key } : null
  }
  if (channel === 'whatsapp') {
    const [row] = await listContactsForScopes([{ phoneNumberId: owner, waId: customer }])
    return row ? fromWhatsApp(row) : null
  }
  return null
}

type Inbound = { id: string; at: string | null; text: string | null }
type Transcript = { messages: LeadMessage[]; readVersion: string | null }

type BusinessTally = NonNullable<RunSummary['businesses'][BusinessCode]>

/**
 * One pass: sign in as the AI agent, read the queue the way the inbox does,
 * draft every waiting thread through /api/inbox/ai-assist, let the gate decide,
 * then act through the same routes a human's Send button calls. Everything the
 * routes do on a human send (transcript bubble, order row, reply audit,
 * activity footprint) happens here by itself, because the routes do it.
 */
export async function runAiAgentPass(trigger: 'cron' | 'webhook' | 'manual', options: PassOptions = {}): Promise<RunSummary> {
  const started = Date.now()
  const budgetMs = options.budgetMs ?? 240_000
  const configs = await loadConfigs()
  const active = AI_AGENT_BUSINESSES.filter((b) => configs[b.code].mode !== 'off' && (!options.businesses || options.businesses.includes(b.code)))
  const summary: RunSummary = { trigger, businesses: {}, durationMs: 0, followupsChecked: 0 }
  if (!active.length) { summary.durationMs = Date.now() - started; return summary }

  const runId = await startRun(trigger)
  try {
    await failStaleClaims()
    const identity = await ensureAiAgentUser()
    const session = await mintAgentSession(identity.email)
    const http: AgentHttp = { baseUrl: agentBaseUrl(), cookieHeader: session.cookieHeader }

    const { payloads, errors } = await fetchQueues(http)
    if (errors.length) console.warn('[ai-agent] queue partially unavailable', errors)
    const now = Date.now()
    const queued = queueThreads(payloads, now).filter((c) => active.some((b) => b.code === c.business.code))
    // RELEASED HOLDS GET THEIR OWN CANDIDATES. The queue carries only the newest threads the inbox
    // shows, so "Re-run held" marked 1,895 rows on 26-29 Nov and the passes kept re-reading the same
    // 17 queue threads. Each released hold inside the reply window is resolved by its thread key and
    // competes for a slot. Only the worker starting that exact retry consumes
    // its release. Expired releases still leave the queue at 24 hours.
    const windowStart = new Date(now - REPLY_WINDOW_MS).toISOString()
    await expireReleases(windowStart).catch(() => 0)
    const released = await releasedHolds({ sinceIso: windowStart, limit: options.releasedLimit ?? 30 }).catch(() => [])
    const releasedByKey = new Map<string, number[]>()
    for (const r of released) releasedByKey.set(r.threadKey, [...(releasedByKey.get(r.threadKey) ?? []), r.id])
    const queuedKeys = new Set(queued.map((c) => c.key))
    const releasedCandidates = (await Promise.all([...releasedByKey.keys()].filter((key) => !queuedKeys.has(key)).map(async (key) => {
      const thread = await threadFromKey(key).catch(() => null)
      const business = thread ? businessOfThread(thread) : null
      return thread && business && active.some((b) => b.code === business.code) ? ({ thread, business, key } satisfies Candidate) : null
    }))).filter((c): c is Candidate => c !== null)
    const allCandidates = [...queued, ...releasedCandidates]
    if (released.length) console.info('[ai-agent] released holds this pass', { released: released.length, threads: releasedByKey.size, resolved: releasedCandidates.length })
    const [presence, paused, decided, previousReplies, regions, holds, heads] = await Promise.all([
      humanPresence({ presenceSinceIso: new Date(now - PRESENCE_WINDOW_MS).toISOString(), excludeUserId: identity.userId }),
      pausedThreadKeys(),
      decidedInboundIds(allCandidates.map((c) => c.key)),
      lastSentReplies(allCandidates.map((c) => c.key)),
      // The panel's locality list, read once per pass like the panel reads it once per session.
      fetchExtensionSettings(http).then((r) => (r.ok && Array.isArray(r.body?.regions) ? r.body.regions : [])).catch(() => [] as string[]),
      providerHolds(allCandidates.map((c) => c.key), released.length > 0),
      readQueueHeads(allCandidates).catch(() => {
        // This is a scheduling optimisation. Keep the original transcript
        // and atomic claim path available when the batch lookup fails.
        console.warn('[ai-agent] Queue metadata unavailable. Checking individual transcripts.')
        return new Map<string, QueueHead>()
      }),
    ])
    // A turn held only because the provider was down is not decided: the
    // customer is still waiting on it, so it goes back through the gate.
    // Recovery must come from an eligible Leads conversation. A manually
    // released historical row cannot bring a different provider hold along.
    const currentIds = new Map<string, string>()
    for (const [key, head] of heads) {
      if (!head.incoming) continue
      currentIds.set(key, head.id)
      if (head.decided) decided.add(holdKey(key, head.id))
    }
    const due = retryableHolds(holds, now).filter(h => h.released ||
      (queuedKeys.has(h.threadKey) && Date.parse(h.inboundAt ?? '') > now - REPLY_WINDOW_MS))
    const retries = new Map(due.map(h => [holdKey(h.threadKey, h.inboundMessageId), h]))
    for (const key of retries.keys()) decided.delete(key)
    const selection = selectCandidates({
      candidates: allCandidates.filter(c => {
        const head = heads.get(c.key)
        if (head && !head.incoming) return false
        // Resolving an old release is not permission to handle a newer
        // inbound absent from the eligible Lead Desk list.
        return !head || queuedKeys.has(c.key) || !!retries.get(holdKey(c.key, head.id))?.released
      }), configs, pausedKeys: paused, presence, decided,
      inboundIdOf: (c) => (c.thread.channel === 'comment' ? c.thread.nativeId : currentIds.get(c.key) ?? null),
      // Apply the pass limit after reserving space for the recovery backlog.
      limit: allCandidates.length,
    })

    for (const b of active) {
      summary.businesses[b.code] = { mode: configs[b.code].mode, candidates: allCandidates.filter((c) => c.business.code === b.code).length, sent: 0, watched: 0, held: 0, failed: 0, skipped: {} }
    }
    for (const [reason, count] of Object.entries(selection.skipped) as [SkipReason, number][]) {
      // Skips are counted on the first active business for the pass clock; they are not per business.
      const tally = summary.businesses[active[0].code]!
      tally.skipped[reason] = (tally.skipped[reason] ?? 0) + count
    }

    // Paused threads: a verdict the team gave, recorded once per customer turn.
    for (const c of selection.paused) {
      const inbound = c.thread.channel === 'comment' ? commentInbound(c) : inboundOf(c, await readTranscript(c))
      if (!inbound || (currentIds.has(c.key) && currentIds.get(c.key) !== inbound.id) ||
          (!queuedKeys.has(c.key) && !retries.get(holdKey(c.key, inbound.id))?.released)) continue
      const id = await claimInbound({ business: c.business.code, channel: c.thread.channel, threadKey: c.key, customerName: displayName(c), inboundMessageId: inbound.id, inboundAt: inbound.at, customerText: inbound.text })
      if (id === null) continue
      await settleAction(id, { decision: 'held', reason: 'paused_by_agent', reasonDetail: 'An agent paused this thread for the AI.' })
      summary.businesses[c.business.code]!.held++
    }

    // Caps: how many more drafts each business may make this hour and today.
    // Every draft is a paid model call, in Watch as much as in Live.
    const remaining = new Map<BusinessCode, number>()
    for (const b of active) {
      const cfg = configs[b.code]
      const [hour, day] = await Promise.all([countDrafts(b.code, new Date(now - 3_600_000).toISOString()), countDrafts(b.code, mauritiusDayStartIso(new Date(now)))])
      remaining.set(b.code, Math.min(capRemaining(cfg.maxPerHour, hour), capRemaining(cfg.maxPerDay, day)))
    }

    const today = todayInMauritius()
    const passLimit=options.limit ?? 40
    const reviewBusinesses=trigger==='cron' && options.reviewHeld && process.env.VERCEL_ENV==='production' &&
      session.userId===identity.userId && !errors.length ? active.filter(b=>configs[b.code].mode==='live').map(b=>b.code) : []
    const review=async(limit:number,early:boolean)=>{
      const counts=new Map(remaining)
      const owned=new Set(releasedByKey.keys())
      if (early) {
        // Keep first use of scarce business quota for today's ordinary drafts.
        // Never race a new claim, a provider retry or an explicit release.
        for (const c of selection.draft) {
          owned.add(c.key)
          counts.set(c.business.code,Math.floor((remaining.get(c.business.code)??0)/4))
        }
      }
      try {
        const {results,checked,skipped}=await reviewSalesHolds({
          http,identity:identity.userId,today,deadline:Math.min(started+budgetMs,early?Date.now()+90_000:Infinity),limit,
          configs,businesses:reviewBusinesses,remaining:counts,queued:new Map(queued.map(c=>[c.key,c])),presence,paused,
          released:owned,resolve:key=>threadFromKey(key,true),read:readTranscript,mark:markHandled,
        })
        for (const result of results) {
          remaining.set(result.business,remaining.get(result.business)!-1)
          summary.businesses[result.business]![result.status==='sent'?'sent':'held']++
        }
        if (checked) console.info('[ai-agent] Sales hold review', {checked,replies:results.filter(r=>r.status==='sent').length,
          uncertain:results.filter(r=>r.status==='uncertain').length,skipped})
        return results.length
      } catch {
        console.warn('[ai-agent] Sales hold scan unavailable.')
        // Some replies might already have left before a metadata write failed.
        // Charge any reserved share conservatively when outcome is unknown.
        for (const code of reviewBusinesses) remaining.set(code,Math.max(0,(remaining.get(code)??0)-limit))
        return limit
      }
    }
    // Full passes previously gave the held queue zero reply slots forever.
    // On a busy scheduled pass check a small share first, returning any unused
    // slots to the usual provider/new-message scheduler. Webhooks stay immediate.
    const earlyLimit=Math.min(4,Math.floor(passLimit/8))
    const early=reviewBusinesses.length>0 && earlyLimit>0 && selection.draft.length>=4 &&
      Date.now()+90_000<started+budgetMs
    const available=passLimit-(early?await review(earlyLimit,true):0)
    const queue = scheduleProviderRecovery(selection.draft, due, available, currentIds)
    let slots = Math.max(0, available - queue.length)
    const spare = Math.min(3, slots)
    const provider = newProviderState()
    const worker = async () => {
      for (;;) {
        if (Date.now() - started > budgetMs) return
        const c = queue.shift()
        if (!c) return
        const tally = summary.businesses[c.business.code]!
        const cfg = configs[c.business.code]
        try {
          await handleCandidate({ c, liveWordingAllowed: session.userId === identity.userId && !errors.length, expectedId: currentIds.get(c.key), releaseOnly: !queuedKeys.has(c.key), cfg, tally, http, identity: identity.userId, today, regions, previousReply: previousReplies.get(c.key) ?? null, decided, remaining, retries, provider })
        } catch (error) {
          console.error('[ai-agent] thread failed', c.key, error instanceof Error ? error.message : error)
          tally.failed++
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 3, queue.length || 1)) }, worker))

    // Spare capacity only. The native queue head must already have an
    // action before this pass. A release or provider retry always owns it.
    if (trigger === 'cron' && options.recoverProductQuestions && process.env.VERCEL_ENV === 'production' &&
        session.userId === identity.userId && spare > 0 && !errors.length && !queue.length) {
      const eligible = await recoveryCandidates(selectCandidates({
        candidates: queued.filter(c => {
          const h = heads.get(c.key)
          return h?.incoming && h.decided && !previousReplies.has(c.key) && !releasedByKey.has(c.key) &&
            !retries.has(holdKey(c.key, h.id)) && configs[c.business.code].mode === 'live' && possibleClarification(c,true)
        }), configs, pausedKeys: paused, presence, decided: new Set(), inboundIdOf: () => null, limit: queued.length,
      }).draft)
      // Rotate bounded checks so a protected conversation cannot strand the rest.
      const offset = Math.floor(Date.now() / 60_000) % Math.max(1, eligible.length)
      for (const c of [...eligible.slice(offset), ...eligible.slice(0, offset)].slice(0, spare)) {
        if (Date.now() - started + 75_000 >= budgetMs) break
        const code = c.business.code
        if ((remaining.get(code) ?? 0) <= 0) continue
        try {
          if (c.thread.channel === 'messenger' && await metaRecentlyPaused()) continue
          const transcript = await readTranscript(c)
          const result = await recoverProductQuestion({
            c, messages: transcript.messages, expectedId: heads.get(c.key)!.id, http, identity: identity.userId, today,
          })
          if (result === 'skip') continue
          slots--
          remaining.set(code, remaining.get(code)! - 1)
          if (result === 'sent') {
            summary.businesses[code]!.sent++
            await markHandled(c, transcript).catch(() => {})
          } else summary.businesses[code]!.held++
        } catch {
          console.warn('[ai-agent] Product clarification could not be verified.')
        }
      }
    }

    // When the draft queue is small, keep the normal spare-capacity scan.
    if (reviewBusinesses.length && !queue.length && Date.now()+15_000<started+budgetMs) {
      if (!early) slots-=await review(Math.min(6,slots),false)
      if (slots>0 && Date.now()+75_000<started+budgetMs) {
        try {
          const comments=await reviewJobComments({configs,identity:identity.userId,businesses:reviewBusinesses,limit:Math.min(2,slots),
            deadline:started+budgetMs-30_000,remaining})
          for (const result of comments) summary.businesses[result.business]![result.status==='sent'?'sent':'held']++
        } catch { console.warn('[ai-agent] Job comment review unavailable.') }
      }
    }

    summary.followupsChecked = await updateFollowups({ aiUserId: identity.userId, queue: allCandidates }).catch((error) => {
      console.error('[ai-agent] follow-ups failed', error instanceof Error ? error.message : error)
      return 0
    })
    summary.durationMs = Date.now() - started
    await finishRun(runId, summary, errors.length ? errors.join(' | ') : null)
    return summary
  } catch (error) {
    summary.durationMs = Date.now() - started
    await finishRun(runId, summary, error instanceof Error ? error.message : String(error))
    throw error
  }
}

type HandleArgs = {
  liveWordingAllowed: boolean
  expectedId?: string
  releaseOnly: boolean
  c: Candidate
  cfg: AgentConfig
  tally: BusinessTally
  http: AgentHttp
  identity: string
  today: string
  /** Every locality we deliver to, for a promised address in a reply. */
  regions: string[]
  previousReply: string | null
  decided: Set<string>
  remaining: Map<BusinessCode, number>
  /** Provider holds this pass may draft again: `${threadKey}\0${inboundId}` -> exact decision. */
  retries: Map<string, ProviderHold>
  /** Shared across the pass's workers: has the main model answered yet, how many probes went out. */
  provider: ProviderState
}

async function handleCandidate({ c, liveWordingAllowed, expectedId, releaseOnly, cfg, tally, http, identity, today, regions, previousReply, decided, remaining, retries, provider }: HandleArgs): Promise<void> {
  const skip = (reason: SkipReason) => { tally.skipped[reason] = (tally.skipped[reason] ?? 0) + 1 }
  const thread = c.thread
  // Meta is refusing this app: a Messenger or comment reply cannot go out. On 15 Nov each such turn was
  // drafted, its order created, and then "failed" for good with the customer never told. The turn is left
  // undecided instead, so the first pass after the limit lifts answers it. WhatsApp is not affected.
  if (thread.channel !== 'whatsapp' && (await metaRecentlyPaused())) { skip('meta_paused'); return }
  // Only a selected draft needs the extended history. Queue discovery and
  // first-contact recovery keep their inexpensive reads.
  const history = await readTranscript(c, true)
  const transcript = recentSnapshot(thread.channel, history)
  const originalMessages = transcript.messages
  const inbound = thread.channel === 'comment' ? commentInbound(c) : inboundOf(c, transcript)
  if (!inbound) { skip('no_inbound'); return }
  if (expectedId && expectedId !== inbound.id) { skip('context_changed'); return }
  if (decided.has(`${c.key}\u0000${inbound.id}`)) { skip('claimed'); return }
  const retryOf = retries.get(holdKey(c.key, inbound.id)) ?? null
  if (releaseOnly && !retryOf?.released) { skip('context_changed'); return }
  const automatic = retryOf && !retryOf.released ? retryOf : null

  // A human spoke on this thread minutes ago and the customer came back: the
  // human is in the conversation. Our own last reply does not count.
  const lastOurs = [...transcript.messages].reverse().find((m) => m.fromBusiness)
  const handler = lastOurs ?? [...history.messages].reverse().find(m => m.fromBusiness)
  if (handler?.createdAt && cfg.handsOffMinutes > 0 && Date.now() - Date.parse(handler.createdAt) < cfg.handsOffMinutes * 60_000) {
    const ownWords = previousReply ? words(previousReply).join(' ') : null
    if (!ownWords || words(handler.text).join(' ') !== ownWords) { skip('hands_off'); return }
  }
  if ((remaining.get(c.business.code) ?? 0) <= 0) { skip('cap_reached'); return }

  // A provider hold keeps its row: the new verdict settles the same id, so the
  // team sees one line per customer turn, and a release leaves the hold as it
  // was (releaseClaim only deletes pending rows). While the main model is
  // still down, one probe per pass is enough to learn that; the other
  // workers wait for the probe's answer rather than skipping past it.
  let actionId: number
  let isProbe = false
  if (retryOf !== null) {
    if (takeProbe(provider)) isProbe = provider.probe !== null && !provider.mainModelUp
    else if (!(await awaitProbe(provider))) { skip('provider_down'); return }
    actionId = retryOf.id
  } else {
    const claimed = await claimInbound({ business: c.business.code, channel: thread.channel, threadKey: c.key, customerName: displayName(c), inboundMessageId: inbound.id, inboundAt: inbound.at, customerText: inbound.text })
    if (claimed === null) { skip('claimed'); return }
    actionId = claimed
  }

  // A failed claim says nothing about the provider. Release its probe slot
  // so another waiting customer can test recovery during this pass.
  const sinceClick = Date.parse(inbound.at ?? '') - Date.parse(thread.adClickedAt ?? '')
  const freshAd = sinceClick >= -60_000 && sinceClick <= 10 * 60_000
  let contextVersion: number | undefined
  let assist: AssistResponse
  let attempted = false
  try {
    if (retryOf?.released && !(await claimReleasedRetry(retryOf))) { skip('claimed'); return }
    if (automatic && !(await claimProviderRetry(automatic))) { skip('claimed'); return }
    // No AI action cancels a delivery. Keep this turn with staff before any
    // sales draft, order creation or amendment, including a recovered turn.
    const cancellation = thread.channel === 'comment'
      ? isCancellationRequest(inbound.text)
      : cancellationInHistory(history.messages, originalMessages)
    if (cancellation) {
      await settleAction(actionId, { decision: 'held', reason: 'complaint_or_after_sales',
        reasonDetail: 'Possible cancellation. Check the exact order and any handover with Dispatch before confirming cancellation to the customer.' })
      tally.held++
      return
    }
    // Check the latest topic before drafting, on retries as well as on new turns.
    const sales = salesHistoryView(history.messages, originalMessages)
    if (sales.held || (thread.channel === 'comment' && salesView([{ text: inbound.text }]).held) || await jobReply({
      channel: thread.channel, inboundId: inbound.id, text: inbound.text,
      outboundId: previousReplyId(transcript.messages),
      ...(freshAd ? { adId: thread.adId, adName: thread.adName, campaignName: thread.campaignName } : {}),
    })) {
      await settleAction(actionId, { decision: 'held', reason: 'agent_has_it',
        reasonDetail: 'Recruitment enquiry. Review it separately from sales and check any customer request with Lead Desk.' })
      tally.held++
      return
    }
    if (thread.channel !== 'comment') transcript.messages = sales.messages
    if (thread.channel === 'whatsapp') {
      const identityWa = whatsappIdentity({ waId: thread.recipientId ?? '', phoneNumberId: thread.phoneNumberId })
      if (identityWa) {
        const readiness = await fetch(`${http.baseUrl}/api/inbox/whatsapp/readiness?phoneNumberId=${encodeURIComponent(identityWa.phoneNumberId)}&waId=${encodeURIComponent(identityWa.waId)}`, { headers: { Cookie: http.cookieHeader }, cache: 'no-store' })
          .then((r) => r.json() as Promise<{ readiness?: { contextVersion?: number } }>).catch(() => null)
        contextVersion = readiness?.readiness?.contextVersion
      }
    }
    const body = assistBody(thread, toTurns(thread, transcript.messages), c.business.code, false)
    if (thread.channel === 'whatsapp') {
      body.expectedContextVersion = contextVersion
      body.pageId = c.business.pageId
    }
    attempted = true
    const assistResult = await requestAssist(http, body)
    assist = assistResult.body ?? { success: false, error: `HTTP ${assistResult.status}` }
    if (servedByMainModel(assist)) provider.mainModelUp = true
  } finally {
    if (isProbe) {
      provider.settleProbe()
      if (!attempted) {
        provider.probesUsed = 0
        provider.probe = null
      }
    }
  }
  // The model has been paid for this turn: the cap is spent here, whatever the gate decides next.
  if (assist.success && assist.reply) remaining.set(c.business.code, (remaining.get(c.business.code) ?? 1) - 1)
  if (assistContextChanged(assist)) { await releaseClaim(actionId); skip('context_changed'); return }
  // A recovered turn always needs a new main-model response. A template,
  // failed request or standby draft cannot authorize its order or reply.
  if (automatic && !servedByMainModel(assist)) {
    if (assist.servedBy === 'gemini' || !assist.success) provider.mainModelUp = false
    if (assist.success && !assist.notice) { skip('provider_down'); return }
  }

  // What the gate needs that the draft alone does not say: live open orders on
  // the phone, and - for an addition - the one a new item rides with.
  let openOrders = 0
  let addOn: AddOnTarget | null = null
  if (assist.success && assist.reply && isOrderConfirmationMessage(assist.reply) && assist.order?.contact1) {
    const phone = localMobile(assist.order.contact1)
    if (phone) {
      const open = await verifiedOpenOrders(http, phone)
      if (!open) {
        await settleAction(actionId, { decision: 'held', reason: 'open_order_change',
          reasonDetail: 'Could not verify current delivery dates. Check the open orders before confirming.', replyText: null, assist: snapshotOf(assist) })
        tally.held++
        return
      }
      const live = amendableOrders(open, today)
      openOrders = live.length
      const target = primaryOpenOrder(open, today, c.business.code)
      const productName = assist.order.productName.trim().toLowerCase()
      addOn = target && !differentRecipients(assist.order.customerName, target.customerName)
        && !differentRecipients(thread.name, target.customerName)
        ? { id: target.id, deliveryDate: target.deliveryDate, locality: target.locality, sameProduct: Boolean(productName) && live.some((o) => (o.products ?? '').trim().toLowerCase() === productName) }
        : null
    }
  }
  const gate = {
    channel: thread.channel, business: c.business.code, ordersEnabled: cfg.orders,
    thread: { outsideWindow: thread.outsideWindow, canSend: thread.canSend, adId: thread.adId },
    openOrders, addOn, previousOutbound: lastOurs?.text ?? previousReply, today,
  }
  let verdict = decide({ ...gate, assist })
  // Only a fresh first contact, after the ordinary reply gate has passed.
  // Never reclassify an offer or reuse a model's proposed order fields.
  const canAsk = verdict.kind === 'send' && !verdict.order && !retryOf && !gate.previousOutbound &&
    expectedId === inbound.id && assist.salesScope?.kind === 'review'
  const ordinary = canAsk ? await productQuestion(c, originalMessages, assist, actionId).catch(() => null) : null
  const liveRule = liveWordingAllowed && canAsk && !ordinary && cfg.mode === 'live'
    ? await liveProductRule(c, originalMessages, assist).catch(() => null) : null
  const question = ordinary ?? (liveRule ? QUESTION : null)
  if (question) {
    assist = { ...assist, reply: question, order: undefined, salesScope: { kind: 'support' } }
    verdict = decide({ ...gate, ordersEnabled: false, assist })
  }
  const snapshot = snapshotOf(assist)

  if (verdict.kind === 'hold') {
    await settleAction(actionId, { decision: 'held', reason: verdict.reason, reasonDetail: verdict.detail, replyText: verdict.reply, assist: snapshot })
    tally.held++
    return
  }

  if (automatic && !servedByMainModel(assist)) { skip('provider_down'); return }

  // Sam Sam (25 Nov): booked on another Sam Sam's number, asked for a valid one,
  // answered "57888786" - and the AI sent "Noted, we have your number" with the
  // order still on the stranger's number while the rider was out. The AI does
  // not change contact numbers (nor anything on a rider's list): the turn is
  // held with the two numbers side by side for a person to confirm.
  const givenNumber = lastCustomerNumber([{ fromBusiness: false, text: inbound.text ?? '' }])
  if (givenNumber) {
    const linked = await linkedOpenOrders(c.key)
    const mismatch = linked.find((o) => localDigits(o.contact1) !== givenNumber && localDigits(o.contact2) !== givenNumber)
    if (mismatch) {
      await settleAction(actionId, { decision: 'held', reason: 'open_order_change', reasonDetail: `The customer wrote the number ${givenNumber}; order ${mismatch.code ?? mismatch.id} is on ${mismatch.contact1 ?? '-'}${mismatch.onRound ? ' and is out with the rider today' : ''}. Put the new number on the order from the Lead Desk (the AI does not change contact numbers).`, replyText: verdict.reply, assist: snapshot })
      tally.held++
      return
    }
  }

  // A reply on a thread whose order already exists changes that order the way
  // the panel does on Send: the colour chosen after the confirmation, a moved
  // day the reply promises, a rider instruction the customer gave. Only what
  // the reply or the customer's own words state; nothing when the reply
  // confirms a NEW order (the gate held that above if one was open).
  const amendPlan = !verdict.order && assist.order
    ? await openOrderPlan(http, assist.order, verdict.reply, c.business.code, today, regions, transcript.messages)
    : null

  if (amendPlan === 'unavailable') {
    await settleAction(actionId, { decision: 'held', reason: 'open_order_change',
      reasonDetail: 'Could not verify the current drop. Check the order before sending an update.', replyText: null, assist: snapshot })
    tally.held++
    return
  }

  const destinations = promisedDestinations(verdict.reply)
  if (amendPlan?.target && (amendPlan.apply.length || destinations.length) &&
      (differentRecipients(assist.order?.customerName, amendPlan.target.customerName) ||
        differentRecipients(thread.name, amendPlan.target.customerName))) {
    await settleAction(actionId, { decision: 'held', reason: 'open_order_change',
      reasonDetail: 'The open order has a different customer name. Check the recipient before changing it.',
      replyText: null, assist: snapshot })
    tally.held++
    return
  }

  // A natural-language quantity promise can outlive a missing order lookup
  // or refer to individual pieces of a bundle. It must never authorise a
  // write. Only the existing amendment planner can choose an order and qty.
  const promisedQty = claimedOrderQuantity(verdict.reply)
  if (promisedQty !== null && !(amendPlan?.target && amendPlan.apply.some(a => a.field === 'qty' && a.value === promisedQty))) {
    await settleAction(actionId, { decision: 'held', reason: 'open_order_change', reasonDetail: `The draft promises a quantity change to ${promisedQty}. Verify the exact order, pieces per offer and total before replying.`, replyText: null, assist: snapshot })
    tally.held++
    return
  }

  // The prose of a draft cannot authorize a different delivery destination.
  const move = amendPlan?.apply.find(change => change.field === 'region')
  if (destinations.length && (!amendPlan?.target || !matchesDestination(destinations, move ? String(move.value) : amendPlan.target.locality))) {
    await settleAction(actionId, { decision: 'held', reason: 'open_order_change', reasonDetail: 'The promised destination does not match a verified open order or its planned address change.', replyText: null, assist: snapshot })
    tally.held++
    return
  }
  if (move && (assist.addressReview?.status !== 'verified' || assist.addressReview.source !== 'customer' ||
      !reviewMatches(assist.addressReview, String(move.value)))) {
    await settleAction(actionId, { decision: 'held', reason: 'open_order_change', reasonDetail: 'Check the requested new destination against the customer’s message.', replyText: verdict.reply, assist: snapshot })
    tally.held++
    return
  }
  if (verdict.order && !verdict.order.parentDeliveryId && !reviewMatches(assist.addressReview, verdict.order.region)) {
    await settleAction(actionId, { decision: 'held', reason: 'locality_unmatched', reasonDetail: 'A matching address check is required before booking.', replyText: verdict.reply, assist: snapshot })
    tally.held++
    return
  }
  const addsStock = (amendPlan?.apply ?? []).some((change) => change.field === 'product' || (change.field === 'qty' && Number(change.value) > Number(change.from)))
  const salesIssue = await checkSalesAction(assist.salesScope, verdict.order, addsStock, (scope) => verifySalesOffer(c.business.pageId, scope))
    .catch(() => 'The offer could not be verified. An agent must review this turn.')
  if (salesIssue) {
    await settleAction(actionId, { decision: 'held', reason: 'sales_offer_unverified', reasonDetail: salesIssue, replyText: verdict.reply, assist: snapshot })
    tally.held++
    return
  }

  if (cfg.mode !== 'live') {
    await settleAction(actionId, { decision: 'watched', reasonDetail: amendPlan ? describeAmendmentPlan(amendPlan, false) ?? undefined : undefined, replyText: verdict.reply, assist: snapshot, order: verdict.order })
    tally.watched++
    return
  }

  // Live. Re-read right before acting: the latest inbound unchanged, nothing sent since.
  if (thread.channel !== 'comment') {
    const checked = await readTranscript(c, true)
    const again = recentSnapshot(thread.channel, checked)
    const latest = inboundOf(c, again)
    // Channel edits can keep the same message ID. Never send an old
    // draft after a change to the request or the surrounding customer run.
    if (!latest || latest.id !== inbound.id || latest.text !== inbound.text ||
        !sameHistory(history, checked) ||
        (candidatePhrase('rider',latest.text ?? '') && await jobReply({
          channel: thread.channel, inboundId: latest.id, text: latest.text,
          outboundId: previousReplyId(again.messages),
          ...(freshAd ? { adId: thread.adId, adName: thread.adName, campaignName: thread.campaignName } : {}),
        })) ||
        (question && (again.messages.length !== 1 || again.messages[0].attachments.length || again.messages[0].edited))) {
      await releaseClaim(actionId)
      skip('context_changed')
      return
    }
  }
  // AI first: a look at the lead no longer stops the AI, a "Take over" does -
  // and one may have landed during the seconds the draft took. The person has
  // the composer; the row says so instead of a second reply.
  if (await humanHolds(c.key, new Date(Date.now() - PRESENCE_WINDOW_MS).toISOString(), identity)) {
    await settleAction(actionId, { decision: 'held', reason: 'agent_has_it', reasonDetail: 'An agent took this lead over while the AI was drafting.', replyText: verdict.reply, assist: snapshot })
    tally.held++
    return
  }

  if (automatic || question) {
    // Recheck the live switches and acquire the one-time send barrier before
    // the first external write. A failed send must never become a new order.
    const current = (await loadConfigs())[c.business.code]
    if (current.mode !== 'live' || !current.channels[thread.channel] ||
        (verdict.order && !current.orders) || (automatic && !(await providerTurnStillWaiting(automatic)))) {
      if (question) await releaseClaim(actionId)
      skip('context_changed')
      return
    }
  }

  if (liveRule && (verdict.reply !== QUESTION || verdict.order || assist.order || amendPlan)) {
    await settleAction(actionId, { decision:'held', reason:'sales_offer_unverified', reasonDetail:'The action is outside the approved product question.' })
    tally.held++
    return
  }
  let deliveryId: string | null = null
  if (verdict.order) {
    let scope: Parameters<typeof extensionBody>[2]
    if (thread.channel === 'whatsapp' && assist.deliveryPinCheck?.state === 'ready' && !verdict.order.parentDeliveryId) {
      const identity = whatsappIdentity({ waId: thread.recipientId ?? '', phoneNumberId: thread.phoneNumberId })
      if (!identity || contextVersion === undefined) { await releaseClaim(actionId); skip('context_changed'); return }
      const since = assist.deliveryPinCheck.since
      if (typeof since !== 'number' || !Number.isSafeInteger(since) || since <= 0) {
        await settleAction(actionId, { decision: 'held', reason: 'locality_unmatched', reasonDetail: 'Verify that the WhatsApp pin belongs to this order.', assist: snapshot })
        tally.held++
        return
      }
      scope = { ...identity, contextVersion, since }
    }
    const created = await createOrder(http, { ...extensionBody(verdict.order, thread, scope), addressReview: assist.addressReview })
    if (created.body?.code === 'CONTEXT_CHANGED') { await releaseClaim(actionId); skip('context_changed'); return }
    if (!created.ok || !created.body?.success) {
      await settleAction(actionId, { decision: 'held', reason: 'order_create_failed', reasonDetail: created.body?.error ?? `HTTP ${created.status}`, replyText: verdict.reply, assist: snapshot, order: verdict.order })
      tally.held++
      return
    }
    deliveryId = created.body.orderId ?? created.body.orderIds?.[0] ?? null
  }

  // Composer order of operations: the open order is changed first; if that
  // fails the message is not sent ("Order not changed, message not sent").
  const applied = amendPlan?.apply ?? []
  if (amendPlan?.target && applied.length && assist.order) {
    const amended = await amendOrder(http, amendmentBody(amendPlan.target, assist.order.contact1, applied))
    if (!amended.ok || !amended.body?.success) {
      await settleAction(actionId, { decision: 'held', reason: 'order_amend_failed', reasonDetail: `${amended.body?.error ?? `HTTP ${amended.status}`} (${describeAmendmentPlan(amendPlan, false)})`, replyText: verdict.reply, assist: snapshot })
      tally.held++
      return
    }
    if (promisedQty !== null && !amended.body.changed?.includes(`quantity to ${promisedQty}`)) {
      await settleAction(actionId, { decision: 'held', reason: 'order_amend_failed', reasonDetail: 'The update did not confirm the promised quantity. Check the saved order before replying.', replyText: null, assist: snapshot, deliveryId: amendPlan.target.id })
      tally.held++
      return
    }
    if (destinations.length && move) {
      // A successful amendment can be a no-op or only update another
      // field. Verify the saved address on this exact order before sending.
      const phone = localMobile(assist.order.contact1)
      const saved = phone ? await verifiedOpenOrders(http, phone) : null
      const target = saved?.find(row => row.id === amendPlan.target?.id)
      if (!matchesDestination(destinations, target?.locality)) {
        await settleAction(actionId, { decision: 'held', reason: 'order_amend_failed', reasonDetail: 'Could not verify the promised destination on the saved order. Check it before replying.', replyText: null, assist: snapshot, deliveryId: amendPlan.target.id })
        tally.held++
        return
      }
    }
    deliveryId = amendPlan.target.id
  }
  const amendNote = amendPlan ? describeAmendmentPlan(amendPlan, true) : null

  const audit: ReplyAudit = {
    customerName: thread.name && thread.name !== 'Facebook user' && thread.name !== thread.recipientId ? thread.name : assist.order?.customerName || null,
    customerText: inbound.text?.trim() || null,
    business: c.business.code,
    aiDraft: verdict.reply,
    aiNotice: null,
    aiError: null,
    ...classifyReplyOrigin({ draftOrigin: 'ai', aiDraft: verdict.reply, sentText: verdict.reply }),
    orderAction: verdict.order ? 'created' : applied.length ? 'amended' : 'none',
    salesType: assist.order?.salesType ?? null,
    aiOrder: auditedOrder(assist.order ?? null),
    sentOrder: auditedOrder(assist.order ?? null),
    touchedFields: [],
    amendments: applied.length ? applied.map((a) => ({ field: a.field, from: a.from, to: a.to })) : null,
    hasAttachment: false,
  }
  const request = sendRequest(thread, verdict.reply, audit)
  if ('error' in request) {
    await settleAction(actionId, { decision: 'held', reason: 'send_unavailable', reasonDetail: request.error, replyText: verdict.reply, assist: snapshot, order: verdict.order, deliveryId })
    tally.held++
    return
  }
  if (liveRule) {
    if (!await reserveLiveQuestion(c, originalMessages[0], actionId, liveRule, identity).catch(() => false)) {
      tally.held++
      return
    }
    snapshot.liveWordingId = liveRule.id
  }
  const sent = await sendReply(http, request)
  if (liveRule && (!sent.ok || sent.body?.success !== true || sent.body.warning || sent.body.error ||
      sent.body.savedLocally === false || sent.body.usedHumanAgentTag || sent.body.viaPrivateReply)) {
    // Keep the non-retryable reservation visible. An ambiguous response
    // cannot establish that a message was delivered or should be repeated.
    tally.held++
    return
  }
  if (!sent.ok || !sent.body?.success) {
    await settleAction(actionId, { decision: 'failed', reasonDetail: `${sent.body?.error ?? `HTTP ${sent.status}`}${deliveryId ? ` - order ${deliveryId} was created and the customer was NOT told` : ''}`, replyText: verdict.reply, assist: snapshot, order: verdict.order, deliveryId })
    tally.failed++
    return
  }
  const auditId = await latestAuditId(identity, c.key)
  await settleAction(actionId, { decision: 'sent', reasonDetail: amendNote ?? undefined, replyText: verdict.reply, assist: snapshot, order: verdict.order, deliveryId, providerMessageId: sent.body.messageId ?? sent.body.id ?? null, auditId })
  tally.sent++
  // The thread is handled: clear its badge the way opening it would have.
  await markHandled(c, transcript).catch((error) => console.warn('[ai-agent] mark read failed', error instanceof Error ? error.message : error))
}

// ---- helpers -------------------------------------------------------------------

async function readTranscript(c: Candidate, deep = false): Promise<Transcript> {
  const t = c.thread
  if (t.channel === 'messenger') {
    if (!t.pageId || !t.recipientId) return { messages: [], readVersion: null }
    let rows = await listCachedMessages(t.pageId, t.recipientId)
    // Keep the ordinary cache path for the majority of short conversations.
    if (deep && rows.length >= 500) rows = (await listSalesCachedMessages(t.pageId, t.recipientId)).messages
    return { messages: normaliseMessages(t, { messages: rows }), readVersion: null }
  }
  if (t.channel === 'whatsapp') {
    const identity = whatsappIdentity({ waId: t.recipientId ?? '', phoneNumberId: t.phoneNumberId })
    if (!identity) return { messages: [], readVersion: null }
    const { messages, readVersion } = deep
      ? await listSalesMessages(identity.waId, identity.phoneNumberId)
      : await listMessages(identity.waId, identity.phoneNumberId, 100)
    return { messages: normaliseMessages(t, { messages }), readVersion }
  }
  return { messages: [], readVersion: null }
}

/** The customer message the pass answers: the newest one, and only when they spoke last. */
export function inboundOf(c: Candidate, transcript: Transcript): Inbound | null {
  const messages = transcript.messages.filter((m) => m.text.trim() || m.attachments.length || m.reaction || m.unavailable || m.deleted)
  const last = messages[messages.length - 1]
  if (!last || last.fromBusiness) return null
  return { id: last.id, at: last.createdAt, text: last.text.trim() || (last.attachments.length ? `(${last.attachments[0].type})` : last.reaction ? `(reacted ${last.reaction})` : null) }
}

function commentInbound(c: Candidate): Inbound {
  return { id: c.thread.nativeId, at: c.thread.updatedAt, text: c.thread.snippet?.trim() || null }
}

function displayName(c: Candidate): string | null {
  const name = c.thread.name?.trim()
  if (!name || name === 'Facebook user' || name === c.thread.recipientId) return null
  return name
}

/** The order's contact as the customer-record endpoint wants it: a local mobile or a fixed line, digits only. */
const localMobile = (raw: string): string | null => localContactDigits(raw)

// Check undecided dates before filtering old rows. A failed read cannot
// establish that the customer has no order.
async function verifiedOpenOrders(http: AgentHttp, phone: string) {
  const record = await fetchCustomerRecord(http, phone).catch(() => null)
  const open = record?.body?.openOrders
  return record?.ok && Array.isArray(open) && !open.some(needsOrderDateReview) ? open : null
}

/**
 * The customer's live open orders, by the number the AI read from the thread
 * (the panel's phone path). Without a number there is no record to change -
 * the panel's name fallback is a human's call, not the agent's.
 */
async function openOrderPlan(http: AgentHttp, order: AssistOrder, reply: string, business: BusinessCode, today: string, regions: string[], customerMessages: LeadMessage[]): Promise<AmendmentPlan | 'unavailable' | null> {
  const phone = localMobile(order.contact1)
  if (!phone) return null
  const openOrders = await verifiedOpenOrders(http, phone)
  if (!openOrders) return 'unavailable'
  if (!openOrders.length) return null
  return planAmendments({ openOrders, order, reply, business, today, regions, customerMessages })
}

function snapshotOf(assist: AssistResponse): AssistSnapshot {
  const day = assist.quoteDefaultDate
  const defaultOnly = assist.success && assist.readyToOrder === false && assist.afterSales === false &&
    !assist.addition && !assist.deliveryPinCheck && !assist.addressReview &&
    assist.order?.salesType === 'sale' && assist.order.sourceDeliveryId === null &&
    typeof day === 'string' && day === assist.order.deliveryDate &&
    Array.isArray(assist.deliveryOptions) && day === assist.deliveryOptions[0]
  return {
    ...(defaultOnly ? { quoteDefaultDate: day } : {}),
    // A held turn keeps its stop signals without copying coordinates or pin details.
    ...(assist.addition ? { addition: true } : {}),
    ...(assist.deliveryPinCheck ? { deliveryPinCheck: { state: assist.deliveryPinCheck.state } } : {}),
    addressReview: assist.addressReview,
    intent: assist.intent ?? null,
    readyToOrder: assist.readyToOrder === true,
    missing: Array.isArray(assist.missing) ? assist.missing.map(String) : [],
    afterSales: assist.afterSales === true,
    notice: assist.notice ?? null,
    specGap: Boolean(assist.specGap),
    unmatched: assist.unmatched ?? null,
    order: assist.order ? {
      customerName: assist.order.customerName, contact1: assist.order.contact1, contact2: assist.order.contact2, region: assist.order.region,
      productId: assist.order.productId, productName: assist.order.productName, qty: assist.order.qty, amount: assist.order.amount,
      deliveryDate: assist.order.deliveryDate, salesType: assist.order.salesType, notes: assist.order.notes,
    } : null,
    servedBy: assist.servedBy ?? null,
    error: assist.success ? null : assist.error ?? null,
    code: assist.code ?? null,
  }
}

async function latestAuditId(userId: string, threadKey: string): Promise<number | null> {
  const db = createAdminClient()
  const { data } = await db.from('inbox_reply_audits').select('id').eq('user_id', userId).eq('thread_key', threadKey).order('created_at', { ascending: false }).limit(1).maybeSingle()
  return data ? Number((data as { id: number }).id) : null
}

async function markHandled(c: Candidate, transcript: Transcript): Promise<void> {
  const t = c.thread
  if (t.channel === 'messenger' && t.pageId && t.recipientId) {
    const seenThrough = transcript.messages.at(-1)?.createdAt ?? undefined
    await markMessengerRead(t.pageId, t.recipientId, seenThrough)
  }
  if (t.channel === 'whatsapp' && transcript.readVersion) {
    const identity = whatsappIdentity({ waId: t.recipientId ?? '', phoneNumberId: t.phoneNumberId })
    if (identity) await markRead(identity.waId, identity.phoneNumberId, transcript.readVersion)
  }
}
