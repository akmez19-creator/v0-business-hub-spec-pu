'use client'

/**
 * The Leads workspace - the whole inbox in one screen.
 *
 * Three columns, left to right: who is waiting, what they said, and the order
 * that comes out of it. Messenger, WhatsApp and comments are merged into the
 * one list and filtered by stage, product and campaign, because an agent
 * works a queue of people, not a queue of channels.
 *
 * AI assistance runs only when explicitly requested. It can suggest a reply
 * and fill untouched order fields without sending or creating an order.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SortLeadButton } from './sort-lead-button'
import { displayTurn, jobQueue, teamSort, type TeamSorts, type TeamSort, type SortDestination } from './lead-sorting'
import { MessengerReview } from './messenger-review'
import useSWR, { useSWRConfig } from 'swr'
import { ArrowLeft, CheckCheck, ChevronDown, Inbox, Info, MessageCircle, MessageSquare, Phone, RefreshCw, Search, SlidersHorizontal, Smartphone, Star, ThumbsUp, UserX, PackageCheck } from 'lucide-react'
import { effectiveMark, THREAD_MARK_LABELS, type ThreadMark, type ThreadMarkKind } from '@/lib/inbox/thread-marks'
import { CALL_OUTCOME_LABEL, callRecordCurrent, type CallOutcome, type CallRecord } from '@/lib/inbox/call-list'
import type { ThreadStar } from '@/lib/inbox/thread-stars'
import { auditedOrder, classifyReplyOrigin, type ReplyAudit, type ReplyOrderAction } from '@/lib/inbox/reply-audit'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useToast } from '@/hooks/use-toast'
import { useInboxLive, type InboxLiveChannel } from '@/hooks/use-inbox-live'
import { useInboxPresence, firstName, type InboxViewer } from '@/hooks/use-inbox-presence'
import { useAiAgentHeartbeat, useAiAgentSignals } from '@/hooks/use-ai-agent-inbox'
import { aiFirst, anyLive } from '@/lib/inbox-ai-agent/ai-first'
import { Users, Lock, Sparkles } from 'lucide-react'
import {
  campaignOptions,
  exactOrderThread,
  filterThreads,
  findCustomerThreads,
  isClientThread,
  isJobComment,
  isLeadVisible,
  phoneNeedles,
  fromComment,
  fromMessenger,
  fromWhatsApp,
  productOptions,
  sortThreads,
  type ChannelFilter,
  type UnifiedChannel,
  type UnifiedThread,
} from '@/lib/inbox/unified'
import {
  normaliseMessages,
  sendLeadReply,
  toTurns,
  transcriptUrl,
  type LeadMessage,
} from '@/lib/inbox/lead-actions'
import { LeadConversation, type CommentModeration } from './lead-conversation'
import { OrderNumberFromChat } from './order-number-from-chat'
import { QuickOrderPanel, type QuickOrderController } from './quick-order-panel'
import { containsExchangeTemplate, isOrderConfirmationMessage, moveConfirmedDay } from '@/lib/inbox/assist-prompt'
import { applyAssistResult, changeOrderOperation, completeSend, editOrderField, newLeadSession, orderReply, pairSendBlock, readInbox, seedOrderFromRecord, seedOrderFromThread, stableThreadKey, stableMessengerTranscriptUrl, stopSalesAssist, type AssistResult, type LeadSession, type OrderOperation } from './inbox-session'
import { STAFF_CONVERSATION_EVENT, staffConversationIdentity, staffConversationThread } from './staff-conversation'
import type { CommentItem } from './comments-channel'
import { clientSilentWithin, groupCustomerReplies, inboxInvalidationKeys, isAwaitingCustomer, isWaitingOnUs, jobAdList, jobReviewWaiting, jobCommentWaiting, manualCustomerReview, privateRecruitmentWaiting, leadWaiting, leadWaiting24h, latestActivityAt, needsCall, needsReplyWithin, NEEDS_REPLY_WINDOW_MS, newestConversations, presentTranscript, visibleSelection, whatsappAcceptedWarning, type PresentedLeadMessage, type QueueView } from './inbox-behavior'
import { whatsappDraftBlock, whatsappDraftNotice, type DraftContextStatus } from './draft-readiness-client'
import { isReadableAttachmentType } from '@/lib/inbox/attachment-kinds'
import type { DeliveryConversation } from '@/lib/inbox/delivery-conversation'

const fetcher = readInbox
const listPolling = { refreshInterval: 8_000, revalidateOnFocus: true, revalidateOnReconnect: true, refreshWhenHidden: false, refreshWhenOffline: false }

// Queue chips. "Urgent" = work for a human sits behind it: glows red while
// there is any, solid red once pressed. Watch lists stay neutral.
// Phone: one swipeable row of pills, so the leads list keeps the screen (owner, 20 Nov: six stacked
// chips + notices left room for one lead). sm and up: the two-column grid as before.
const QUEUE_CHIP = 'flex h-10 shrink-0 items-center justify-between gap-2 whitespace-nowrap rounded-full border px-3.5 text-sm font-medium transition-all sm:h-auto sm:min-h-0 sm:min-w-0 sm:shrink sm:rounded-md sm:px-2.5 sm:py-1.5 sm:text-xs'
const QUEUE_CHIP_IDLE = 'border-border text-muted-foreground hover:bg-muted'
const QUEUE_CHIP_ON = 'border-primary bg-primary text-primary-foreground'
const QUEUE_CHIP_URGENT = 'border-red-500/50 bg-red-500/10 text-red-600 shadow-[inset_0_0_0_1px_rgba(239,68,68,0.15),0_0_14px_-4px_rgba(239,68,68,0.55)] hover:bg-red-500/15 dark:text-red-400'
const QUEUE_CHIP_URGENT_ON = 'border-red-500 bg-red-500 text-white shadow-[0_0_18px_-4px_rgba(239,68,68,0.8)]'
const QUEUE_COUNT = 'shrink-0 text-sm font-bold tabular-nums sm:text-xs sm:font-semibold'

const QUEUE_VIEWS: { value: QueueView; label: string }[] = [
  { value: 'needs-reply-24h', label: 'Customer replies · last 24h' },
  { value: 'client-silent-24h', label: 'No reply from client · last 24h' },
  { value: 'to-call', label: 'To call · WhatsApp silent 24h+ (cannot be messaged)' },
  { value: 'all', label: 'All conversations' },
  { value: 'recruitment', label: 'Recruitment · private chats waiting · any age' },
  { value: 'job-comments', label: 'Job comments · any age' },
  { value: 'job-review', label: 'Job ad checks · private messages' },
  { value: 'needs-action', label: 'All waiting · any age' },
  { value: 'client-silent', label: 'No reply from client · any age' },
  { value: 'closed', label: 'Closed · confirmed, not interested, ok/thanks' },
  { value: 'unread', label: 'Unread · last 24h' },
]

/** Compact "waited 3h" label for the needs-reply queue. */
function waitedFor(updatedAt: string | null, now: number): string {
  const at = updatedAt ? Date.parse(updatedAt) : Number.NaN
  if (!Number.isFinite(at)) return ''
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours}h ${String(minutes % 60).padStart(2, '0')}` : `${Math.floor(hours / 24)} days`
}

/** Comments sit in the same queue as chats: a comment on an ad is a lead
 *  waiting for a reply, answered privately into the commenter's inbox. */
const CHANNELS: { value: ChannelFilter; label: string; icon: typeof Phone }[] = [
  { value: 'all', label: 'All', icon: Inbox },
  { value: 'messenger', label: 'Messenger', icon: MessageCircle },
  { value: 'whatsapp', label: 'WhatsApp', icon: Phone },
  { value: 'comment', label: 'Comments', icon: MessageSquare },
]


const CHANNEL_ICON: Record<UnifiedChannel, typeof Phone> = {
  messenger: MessageCircle,
  whatsapp: Phone,
  comment: MessageSquare,
}

/** API Page names win; incomplete comment metadata must never erase them. */
export function mergePageOptions(references: { id: string; name?: string | null }[], threads: { pageId: string | null; source: string }[]): { id: string; name: string }[] {
  const pages = new Map<string, { id: string; name: string }>()
  for (const reference of references) {
    if (!reference.id) continue
    const name = reference.name?.trim() ?? ''
    if (!pages.has(reference.id) || (!pages.get(reference.id)!.name && name)) pages.set(reference.id, { id: reference.id, name })
  }
  for (const thread of threads) {
    if (!thread.pageId) continue
    const name = thread.source.trim()
    if (!pages.has(thread.pageId) || (!pages.get(thread.pageId)!.name && name)) pages.set(thread.pageId, { id: thread.pageId, name })
  }
  return [...pages.values()].map((page) => ({ ...page, name: page.name || 'Facebook Page ' + page.id }))
}

export function LeadsChannel({ active = true, viewer = null, deliveryConversation = null, holdThread = null }: {
  holdThread?: string | null
  active?: boolean
  viewer?: InboxViewer | null
  deliveryConversation?: DeliveryConversation | null
}) {
  const [deliveryFocus, setDeliveryFocus] = useState<DeliveryConversation | null>(null)
  const [query, setQuery] = useState('')
  const [queueView, setQueueView] = useState<QueueView>('needs-reply-24h')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [channel, setChannel] = useState<ChannelFilter>('all')
  const [product, setProduct] = useState<string>('all')
  const [campaign, setCampaign] = useState<string>('all')
  const [liveOnly, setLiveOnly] = useState(false)
  // AI first: leads the AI Agent is answering sit behind their own chip; a
  // person who wants one presses "Take over", remembered for this tab. Own
  // sends are kept for the business's hands-off window.
  const [showAiAnswering, setShowAiAnswering] = useState(false)
  const queueTabsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const tabs = queueTabsRef.current
    const selected = tabs?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!tabs || !selected || window.innerWidth >= 640) return
    const container = tabs.getBoundingClientRect()
    const item = selected.getBoundingClientRect()
    if (item.left < container.left || item.right > container.right) {
      tabs.scrollLeft += item.left - container.left - 12
    }
  }, [queueView, showAiAnswering])
  const [aiTakenOver, setAiTakenOver] = useState<ReadonlySet<string>>(() => new Set())
  const humanSentAt = useRef<Map<string, number>>(new Map())
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [directKey, setDirectKey] = useState<string | null>(null)
  const jobView = queueView === 'job-comments'
  const recruitmentView = queueView === 'recruitment'
  const jobCheckView = queueView === 'job-review'
  const pageOnly = jobView || recruitmentView || jobCheckView
  const switchQueue = (view: QueueView, keepQuery = false) => {
    if (!keepQuery && (jobView !== (view === 'job-comments') || jobCheckView !== (view === 'job-review'))) setQuery('')
    setShowAiAnswering(false)
    setDirectKey(null)
    setQueueView(view)
  }
  const [greenContext, setGreenContext] = useState<DraftContextStatus | null>(null)
  const onGreenContextChange = useCallback((value: DraftContextStatus | null) => { setGreenContext(value) }, [])

  const [page, setPage] = useState('all')
  const [mobilePane, setMobilePane] = useState<'queue' | 'conversation' | 'order'>('queue')
  const [prefetchTick, setPrefetchTick] = useState(0)
  const [desktop, setDesktop] = useState(false)
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const desktopQuery = window.matchMedia('(min-width: 1024px)')
    const wideQuery = window.matchMedia('(min-width: 1536px)')
    const update = () => { setDesktop(desktopQuery.matches); setWide(wideQuery.matches) }
    update()
    desktopQuery.addEventListener('change', update)
    wideQuery.addEventListener('change', update)
    return () => { desktopQuery.removeEventListener('change', update); wideQuery.removeEventListener('change', update) }
  }, [])

  // On a phone the open lead covers the whole screen (app bar, Inbox row and footer included),
  // so the page behind must not scroll under a thumb that misses a scroll area.
  const chatFullScreen = !desktop && mobilePane !== 'queue'
  useEffect(() => {
    if (!chatFullScreen) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [chatFullScreen])
  const [sessions, setSessions] = useState<Record<string, LeadSession>>({})
  const [sendErrors, setSendErrors] = useState<Record<string, string>>({})
  const clearSendError = useCallback((key: string) => {
    setSendErrors((previous) => {
      if (!(key in previous)) return previous
      const next = { ...previous }
      delete next[key]
      return next
    })
  }, [])
  const [lastChecked, setLastChecked] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState<string | null>(null)
  const syncInFlight = useRef(false)
  const selectedSnapshot = useRef<UnifiedThread | null>(null)
  const assistSequence = useRef(0)
  const sendsInFlight = useRef(new Set<string>())
  const { mutate: mutateCache } = useSWRConfig()
  const { toast } = useToast()
  useEffect(() => {
    if (!deliveryConversation) {
      setDeliveryFocus(null)
      return
    }
    const threads = deliveryConversation.threads.map((thread) => ({ ...thread, key: stableThreadKey(thread) }))
    setDeliveryFocus({ ...deliveryConversation, threads })
    setPage('all'); setChannel('all'); setProduct('all'); setCampaign('all'); setQuery(''); setLiveOnly(false); setQueueView('all')
    // A name alone can match someone else; show those candidates for review.
    const thread = threads.length === 1 && deliveryConversation.match !== 'name' ? threads[0] : null
    selectedSnapshot.current = thread
    setSelectedKey(thread?.key ?? null)
    setMobilePane(thread ? 'conversation' : 'queue')
  }, [deliveryConversation])
  const updateSession = useCallback((key: string, update: (value: LeadSession) => LeadSession) => {
    setSessions((previous) => {
      const before = previous[key] ?? newLeadSession()
      const after = update(before)
      return after === before ? previous : { ...previous, [key]: after }
    })
  }, [])
  const prefillOrder = useCallback((fields: Parameters<typeof seedOrderFromRecord>[1]) => {
    const key = selectedSnapshot.current?.key
    if (key) updateSession(key, (state) => seedOrderFromRecord(state, fields))
  }, [updateSession])

  const updateOrderOperation = useCallback((update: (value: OrderOperation) => OrderOperation) => {
    if (selectedKey) updateSession(selectedKey, state => changeOrderOperation(state, update))
  }, [selectedKey, updateSession])
  const session = selectedKey ? sessions[selectedKey] ?? newLeadSession() : newLeadSession()
  const { draft, order, assisting, assistError, assistNotice, assistSpecGap, unmatched, sending } = session
  const messengerListKey = '/api/inbox?pageId=' + encodeURIComponent(page)
  const activeTranscript = useRef<string | null>(null)
  const invalidateLive = useCallback((channels: InboxLiveChannel[]) => {
    if (!active || document.visibilityState !== 'visible') return
    void Promise.allSettled(inboxInvalidationKeys(channels, messengerListKey, activeTranscript.current).map((key) => mutateCache(key)))
  }, [active, messengerListKey, mutateCache])
  const { isLive, lastEventAt } = useInboxLive({ active, onInvalidate: invalidateLive })
  const backgroundPolling = { ...listPolling, refreshInterval: active ? 8_000 : 0,
    revalidateOnFocus: active, revalidateOnReconnect: active, isPaused: () => !active }
  const messagePolling = { ...backgroundPolling, refreshInterval: active ? (isLive ? 30_000 : 8_000) : 0 }

  // Same SWR keys the rest of the app uses, so this view rides their cache
  // instead of issuing extra Graph calls.
  const { data: mData, error: mError, isLoading: ml, isValidating: mv, mutate: mMutate } = useSWR<{
    conversations?: Parameters<typeof fromMessenger>[0][]
    rateLimited?: boolean
    syncError?: string
    doneSyncError?: string
    pages?: { id: string; name: string }[]
  }>(messengerListKey, fetcher, messagePolling)

  const { data: wData, error: wError, isLoading: wl, isValidating: wv, mutate: wMutate } = useSWR<{
    contacts?: Parameters<typeof fromWhatsApp>[0][]
    additionalCopiesUnavailable?: boolean
  }>('/api/inbox/whatsapp', fetcher, messagePolling)

  const { data: cData, error: cError, isLoading: cl, isValidating: cv, mutate: cMutate } = useSWR<{
    comments?: CommentItem[]
    rateLimited?: boolean
    syncError?: string
    pages?: { id: string; name: string }[]
  }>('/api/inbox/comments?pageId=all', fetcher, backgroundPolling)

  // Agent-set outcomes (order confirmed / not interested / no reply needed).
  const { data: marksData, mutate: marksMutate } = useSWR<{ marks?: ThreadMark[] }>('/api/inbox/marks', fetcher, backgroundPolling)
  const marksByKey = useMemo(() => new Map((marksData?.marks ?? []).map((m) => [m.key, m])), [marksData])
  const { data: starsData, mutate: starsMutate } = useSWR<{ stars?: Record<string, ThreadStar> }>('/api/inbox/stars', fetcher, backgroundPolling)
  const starsByKey = useMemo(() => starsData?.stars ?? {}, [starsData])
  // Phone-call outcomes for silent WhatsApp leads (To call list).
  const { data: callsData, mutate: callsMutate } = useSWR<{ calls?: Record<string, CallRecord> }>('/api/inbox/calls', fetcher, backgroundPolling)
  const callsByKey = useMemo(() => callsData?.calls ?? {}, [callsData])

  // Footprint for attendance: an agent opening a lead is work even when no
  // message follows. Posted once per thread per selection, never awaited.
  useEffect(() => {
    if (!selectedKey) return
    const thread = all.find((r) => r.key === selectedKey)
    void fetch('/api/inbox/activity', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadKey: selectedKey, channel: thread?.channel ?? null }),
      keepalive: true,
    }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the key change matters
  }, [selectedKey])

  // Cached data remains useful when an upstream synchronization is throttled.
  const throttled = Boolean(mData?.rateLimited || cData?.rateLimited)

  const all = useMemo<UnifiedThread[]>(
    () => [...new Map([
      ...(deliveryFocus?.threads ?? []),
      ...(mData?.conversations ?? []).map(fromMessenger).map((thread) => ({ ...thread, key: stableThreadKey(thread) })),
      ...(wData?.contacts ?? []).map(fromWhatsApp),
      // The page's own comments are not leads.
      // A hidden comment was moderated, not left unanswered.
      ...(cData?.comments ?? []).filter((c) => !c.fromPage).map((comment) => fromComment({ ...comment, authorName: comment.from?.name, needsReply: comment.needsReply && !comment.hidden,
        createdTime: latestActivityAt([comment.createdTime, ...comment.replies.map((reply) => reply.createdTime)]) })),
    ].map((thread) => [thread.key, thread])).values()].map((thread) => {
      const mark = effectiveMark(marksByKey.get(thread.key), thread.updatedAt)
      const star = starsByKey[thread.key] ?? null
      // A call logged before the customer's latest message is history: they wrote again.
      const recorded = callsByKey[thread.key]
      const call = recorded && callRecordCurrent(recorded, thread.updatedAt) ? recorded : null
      return mark || star || call ? { ...thread, ...(mark ? { mark } : {}), ...(star ? { star } : {}), ...(call ? { call } : {}) } : thread
    }),
    [deliveryFocus, mData, wData, cData, marksByKey, starsByKey, callsByKey],
  )

  // The worker and the composer always retain the original channel data.
  // Team sorting only projects a different list for the exact open turn.
  const { data: sorting, mutate: refreshSorts, error: sortingError } = useSWR<TeamSorts>(
    active && !deliveryFocus ? '/api/inbox/sorting' : null, fetcher, { ...backgroundPolling, shouldRetryOnError: false },
  )
  const originals = useMemo(() => new Map(all.map(row => [row.key, row])), [all])
  const aiAgent = useAiAgentSignals(active)
  const holds = aiAgent.view?.held
  const displayRows = useMemo(() => {
    const now = Date.now()
    return deliveryFocus ? all : all.map(row => displayTurn(row, sorting, now, holds))
  }, [deliveryFocus, all, sorting, holds])
  const displayed = useMemo(() => new Map(displayRows.map(row => [row.key, row])), [displayRows])

  const recordCall = useCallback(async (key: string, outcome: CallOutcome | null) => {
    const res = await fetch('/api/inbox/calls', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, outcome }) })
    const json = await res.json().catch(() => ({})) as { call?: CallRecord | null; error?: string }
    if (!res.ok) {
      toast({ title: 'Could not save the call', description: json.error ?? 'Try again.', variant: 'destructive' })
      return
    }
    void callsMutate((current) => {
      const calls = { ...(current?.calls ?? {}) }
      if (json.call) calls[key] = json.call; else delete calls[key]
      return { calls }
    }, { revalidate: false })
    toast({ title: outcome ? `Call logged · ${CALL_OUTCOME_LABEL[outcome]}` : 'Call record cleared', description: outcome === 'ordered' ? 'Book the order in Quick order so the rider gets it.' : undefined })
  }, [callsMutate, toast])

  const setStar = useCallback(async (key: string, note: string | null): Promise<boolean> => {
    const res = await fetch('/api/inbox/stars', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(note === null ? { threadKey: key, remove: true } : { threadKey: key, note }),
    })
    const json = await res.json().catch(() => ({})) as { error?: string }
    if (!res.ok) {
      toast({ title: note === null ? 'Could not remove the star' : 'Could not star this conversation', description: json.error ?? 'Try again.', variant: 'destructive' })
      return false
    }
    void starsMutate()
    toast({ title: note === null ? 'Star removed' : 'Star saved for the team' })
    return true
  }, [starsMutate, toast])

  const setMark = useCallback(async (key: string, kind: ThreadMarkKind | null) => {
    const previous = marksData
    void marksMutate(
      (current) => ({ marks: [...(current?.marks ?? []).filter((m) => m.key !== key), ...(kind ? [{ key, kind, at: new Date().toISOString() }] : [])] }),
      { revalidate: false },
    )
    const res = await fetch('/api/inbox/marks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, kind }) })
    if (!res.ok) {
      void marksMutate(previous, { revalidate: true })
      toast({ title: 'Could not save the mark', description: 'The conversation keeps its previous state.', variant: 'destructive' })
      return
    }
    void marksMutate()
    if (key.startsWith('messenger:')) void mutateCache('/api/inbox/messenger-review')
  }, [marksData, marksMutate, toast, mutateCache])

  const moderateComment = useCallback(async (thread: UnifiedThread, action: CommentModeration) => {
    const res = await fetch('/api/inbox/comments', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, commentId: thread.nativeId, pageId: thread.pageId }),
    })
    const json = await res.json().catch(() => ({})) as { success?: boolean; error?: string }
    if (!res.ok || !json.success) {
      toast({ title: action === 'block' ? 'Could not ban this person' : action === 'delete' ? 'Could not delete the comment' : 'Could not update the comment', description: json.error ?? 'Facebook did not accept the change.', variant: 'destructive' })
      return
    }
    toast({
      title: action === 'block' ? `${thread.name} is banned from ${thread.source}` : action === 'delete' ? 'Comment deleted on Facebook' : action === 'hide' ? 'Comment hidden' : 'Comment visible again',
      description: action === 'block' ? 'Their comments are hidden and they can no longer comment or message the Page.' : undefined,
    })
    if (action === 'delete' || action === 'block') setSelectedKey(null)
    void mutateCache('/api/inbox/comments?pageId=all')
  }, [toast])

  useEffect(() => {
    const openStaffThread = (event: Event) => {
      const identity = staffConversationIdentity((event as CustomEvent<unknown>).detail)
      if (!identity) return
      const thread = staffConversationThread(identity, all)
      setDirectKey(isClientThread(thread) ? null : thread.key)
      selectedSnapshot.current = thread
      setSelectedKey(thread.key)
      setMobilePane('conversation')
      setPage('all'); setChannel('all'); setProduct('all'); setCampaign('all'); setQuery(''); setLiveOnly(false); setQueueView('all')
    }
    window.addEventListener(STAFF_CONVERSATION_EVENT, openStaffThread)
    return () => window.removeEventListener(STAFF_CONVERSATION_EVENT, openStaffThread)
  }, [all])

  /**
   * Deep link from a delivery row: /dashboard/inbox?find=<phone>&name=<customer>.
   * Read once from the URL (not useSearchParams: no Suspense boundary needed)
   * and resolved only after every channel has answered, otherwise a Messenger
   * list that arrived first would make the phone look unknown.
   */
  const deepLink = useRef<{ phones: string[]; name: string; threadKey: string } | null | undefined>(undefined)
  if (deepLink.current === undefined) {
    const params = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search)
    const phones = (params?.get('find') ?? '').split(',').map((p) => p.trim()).filter(Boolean)
    const name = params?.get('name')?.trim() ?? ''
    // /dashboard/inbox?thread=<stable key>: the AI Agent console's "Open conversation".
    const threadKey = holdThread ?? params?.get('thread')?.trim() ?? ''
    deepLink.current = phones.length || name || threadKey ? { phones, name, threadKey } : null
  }
  useEffect(() => {
    const target = deepLink.current
    if (!target || deliveryConversation) return
    const settled = (mData || mError) && (wData || wError) && (cData || cError)
    if (!settled) return
    deepLink.current = null
    if (target.threadKey) {
      const thread = all.find((t) => t.key === target.threadKey || stableThreadKey(t) === target.threadKey)
      setPage('all'); setChannel('all'); setProduct('all'); setCampaign('all'); setLiveOnly(false); setQueueView('all')
      if (thread) {
        setDirectKey(isClientThread(thread) ? null : thread.key)
        if (isJobComment(thread)) setQueueView('job-comments')
        else if (privateRecruitmentWaiting(thread)) setQueueView('recruitment')
        else if (jobReviewWaiting(thread)) setQueueView('job-review')
        selectedSnapshot.current = thread
        setSelectedKey(thread.key)
        setMobilePane('conversation')
      } else {
        toast({ title: 'Conversation not in the loaded list', description: 'The list includes recent chats and a selection of older conversations. Check the original channel for older messages.' })
      }
      window.history.replaceState(null, '', '/dashboard/inbox')
      return
    }
    // No cleanup cancel: `all` refreshes every poll, which would abort the
    // lookup below before it answered. The link is consumed exactly once.
    const open = (found: ReturnType<typeof findCustomerThreads>, candidates: UnifiedThread[] = all) => {
      setPage('all'); setChannel('all'); setProduct('all'); setCampaign('all'); setLiveOnly(false); setQueueView('all')
      const direct = found.matchedOn !== 'phone' && exactOrderThread(candidates, target.phones)
      setQuery(direct ? '' : found.query)
      if (direct) {
        selectedSnapshot.current = direct
        setDirectKey(direct.key)
        setSelectedKey(direct.key)
        setMobilePane('conversation')
      } else if (found.threads.length) {
        const thread = found.threads[0]
        selectedSnapshot.current = thread
        setSelectedKey(thread.key)
        setMobilePane('conversation')
        if (found.threads.length > 1) {
          toast({ title: `${found.threads.length} conversations for ${target.name || target.phones[0]}`, description: found.matchedOn === 'name' ? 'Matched by name only (the phone on the order has no WhatsApp thread). The newest is open; check it is the right person.' : 'The newest is open; the others are in the list on the left.' })
        } else if (found.matchedOn === 'name' && target.phones.length) {
          toast({ title: `Matched by name: ${target.name}`, description: 'The phone on the order has no WhatsApp thread, so this is the newest conversation under that name. Check it is the right person.' })
        }
      } else {
        toast({ title: 'No conversation found', description: `${target.name || 'This customer'}${target.phones.length ? ` (${target.phones.join(', ')})` : ''} has no Messenger or WhatsApp thread here. The order may have come by phone or shop visit.` })
      }
      window.history.replaceState(null, '', '/dashboard/inbox')
    }
    const customer = { phones: target.phones, name: target.name }
    const loaded = findCustomerThreads(all, customer)
    const needles = phoneNeedles(target.phones)
    if (loaded.matchedOn === 'phone' || !needles.length) { open(loaded); return }
    // The list holds only the newest WhatsApp threads; a customer who ordered
    // months ago is still in the database, and the API searches it by wa_id.
    Promise.all(needles.map((needle) => readInbox('/api/inbox/whatsapp?q=' + encodeURIComponent(needle)).catch(() => ({ contacts: [] }))))
      .then((bodies: { contacts?: Parameters<typeof fromWhatsApp>[0][] }[]) => {
        const older = bodies.flatMap((body) => body.contacts ?? []).map(fromWhatsApp).filter((row) => !all.some((r) => r.key === row.key))
        const candidates = [...new Map([...all, ...older].map(row => [row.key, row])).values()]
        open(findCustomerThreads(candidates, customer), candidates)
      })
      .catch(() => open(loaded))
  }, [deliveryConversation, all, mData, wData, cData, mError, wError, cError, toast])

  /**
   * Options come from the selected channel, not from everything.
   *
   * Built from `all`, the dropdown offered Messenger-only products while
   * WhatsApp was selected, so choosing one emptied the list - the filter read
   * as broken when it was really offering choices that could never match.
   */
  const leads = useMemo(() => displayRows.filter(isLeadVisible), [displayRows])
  const jobComments = useMemo(() => displayRows.filter(row => isJobComment(row) && (page === 'all' || row.pageId === page)), [displayRows, page])
  const pages = useMemo(() => mergePageOptions([
    ...(mData?.pages ?? []), ...(cData?.pages ?? []),
  ], all.filter(row => isLeadVisible(row) || isJobComment(row))), [mData?.pages, cData?.pages, all])
  const pageScoped = useMemo(() => page === 'all' ? leads : leads.filter((row) => row.pageId === page), [leads, page])
  const starredCount = pageScoped.filter(row => row.star).length
  const waitingJobs = jobComments.filter(jobCommentWaiting).length
  // Match the whole Page count even when sales filters would hide a job
  // enquiry. Keep those filters intact for the return to the customer queue.
  const applicants = useMemo(() => pageScoped.filter(privateRecruitmentWaiting), [pageScoped])
  const jobChecks = useMemo(() => pageScoped.filter(jobReviewWaiting), [pageScoped])
  const matchingJobChecks = useMemo(() => filterThreads(jobChecks, {
    channel: 'all', ad: 'all', query, unreadOnly: false,
  }), [jobChecks, query])
  const matchingJobComments = useMemo(() => filterThreads(jobComments, {
    channel: 'comment', ad: 'all', query, unreadOnly: false, jobComments: true,
  }), [jobComments, query])
  const matchingApplicants = useMemo(() => filterThreads(applicants, {
    channel: 'all', ad: 'all', query, unreadOnly: false,
  }), [applicants, query])

  // AI first. Where the AI Agent is live, a fresh customer message is the AI's
  // to answer: the lead leaves the team's "Needs reply" and comes back only
  // when the AI holds it, when someone takes it over, or when the AI has not
  // answered inside the grace period. The AI's verdicts also tell the queue
  // what it held and what it sent, so nobody answers twice.
  const aiView = aiAgent.view
  const aiLive = anyLive(aiView?.live)
  const aiAnswers = useCallback((row: (typeof all)[number]) => aiFirst({
    thread: originals.get(row.key) ?? row, waiting: isWaitingOnUs(originals.get(row.key) ?? row), live: aiView?.live, lastPassAt: aiView?.lastPassAt,
    held: aiAgent.heldFor(row.key, row.updatedAt) !== null, takenOver: aiTakenOver.has(row.key),
    lastHumanSendAt: humanSentAt.current.get(row.key) ?? null,
  }) === 'answering', [aiView, aiAgent.heldFor, aiTakenOver, originals])

  const inChannel = useMemo(
    () => channel === 'all' ? pageScoped : pageScoped.filter(t => t.channel === channel),
    [pageScoped, channel],
  )
  const products = useMemo(() => productOptions(inChannel), [inChannel])
  const campaigns = useMemo(() => campaignOptions(inChannel), [inChannel])
  const orderedRows = useMemo(
    () => {
      if (deliveryFocus) {
        const keys = new Set(deliveryFocus.threads.map((thread) => thread.key))
        return sortThreads(all.filter((thread) => keys.has(thread.key)), 'recent')
      }
      if (queueView === 'recruitment') return newestConversations(matchingApplicants, queueView)
      if (queueView === 'job-comments') return newestConversations(matchingJobComments, queueView)
      if (queueView === 'job-review') return newestConversations(matchingJobChecks, queueView)
      const ordered = newestConversations(
        filterThreads(pageScoped, {
          channel: channel,
          ad: 'all',
          unreadOnly: false,
          query,
          // Queue views can narrow attention without changing newest-first order.
          product,
          campaign,
          liveOnly,
        }),
        queueView,
      )
      // The AI's leads leave "Needs reply" and gather behind the "AI answering" chip.
      if (!aiLive || queueView !== 'needs-reply-24h') return ordered
      return ordered.filter((row) => aiAnswers(row) === showAiAnswering)
    },
    [deliveryFocus, all, matchingJobComments, matchingJobChecks, matchingApplicants, pageScoped, channel, query, product, campaign, liveOnly, queueView, aiLive, aiAnswers, showAiAnswering],
  )

  const { rows, contextCount } = useMemo(() => groupCustomerReplies(
    orderedRows, queueView, query, Boolean(deliveryFocus || (aiLive && showAiAnswering)),
  ), [orderedRows, queueView, query, deliveryFocus, aiLive, showAiAnswering])

  // A product picked on one channel usually does not exist on the next, and a
  // filter naming something absent hides every lead with no way to tell why.
  useEffect(() => {
    if (product !== 'all' && !products.some((p) => p.key === product)) setProduct('all')
    if (campaign !== 'all' && !campaigns.some((c) => c.id === campaign)) setCampaign('all')
  }, [products, campaigns, product, campaign])

  const selection = useMemo(() => {
    const loaded = all.find(r => r.key === selectedKey)
    if (loaded) return loaded
    const saved = selectedSnapshot.current
    if (!saved || saved.key !== selectedKey) return null
    if (saved.channel !== 'messenger') return saved
    return { ...saved, mark: effectiveMark(marksByKey.get(saved.key), saved.updatedAt), star: starsByKey[saved.key] ?? null }
  }, [all, selectedKey, marksByKey, starsByKey])

  const shown = selection && (displayed.get(selection.key) ?? selection)
  const selected = visibleSelection(shown, directKey, deliveryFocus?.threads, queueView) ? selection : null
  const currentSort = selected && teamSort(selected, sorting)
  const sortTurn = async (latestId: string, target: SortDestination | null) => {
    if (!selected || !selected.updatedAt || !sorting?.success || sortingError || deliveryFocus) return
    const {key, updatedAt: at} = selected
    try {
      const res = await fetch('/api/inbox/sorting', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({key, at, latestId, target, version: currentSort?.version ?? null}) })
      const data = await res.json() as {success?: boolean, sort?: TeamSort | null}
      if (!res.ok || !data.success || (target ? data.sort?.target !== target : data.sort !== null)) throw new Error()
      await refreshSorts(previous => {
        const sorts = { ...previous?.sorts }
        if (data.sort) sorts[key] = data.sort
        else delete sorts[key]
        return { success: true as const, sorts }
      }, { revalidate: false })
      const list = target === 'customer' ? 'Customer replies' : selected.channel === 'comment' ? 'Job comments' : 'Recruitment'
      toast({title: target ? 'Moved to ' + list : 'Team sorting undone',
        description: 'Still unanswered. You can change the list from this conversation.'})
    } catch {
      void refreshSorts().catch(() => {})
      toast({title: 'Could not confirm sorting', description: 'Refresh and check the latest message before trying again.', variant: 'destructive'})
    }
  }
  // The same contact can still be opened through All or a delivery link.
  // In the job lists a display hint must never prefill a customer order.
  const jobSelection = Boolean(selected && shown && ((jobCheckView || recruitmentView) && jobAdList(selected)
    || (shown !== selected && (jobQueue(shown) || jobQueue(selected)))))
  const allowOrder = Boolean(selected && isClientThread(selected) && !jobSelection && !session.replyOnly)
  // A refresh can move the open chat to Recruitment. Release its mobile
  // overlay and presence immediately, keeping the staff member's draft.
  useEffect(() => {
    if (selected) {
      selectedSnapshot.current = selected
      if (directKey && (selected.key !== directKey || isClientThread(selected))) setDirectKey(null)
      return
    }
    if (!selection) return
    selectedSnapshot.current = null
    setSelectedKey(null)
    setMobilePane('queue')
  }, [selection, selected, directKey])

  // Who else is on which lead. Announced only while the inbox is the active
  // surface so a tab parked on the setup panel does not look like an agent
  // sitting on a customer.
  const presence = useInboxPresence(viewer, active && selected ? selected.key : null)
  const othersHere = selected ? presence.byThread.get(selected.key) ?? [] : []
  // Someone else got here first, so this tab reads but does not write. Replying
  // and creating orders are the two actions that reach the customer twice.
  const locked = Boolean(selected) && !presence.isHolder && Boolean(presence.holder)

  // The AI Agent is answering the open lead: this tab reads, offers "Take over"
  // and sends no heartbeat - a look must not stop the AI. A teammate who got
  // here first but only watches changes nothing; one who claimed the lead or
  // is typing does (the human lock wins). Once a person holds the composer -
  // a held lead, or one they took over - the heartbeat keeps the AI off it.
  const aiHasSelected = Boolean(selected) && aiAnswers(selected!)
  const holderIdle = !presence.holder?.claimedAt && !presence.holder?.composing
  const aiLocked = aiHasSelected && (!locked || holderIdle)
  useAiAgentHeartbeat(active && selected && isClientThread(selected) && !aiLocked ? selected.key : null)
  // Taking a lead from the AI is a claim every tab sees: a teammate who was
  // watching reads "X has this lead", and the AI records "an agent has it".
  const takeOverFromAi = () => {
    if (!selected) return
    presence.takeOver()
    setAiTakenOver((previous) => new Set(previous).add(selected.key))
  }

  // Pre-fill the order with the WhatsApp number and the ad's product as soon as
  // a lead is opened. seedOrderFromThread only fills empty, untouched fields and
  // never marks them touched, so the AI draft and the agent still override it.
  useEffect(() => {
    if (selected && allowOrder) updateSession(selected.key, (state) => seedOrderFromThread(state, selected))
  }, [selected, allowOrder, updateSession])

  // Transcript for the open lead. Comments have no thread, so the URL is null
  // and SWR simply does not fetch.
  const transcriptKey = selected ? stableMessengerTranscriptUrl(selected) ?? transcriptUrl(selected) : null
  const conversationVisible = active && Boolean(selected) && (mobilePane === 'conversation' || (mobilePane === 'queue' && desktop) || (mobilePane === 'order' && wide))
  const visibleTranscriptKey = conversationVisible ? transcriptKey : null
  useEffect(() => { activeTranscript.current = visibleTranscriptKey }, [visibleTranscriptKey])
  const { data: tData, error: tError, isLoading: tLoading, isValidating: tv, mutate: tMutate } = useSWR<{
    messages?: unknown[]
    hasMore?: boolean
    rateLimited?: boolean
    syncError?: string
  }>(visibleTranscriptKey, fetcher, { ...backgroundPolling, keepPreviousData: false, refreshInterval: active ? (isLive ? 30_000 : 4_000) : 0 })
  const transcriptSnapshots = useRef<Record<string, NonNullable<typeof tData>>>({})
  useEffect(() => {
    if (selectedKey && tData) transcriptSnapshots.current[selectedKey] = tData
  }, [selectedKey, tData])
  const transcriptData = tData ?? (selectedKey ? transcriptSnapshots.current[selectedKey] : undefined)
  // A thread that answers with ZERO messages right after being opened (typically a deep link from an order
  // row, before the sync has caught up) gets one automatic re-fetch after a short pause, so the agent is not
  // left staring at an empty pane that fills only when they click around.
  const emptyRetried = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!selectedKey || !visibleTranscriptKey || tLoading || tError) return
    if (!tData || (tData.messages?.length ?? 0) > 0 || tData.rateLimited || tData.syncError) return
    if (emptyRetried.current.has(selectedKey)) return
    emptyRetried.current.add(selectedKey)
    const timer = setTimeout(() => { void tMutate() }, 1500)
    return () => clearTimeout(timer)
  }, [selectedKey, visibleTranscriptKey, tData, tLoading, tError, tMutate])

  const messages = useMemo<PresentedLeadMessage[]>(
    () => {
      if (!selected) return []
      const normalized = normaliseMessages(selected, transcriptData)
      if (selected.channel !== 'whatsapp') return presentTranscript(normalized)
      const raw = (transcriptData?.messages ?? []) as { id: string; type?: string; status?: string | null }[]
      return presentTranscript(normalized, raw)
    },
    [selected, transcriptData],
  )
  const latestCustomerMessage = messages.findLast((message) => !message.fromBusiness)
  // Photos, videos and shared reels are read by the AI itself before drafting
  // (lib/inbox/attachment-reader); only voice notes/files, or media the server
  // failed to open, stay invisible to it.
  const attachmentsUnread = selected ? Boolean(sessions[selected.key]?.attachmentsUnread) : false
  const unreadableKinds = latestCustomerMessage?.attachments.filter((a) => !isReadableAttachmentType(a.type)) ?? []
  const unreadCustomerAttachment = selected?.channel === 'messenger' && (unreadableKinds.length > 0 || attachmentsUnread)
  const draftInput = selected?.channel === 'whatsapp' ? {
    scope: { phoneNumberId: selected.phoneNumberId ?? '', waId: selected.recipientId ?? '' }, messages,
    loading: tLoading, error: !!tError || !!transcriptData?.syncError, hasMore: transcriptData?.hasMore, readiness: greenContext,
  } : null
  // Drafting only waits for states that clear on their own. Content the AI
  // cannot read no longer pauses it: the agent could never fix that by looking,
  // so the draft is written and the gap is reported instead.
  const aiBlockedReason = session.orderOperation.pair || session.orderOperation.created?.pair
    ? 'Two products selected. Review both items in Quick order before confirming.'
    : selected && (jobAdList(selected) || jobSelection)
    ? 'This chat has recruitment activity. Check the latest messages before replying.'
    : selected?.jobAdComment
    ? 'Job comment · Reply manually. This message goes to their private inbox.'
    : selected && manualCustomerReview(selected)
    ? 'This applicant also needs customer support. Check their messages and reply manually.'
    : selected?.recruitment
    ? 'Recruitment handles this enquiry. Check the latest messages before replying.'
    : draftInput ? whatsappDraftBlock(draftInput) : null
  const readabilityNotice = aiBlockedReason ? null : unreadCustomerAttachment
    ? unreadableKinds.length > 0
      ? `The latest customer message is a ${unreadableKinds[0].type === 'audio' ? 'voice note' : 'file'} the AI cannot read - open it yourself before sending.`
      : 'The AI could not open the customer\u2019s latest photo or video (link expired or reader unavailable) - look at it before sending.'
    : draftInput ? whatsappDraftNotice(draftInput) : null

  // Queue metadata changes invalidate the open transcript as well.
  useEffect(() => { if (visibleTranscriptKey) void mutateCache(visibleTranscriptKey) }, [visibleTranscriptKey, selected?.updatedAt, selected?.messageCount, mutateCache])

  const runAssist = useCallback(async (thread: UnifiedThread, msgs: LeadMessage[], force: boolean) => {
    if (aiBlockedReason) {
      updateSession(thread.key, (state) => ({ ...state, assistError: aiBlockedReason }))
      return
    }
    // Empty turns (a thread whose only message Meta never delivered) are no
    // longer refused here with "No readable message text": the server answers
    // such a thread with the team's opener (greg, 9 Oct), and on WhatsApp it
    // reads the stored conversation itself anyway.
    const turns = toTurns(thread, msgs)
    const request = ++assistSequence.current
    const version = sessions[thread.key]?.draftVersion ?? 0
    const contextVersion = thread.channel === 'whatsapp' ? greenContext?.readiness?.contextVersion : undefined
    updateSession(thread.key, (state) => ({ ...state, assisting: true, assisted: true, assistRequest: request, assistError: null }))
    try {
      const res = await fetch('/api/inbox/ai-assist', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(thread.channel === 'whatsapp'
          // The WhatsApp profile name is the customer's own; a thread with no
          // profile falls back to the wa id, which is a phone, not a name.
          ? { channel: 'whatsapp', phoneNumberId: thread.phoneNumberId, waId: thread.recipientId, expectedContextVersion: contextVersion,
            customerName: thread.name && thread.name !== thread.recipientId && !/^\+?\d[\d\s]*$/.test(thread.name) ? thread.name : '',
            pageName: thread.source, productHint: thread.product, adName: thread.adName, adId: thread.adId, customerId: thread.recipientId,
            business: sessions[thread.key]?.orderOperation.business || null,
            // Unreadable content never withholds a draft any more (the agent is
            // told about it instead), so the server's review gate is always waived.
            attachmentsReviewed: true }
          : { messages: turns, customerName: thread.name === 'Facebook user' ? '' : thread.name,
            pageName: thread.source, pageId: thread.pageId ?? null, channel: thread.channel, productHint: thread.product, adName: thread.adName, adId: thread.adId, customerId: thread.recipientId,
            business: sessions[thread.key]?.orderOperation.business || null,
            attachmentsReviewed: true }),
      })
      const json = await res.json()
      // The server is the authority on staleness: it checks contextVersion when the
      // draft starts and re-reads the transcript fingerprint when the model finishes,
      // answering CONTEXT_CHANGED if a message really arrived. Re-checking here against
      // the copies poller discarded good drafts, because context_version also ticks on
      // receipts and journal polls and `pending` is true during every 30s refresh.
      updateSession(thread.key, (state) => applyAssistResult(state, request, version, force, json))
    } catch (error) {
      updateSession(thread.key, (state) => applyAssistResult(state, request, version, force,
        { success: false, error: error instanceof Error ? error.message : 'Could not draft a reply' }))
    }
  }, [sessions, updateSession, aiBlockedReason, greenContext])



  // Opening a lead drafts the reply by itself, so the agent reads and sends. It
  // waits for two things the draft depends on: the transcript, and the ad the
  // customer clicked. A row can carry the ad id before the list has cached the
  // ad's product; drafting in that gap let the model pick a product of its own
  // (Roshni, 16 Sep). The server also resolves the product from the ad id, so
  // the wait is bounded - after 6s the draft goes ahead with what is known.
  // Once per thread per session, never over a draft the agent already has or
  // typed into, and only when the customer spoke last.
  const autoDraftAttempted = useRef<Set<string>>(new Set())
  const adPending = Boolean(selected?.adId && !selected.product && selected.productSource !== 'comment')
  useEffect(() => {
    if (!selected || !conversationVisible) return
    // A comment has no transcript to wait for: the comment itself is the whole
    // conversation (toTurns reads it from the snippet), and it is waiting on us
    // until we answer it. Without this branch comments only ever drafted when
    // the agent pressed "Draft with AI" (Rajen Vayty's "Hi", 9 Oct).
    const isComment = selected.channel === 'comment'
    if (!isComment && (tLoading || !transcriptData)) return
    const session = sessions[selected.key]
    if (autoDraftAttempted.current.has(selected.key) || session?.assisted || session?.assisting || session?.draft || session?.draftTouched) return
    const customerWaiting = isComment
      ? Boolean(selected.snippet?.trim()) && isWaitingOnUs(selected)
      : Boolean(latestCustomerMessage) && messages.length > 0 && !messages[messages.length - 1].fromBusiness
    // The AI Agent is answering this one: no browser draft until a person takes it over.
    if (aiBlockedReason || !customerWaiting || aiLocked) return
    const key = selected.key
    const fire = () => {
      if (autoDraftAttempted.current.has(key)) return
      autoDraftAttempted.current.add(key)
      void runAssist(selected, messages, false)
    }
    if (!adPending) { fire(); return }
    const timer = window.setTimeout(fire, 6_000)
    return () => window.clearTimeout(timer)
  }, [selected, conversationVisible, tLoading, transcriptData, sessions, aiBlockedReason, latestCustomerMessage, messages, adPending, runAssist, aiLocked])

  // Every lead still waiting on us (24h window) is drafted in the background, so
  // the agent finds the reply ready when they click. One thread at a time, newest
  // first, with a pause between - the OpenAI key is 30k tokens/minute. A thread
  // is drafted once per customer turn (key + updatedAt); one whose ad product has
  // not been resolved yet is left for the next pass, and one whose newest
  // customer message the AI cannot read (voice note, file) is skipped for good -
  // that block needs the agent's eyes. A failed pre-draft leaves the session
  // untouched, so opening the thread still runs the normal draft with its banner.
  const prefetched = useRef<Map<string, string>>(new Map())
  const prefetchBusy = useRef(false)
  const sessionsRef = useRef(sessions)
  useEffect(() => { sessionsRef.current = sessions }, [sessions])
  const recruitmentKeys = useRef(new Set<string>())
  useEffect(() => {
    const keys = new Set(all.filter(row => !isClientThread(row) || jobAdList(row) || jobQueue(displayed.get(row.key) ?? row)).map(row => row.key))
    recruitmentKeys.current = keys
    if (!keys.size) return
    for (const key of keys) {
      autoDraftAttempted.current.delete(key)
      prefetched.current.delete(key)
    }
    setSessions(previous => {
      let next = previous
      for (const key of keys) {
        if (!previous[key]) continue
        const session = stopSalesAssist(previous[key])
        if (session === previous[key]) continue
        if (next === previous) next = { ...previous }
        next[key] = session
      }
      return next
    })
  }, [all, displayed])
  useEffect(() => {
    if (!active || prefetchBusy.current) return
    const now = Date.now()
    // Leads the AI Agent is answering are not pre-drafted here: that is a second paid draft of the same turn.
    const queue = newestConversations(pageScoped.filter((row) => !recruitmentKeys.current.has(row.key) && row.channel !== 'comment' && row.key !== selected?.key && needsReplyWithin(row, NEEDS_REPLY_WINDOW_MS, now) && !aiAnswers(row)), 'needs-reply-24h', now).slice(0, 8)
    const next = queue.find((row) => {
      if (prefetched.current.get(row.key) === (row.updatedAt ?? '')) return false
      if (row.adId && !row.product && row.productSource !== 'comment') return false
      const s = sessionsRef.current[row.key]
      return !(s?.draft || s?.assisted || s?.assisting || s?.draftTouched)
    })
    if (!next) return
    prefetchBusy.current = true
    prefetched.current.set(next.key, next.updatedAt ?? '')
    const thread = next
    const run = async () => {
      let turns: ReturnType<typeof toTurns> = []
      if (thread.channel === 'messenger') {
        const url = stableMessengerTranscriptUrl(thread) ?? transcriptUrl(thread)
        if (!url) return
        const payload = await fetcher(url) as { messages?: unknown[] } | undefined
        if (recruitmentKeys.current.has(thread.key)) return
        const msgs = normaliseMessages(thread, payload)
        const newest = msgs.findLast((m) => !m.fromBusiness)
        if (!newest || msgs[msgs.length - 1]?.fromBusiness) return
        // A voice note or file no longer skips the thread: the draft is built from
        // the readable turns, and the composer says what the AI could not open.
        // Nothing readable at all is not skipped either - the server answers
        // that with the team's opener.
        turns = toTurns(thread, msgs)
      }
      const request = ++assistSequence.current
      const before = sessionsRef.current[thread.key]
      const version = before?.draftVersion ?? 0
      updateSession(thread.key, (state) => ({ ...state, assisting: true, assisted: true, assistRequest: request, assistError: null }))
      const res = await fetch('/api/inbox/ai-assist', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(thread.channel === 'whatsapp'
          ? { channel: 'whatsapp', phoneNumberId: thread.phoneNumberId, waId: thread.recipientId,
            customerName: thread.name && thread.name !== thread.recipientId && !/^\+?\d[\d\s]*$/.test(thread.name) ? thread.name : '',
            pageName: thread.source, productHint: thread.product, adName: thread.adName, adId: thread.adId, customerId: thread.recipientId,
            business: before?.orderOperation.business || null }
          : { messages: turns, customerName: thread.name === 'Facebook user' ? '' : thread.name,
            pageName: thread.source, pageId: thread.pageId ?? null, channel: thread.channel, productHint: thread.product, adName: thread.adName, adId: thread.adId, customerId: thread.recipientId,
            business: before?.orderOperation.business || null }),
      })
      const json = await res.json() as AssistResult
      if (json.success) updateSession(thread.key, (state) => applyAssistResult(state, request, version, false, json))
      else updateSession(thread.key, (state) => state.assistRequest === request ? { ...state, assisting: false, assisted: false, assistError: null } : state)
    }
    run()
      .catch(() => updateSession(thread.key, (state) => state.assisting ? { ...state, assisting: false, assisted: false, assistError: null } : state))
      .finally(() => { window.setTimeout(() => { prefetchBusy.current = false; setPrefetchTick((t) => t + 1) }, 1_500) })
  }, [active, pageScoped, selected?.key, sessions, updateSession, prefetchTick, aiAnswers])

  const orderController = useRef<QuickOrderController | null>(null)
  /** "Delivery date, Locality" when this send also changes the open order. */
  const [orderUpdateLabels, setOrderUpdateLabels] = useState('')
  const [quantityBlock, setQuantityBlock] = useState<string | null>(null)
  const send = async () => {
    const attachment = session.attachment
    if (!selected || sendsInFlight.current.has(selected.key) || (!draft.trim() && !attachment)) return
    const thread = selected
    const text = draft
    let outgoing = text
    const version = session.draftVersion
    sendsInFlight.current.add(thread.key)
    clearSendError(thread.key)
    updateSession(thread.key, (state) => ({ ...state, sending: true }))
    try {
      // A confirmation promises a delivery, so the order is recorded FIRST from
      // the Quick Order form; if the form is incomplete or the save fails, the
      // message stays in the box and the agent sees why. Sessions that already
      // created an order skip straight to sending.
      if (session.replyOnly && (isOrderConfirmationMessage(text) || containsExchangeTemplate(text))) {
        throw new Error('This draft is for a reply only. Check the customer and product before confirming an order.')
      }
      if (jobSelection && (isOrderConfirmationMessage(text) || containsExchangeTemplate(text))) {
        throw new Error('Order confirmation blocked in the job list. Check the conversation in All before creating an order.')
      }
      const quickOrder = allowOrder ? orderController.current : null
      const pairBlock = pairSendBlock(session.orderOperation, isOrderConfirmationMessage(text) || containsExchangeTemplate(text),
        Boolean(quickOrder?.pendingAmendments.length), text)
      if (pairBlock) throw new Error(pairBlock)
      if (quickOrder?.quantityBlock) throw new Error(quickOrder.quantityBlock)
      // Captured before anything is applied: applying empties the list.
      const promisedAmendments = quickOrder?.pendingAmendments.map((a) => ({ field: a.field, from: a.from, to: a.to })) ?? []
      let orderAction: ReplyOrderAction = 'none'
      // The same promise applies to an order that ALREADY exists: if this reply
      // moves the day, the address, the quantity or the item, that change is
      // written to the open order before the customer is told about it. Only
      // what the message actually states is applied (order-amendment.ts).
      if (quickOrder?.pendingAmendments.length) {
        const amended = await quickOrder.applyAmendments()
        if (!amended.ok) {
          // A NOTE on the open order is bookkeeping, not a promise to the client: if only notes were pending (the
          // panel merges its prefilled notes into the open order), the message still goes out and the agent is
          // told the note was not saved. A date / quantity / product / address change the message promises must
          // be written first, so those still block (owner, 8 Nov: "needed to send only a simple message").
          const onlyNotes = quickOrder.pendingAmendments.every((a) => a.field === 'notes')
          if (!onlyNotes) throw new Error(`Order not changed, message not sent. ${amended.error ?? ''}`.trim())
          toast({ title: 'Message sent - order note not saved', description: amended.error ?? 'The note on the open order could not be written.', variant: 'destructive' })
        } else {
          orderAction = 'amended'
        }
      }
      // An exchange confirmation promises the rider the same way, so the exchange
      // row is recorded first too (Rs 0, faulty unit collected).
      if ((isOrderConfirmationMessage(text) || containsExchangeTemplate(text)) && quickOrder && !quickOrder.created) {
        // An order without a phone cannot be delivered or called back; the
        // agent gets the customer's number first, then confirms.
        if (!session.order.contact1.replace(/\D/g, '').length) {
          throw new Error('Order not created, confirmation not sent: this reply confirms an order but there is no contact number. Ask the customer for their number first and enter it in Quick order, or reword the reply if it only answers a question.')
        }
        const outcome = await quickOrder.submit()
        if (!outcome.ok) {
          throw new Error(`Order not created, confirmation not sent. ${outcome.error ?? ''}`.trim())
        }
        orderAction = 'created'
        if (outcome.dateMoved) outgoing = moveConfirmedDay(text, outcome.dateMoved.from, outcome.dateMoved.to)
      }
      // What the agent did against what the AI proposed, stored by the server
      // next to the send so the admin can review where the draft fell short.
      const audit: ReplyAudit = {
        customerName: thread.name && thread.name !== 'Facebook user' && thread.name !== thread.recipientId ? thread.name : session.order.customerName || null,
        customerText: latestCustomerMessage?.text?.trim() || null,
        business: session.orderOperation.business || null,
        aiDraft: session.aiDraft,
        aiNotice: session.assistNotice,
        aiError: session.assistError,
        ...classifyReplyOrigin({ draftOrigin: session.draftOrigin, aiDraft: session.aiDraft, sentText: outgoing }),
        orderAction,
        salesType: session.order.salesType ?? null,
        aiOrder: auditedOrder(session.aiOrder),
        sentOrder: session.replyOnly || session.orderOperation.pair || session.orderOperation.created?.pair ? null : auditedOrder(session.order),
        touchedFields: Object.entries(session.orderTouched).filter(([, touched]) => touched).map(([field]) => field),
        amendments: promisedAmendments.length ? promisedAmendments : null,
        hasAttachment: Boolean(attachment),
      }
      const result: Awaited<ReturnType<typeof sendLeadReply>> & { savedLocally?: boolean; warning?: string; viaPrivateReply?: boolean } = await sendLeadReply(thread, outgoing, attachment ? { url: attachment.url, kind: attachment.kind, mime: attachment.mime } : null, audit)
      if (!result.success) throw new Error(result.error ?? 'The server could not confirm this send.')
      updateSession(thread.key, (state) => completeSend(state, text, version))
      humanSentAt.current.set(thread.key, Date.now())
      if (thread.channel === 'messenger') void mutateCache('/api/inbox/messenger-review')
      const url = stableMessengerTranscriptUrl(thread) ?? transcriptUrl(thread)
      if (url && activeTranscript.current === url) void mutateCache(url)
      void mutateCache(thread.channel === 'messenger' ? messengerListKey : thread.channel === 'whatsapp' ? '/api/inbox/whatsapp' : '/api/inbox/comments?pageId=all')
      if (result.usedHumanAgentTag) toast({ title: 'Sent outside the 24h window', description: 'Delivered using the human agent tag.' })
      if (result.viaPrivateReply) toast({ title: 'Sent as a private reply to their comment', description: result.warning ?? 'Meta allows one per comment; you can write again once the customer answers.' })
      const warning = thread.channel === 'whatsapp' ? whatsappAcceptedWarning(result) : null
      if (warning) toast({ title: 'Sent to WhatsApp', description: warning })
    } catch (error) {
      setSendErrors((previous) => ({ ...previous, [thread.key]: error instanceof Error && error.message ? error.message : 'The send response could not be confirmed.' }))
    } finally {
      sendsInFlight.current.delete(thread.key)
      updateSession(thread.key, (state) => ({ ...state, sending: false }))
    }
  }

  // The spinner belongs to the agent's own click. Four background polls (4-30 s,
  // Graph calls that take seconds) kept the icon turning and the button disabled
  // almost permanently, and a page reload simply restarted them (15 Oct).
  const [refreshing, setRefreshing] = useState(false)
  const refresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      const results = await Promise.allSettled([mMutate(), wMutate(), cMutate(), ...(sorting?.success ? [refreshSorts()] : []), ...(visibleTranscriptKey ? [tMutate()] : [])])
      if (results.every((result) => result.status === 'fulfilled')) setLastChecked(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }))
    } finally {
      setRefreshing(false)
    }
  }
  const syncFacebook = async () => {
    if (syncInFlight.current) return
    syncInFlight.current = true
    setSyncing(true)
    setSyncError(null)
    const selectedHistoryUrl = selected?.channel === 'messenger' && visibleTranscriptKey ? visibleTranscriptKey + '&refresh=1' : null
    try {
      // Only this explicit action asks Facebook to backfill history.
      const urls = [messengerListKey + '&refresh=1', '/api/inbox/comments?pageId=all&refresh=1']
      const results = await Promise.allSettled(urls.map((url) => readInbox(url)))
      // List sync discovers Graph conversation IDs for webhook-only threads.
      // Hydrate the captured customer only after that discovery has finished.
      if (selectedHistoryUrl) {
        try { results.push({ status: 'fulfilled', value: await readInbox(selectedHistoryUrl) }) }
        catch (error) { results.push({ status: 'rejected', reason: error }) }
      }
      const warnings = results.flatMap((result) => result.status === 'rejected'
        ? [result.reason instanceof Error ? result.reason.message : 'Facebook synchronization failed']
        : result.value.syncError ? [String(result.value.syncError)] : [])
      if (warnings.length) setSyncError(Array.from(new Set(warnings)).join(' '))
      await refresh()
    } finally {
      syncInFlight.current = false
      setSyncing(false)
    }
  }
  useEffect(() => {
    if (!mv && !wv && !cv && (mData || wData || cData) && !mError && !wError && !cError)
      setLastChecked(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }))
  }, [mv, wv, cv, mData, wData, cData, mError, wError, cError])
  const errors = [mError && 'Messenger', wError && 'WhatsApp', cError && 'Comments', wData?.additionalCopiesUnavailable && 'additional WhatsApp copies'].filter(Boolean)

  const loading = (ml || wl || cl) && !mData && !wData && !cData
  const awaiting = rows.filter(leadWaiting).length
  // Counted over the whole scope, so the pill stays true whichever view is open.
  const now = Date.now()
  const waiting24h = pageScoped.filter((r) => leadWaiting24h(r, now))
  const aiAnswering = aiLive ? waiting24h.filter(aiAnswers).length : 0
  const needsReply24h = waiting24h.length - aiAnswering
  const currentHolds = aiView?.held && mData && wData && cData && marksData && !errors.length
    ? waiting24h.filter(row => isWaitingOnUs(row) && aiAgent.heldFor(row.key, row.updatedAt)).length
    : null
  const aiChipActive = aiLive && showAiAnswering && queueView === 'needs-reply-24h'
  const needsReplyActive = queueView === 'needs-reply-24h' && !aiChipActive
  const clientSilent24h = pageScoped.filter((r) => clientSilentWithin(r, NEEDS_REPLY_WINDOW_MS, now)).length
  const toCallCount = pageScoped.filter((r) => needsCall(r, now)).length
  const activeFilters = (pageOnly ? [page !== 'all'] : [channel !== 'all', product !== 'all', campaign !== 'all', liveOnly, page !== 'all']).filter(Boolean).length

  return (
    <div className="flex h-full min-h-0 w-full flex-1 overflow-hidden rounded-xl border border-border bg-card">
      {/* Column 1: the queue. */}
      <div className={`${selected && mobilePane !== 'queue' ? 'hidden lg:flex' : 'flex'} w-full min-h-0 shrink-0 flex-col overflow-hidden border-r border-border lg:w-[320px] xl:w-[350px]`}>
        <div className="flex min-w-0 flex-col gap-2.5 border-b border-border p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-baseline gap-2">
              <h2 className="flex items-center gap-1.5 text-base font-semibold">
                Leads
                {lastChecked && !errors.length ? <span className={`h-2 w-2 rounded-full sm:hidden ${isLive ? 'bg-emerald-500' : 'bg-muted-foreground/50'}`} title={`${isLive ? 'Live' : 'Auto-updates'} · checked ${lastChecked}`}><span className="sr-only">{isLive ? 'Live' : 'Auto-updates'}, checked {lastChecked}</span></span> : null}
              </h2>
              <span className="truncate text-xs text-muted-foreground tabular-nums">
                {rows.length} shown · {awaiting} waiting
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant={filtersOpen ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => setFiltersOpen((value) => !value)}
                aria-expanded={filtersOpen}
                aria-controls="leads-filters"
                className={deliveryFocus ? 'hidden' : 'h-9 gap-1.5 px-2.5 text-xs lg:h-8'}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                Filters{activeFilters ? ` · ${activeFilters}` : ''}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => { void refresh() }}
                disabled={refreshing}
                aria-label="Refresh leads"
                className="h-9 w-9 lg:h-8 lg:w-8"
              >
                <RefreshCw
                  className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </Button>
            </div>
          </div>

          {/* One quiet line: a green dot says "live" so the words can stay short on a phone. */}
          <p className={`${errors.length ? 'flex' : 'hidden sm:flex'} items-center gap-1.5 text-xs text-muted-foreground`} role="status">
            {errors.length ? null : lastChecked ? <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${isLive ? 'bg-emerald-500' : 'bg-muted-foreground/50'}`} aria-hidden="true" /> : null}
            <span className="truncate">
              {errors.length ? 'Retrying ' + errors.join(', ') + ' · keeping loaded conversations' : lastChecked ? (isLive ? 'Live · checked ' : 'Auto-updates · checked ') + lastChecked : 'Connecting to your inbox…'}
            </span>
          </p>
          {syncError || mData?.syncError || cData?.syncError ? <p role="status" className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-600 dark:text-amber-400">Facebook updates are delayed; showing saved conversations. Retry sync later. {syncError || mData?.syncError || cData?.syncError}</p> : null}
          {mData?.doneSyncError ? <p role="status" className="text-[11px] text-amber-600 dark:text-amber-400">{mData.doneSyncError} Chats closed in Business Suite may still show as waiting.</p> : null}

          {/* Order = the agent's day. Row 1: what a teammate flagged. Row 2: the two
              things that need a human now (reply, call). Row 3: watch lists. Anything
              with work in it glows red; the pressed one goes solid. */}
          {/* Two columns at every width: the queue column is ~320px on desktop, so four
              across truncated every label. Phone: taller chips, count is the loudest thing. */}
          <div ref={queueTabsRef} className={deliveryFocus ? 'hidden' : '-mx-3 flex gap-1.5 overflow-x-auto px-3 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-2 sm:gap-1 sm:overflow-visible sm:px-0 [&::-webkit-scrollbar]:hidden'} role="group" aria-label="Queue">
            <button
              type="button"
              onClick={() => switchQueue('starred')}
              aria-pressed={queueView === 'starred'}
              title="Conversations a teammate flagged with a written explanation of the problem"
              className={`${QUEUE_CHIP} order-6 sm:order-none sm:col-span-2 ${queueView === 'starred' ? QUEUE_CHIP_URGENT_ON : starredCount ? QUEUE_CHIP_URGENT : QUEUE_CHIP_IDLE}`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Star className={`h-3.5 w-3.5 shrink-0 sm:h-3 sm:w-3 ${queueView === 'starred' || starredCount ? 'fill-current' : ''}`} aria-hidden="true" />
                <span className="truncate">Starred<span className="hidden sm:inline"> · flagged by the team</span></span>
              </span>
              <span className={QUEUE_COUNT}>{starredCount}</span>
            </button>
            <button
              type="button"
              onClick={() => switchQueue('needs-reply-24h')}
              aria-pressed={needsReplyActive}
              title="Customers waiting for the team in the last 24 hours. Job enquiries have separate lists."
              className={`${QUEUE_CHIP} order-1 sm:order-none ${needsReplyActive ? QUEUE_CHIP_URGENT_ON : needsReply24h ? QUEUE_CHIP_URGENT : QUEUE_CHIP_IDLE}`}
            >
              <span className="min-w-0 text-left sm:whitespace-normal sm:leading-tight">Customer replies <span className="text-[11px]">· 24h</span></span>
              <span className={QUEUE_COUNT}>{needsReply24h}</span>
            </button>
            <button
              type="button"
              onClick={() => switchQueue('to-call')}
              aria-pressed={queueView === 'to-call'}
              title="WhatsApp leads silent for 24h+ after our last message. Meta no longer lets us text them - call from your phone and log the outcome inside."
              className={`${QUEUE_CHIP} order-2 sm:order-none ${queueView === 'to-call' ? QUEUE_CHIP_URGENT_ON : toCallCount ? QUEUE_CHIP_URGENT : QUEUE_CHIP_IDLE}`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Phone className="h-3.5 w-3.5 shrink-0 sm:h-3 sm:w-3" aria-hidden="true" />
                <span className="truncate">To call<span className="hidden sm:inline"> · silent 24h+</span></span>
              </span>
              <span className={QUEUE_COUNT}>{toCallCount}</span>
            </button>
            <button
              type="button"
              onClick={() => switchQueue('client-silent-24h')}
              aria-pressed={queueView === 'client-silent-24h'}
              title="You replied in the last 24 hours and the client has not written back"
              className={`${QUEUE_CHIP} order-4 sm:order-none ${queueView === 'client-silent-24h' ? QUEUE_CHIP_ON : QUEUE_CHIP_IDLE}`}
            >
              <span className="truncate">No reply<span className="hidden sm:inline"> · 24h</span></span>
              <span className={QUEUE_COUNT}>{clientSilent24h}</span>
            </button>
            <button
              type="button"
              onClick={() => switchQueue('all')}
              aria-pressed={queueView === 'all'}
              className={`${QUEUE_CHIP} order-5 sm:order-none ${queueView === 'all' ? QUEUE_CHIP_ON : QUEUE_CHIP_IDLE}`}
            >
              <span className="truncate">All</span>
              <span className={QUEUE_COUNT}>{pageScoped.length}</span>
            </button>
            <button
              type="button"
              onClick={() => switchQueue('recruitment')}
              aria-pressed={recruitmentView}
              title="Private Messenger and WhatsApp applications waiting for a reply, including older chats"
              className={`${QUEUE_CHIP} ${applicants.length ? 'order-1' : 'order-7'} sm:order-none sm:flex-col sm:items-start sm:gap-0.5 ${recruitmentView ? QUEUE_CHIP_ON : QUEUE_CHIP_IDLE}`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Users className="h-3.5 w-3.5 shrink-0 sm:h-3 sm:w-3" aria-hidden="true" />
                <span className="truncate">Recruitment</span>
              </span>
              <span className={QUEUE_COUNT}>{applicants.length}<span className="sr-only sm:not-sr-only"> waiting</span></span>
            </button>
            <button
              type="button"
              onClick={() => switchQueue('job-comments')}
              aria-pressed={jobView}
              title="Public job comments on the selected Page, including older replies"
              className={`${QUEUE_CHIP} order-7 sm:order-none sm:flex-col sm:items-start sm:gap-0.5 ${jobView ? QUEUE_CHIP_ON : QUEUE_CHIP_IDLE}`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <MessageSquare className="h-3.5 w-3.5 shrink-0 sm:h-3 sm:w-3" aria-hidden="true" />
                <span className="truncate">Job comments</span>
              </span>
              <span className="text-sm font-bold tabular-nums sm:whitespace-normal sm:text-left sm:text-[11px] sm:font-semibold">{waitingJobs} waiting · {jobComments.length} total</span>
            </button>
            {aiLive ? (
              // AI first: what the AI Agent has in hand right now. Not the team's
              // work - shown on request, read-only inside, "Take over" to claim one.
              <button
                type="button"
                onClick={() => { switchQueue('needs-reply-24h'); setShowAiAnswering(!aiChipActive) }}
                aria-pressed={aiChipActive}
                title="Leads the AI Agent is answering right now. Customer replies shows any that still need the team."
                className={`${QUEUE_CHIP} order-3 sm:order-none sm:col-span-2 ${aiChipActive ? 'border-emerald-500 bg-emerald-500 text-black' : aiAnswering ? 'border-emerald-500/40 bg-emerald-500/5 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400' : QUEUE_CHIP_IDLE}`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 shrink-0 sm:h-3 sm:w-3" aria-hidden="true" />
                  <span className="truncate">AI answering<span className="hidden sm:inline"> · comes to you only if held</span></span>
                </span>
                <span className={QUEUE_COUNT}>{aiAnswering}</span>
              </button>
            ) : null}
          </div>

          {!deliveryFocus && needsReplyActive && currentHolds !== null && (
            <p className="text-xs text-muted-foreground tabular-nums" title="Counts each waiting customer thread once when its latest message is on hold. Includes loaded messages and comments for the selected Page in the last 24 hours.">
              <strong className="text-foreground">{currentHolds} held now</strong> · {needsReply24h} customer threads waiting · 24h
            </p>
          )}
          {!deliveryFocus && (jobChecks.length > 0 || jobCheckView) && (
            <button type="button" onClick={() => switchQueue('job-review', Boolean(query.trim()))}
              aria-pressed={jobCheckView}
              className={'flex w-full min-w-0 items-center justify-between rounded-lg border px-3 py-2 text-xs font-semibold ' +
                (jobCheckView ? QUEUE_CHIP_ON : QUEUE_CHIP_IDLE)}>
              <span className="flex min-w-0 items-center gap-1.5"><Info className="h-3.5 w-3.5" aria-hidden="true" />
                Job ad checks</span>
              <span className={QUEUE_COUNT}>{query.trim() ? matchingJobChecks.length + ' of ' : ''}{jobChecks.length}</span>
            </button>
          )}
          {!deliveryFocus && jobCheckView && <p className="text-xs leading-relaxed text-muted-foreground">
            These messages or public comments may be about work. Check the latest exchange before replying.
          </p>}
          {!deliveryFocus && !pageOnly && viewer?.canReviewMessenger ? (
            <MessengerReview active={active} onOpen={row => {
              // Never add a recovered conversation to the automatic draft/send
              // queue. The normal transcript, ownership and send checks remain.
              const current = all.find(item => item.key === row.key)
              const snapshot = current ?? fromMessenger({
                id: row.conversationId || 'psid:' + row.psid,
                pageId: row.pageId, pageName: row.pageName,
                customer: { id: row.psid, name: row.customerName ?? undefined },
                messageCount: row.messageCount, unreadCount: row.unreadCount,
                updatedTime: row.lastAt, snippet: row.preview,
                recruitment: row.recruitment, recruitmentAnswered: row.recruitmentAnswered,
                recruitmentCustomerReview: row.recruitmentCustomerReview,
                lastFromCustomer: row.cause !== 'capture' && row.cause !== 'handover',
                outsideWindow: Date.now() - Date.parse(row.incomingAt) >= NEEDS_REPLY_WINDOW_MS,
              })
              if (!isLeadVisible(snapshot)) return
              autoDraftAttempted.current.add(row.key)
              setDirectKey(privateRecruitmentWaiting(snapshot) ? row.key : null)
              selectedSnapshot.current = { ...snapshot, key: row.key }
              setSelectedKey(row.key)
              setMobilePane('conversation')
            }} />
          ) : null}
          {deliveryFocus ? (
            <div className="flex items-start justify-between gap-2 rounded-md border px-2.5 py-2 text-xs">
              <div role="status" className="min-w-0">
                <p className="font-medium">{deliveryFocus.orderCode ? `Messages for ${deliveryFocus.orderCode}` : 'Order messages'}</p>
                <p className="mt-0.5 text-muted-foreground">{{
                  linked: 'Linked conversation',
                  phone: deliveryFocus.threads.length === 1 ? 'Matched by phone number' : 'Matched by phone number. Select a conversation.',
                  name: 'Matched by name only. Check the customer before replying.',
                  none: 'No matching Messenger or WhatsApp conversation was found.',
                  unavailable: 'Could not look up messages for this order.',
                }[deliveryFocus.match]}</p>
              </div>
              <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={() => setDeliveryFocus(null)}>Show all</Button>
            </div>
          ) : null}
          {deliveryFocus && selected && (deliveryFocus.match === 'linked' || deliveryFocus.match === 'phone') ? (
            <OrderNumberFromChat deliveryId={deliveryFocus.orderId} code={deliveryFocus.orderCode} orderPhone={deliveryFocus.orderPhone ?? null} messages={messages} onSaved={(text) => toast({ title: text })} />
          ) : null}
          <div className="relative">
            <Search
              className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={query}
              onChange={(e) => { setDirectKey(null); setDeliveryFocus(null); setQuery(e.target.value) }}
              placeholder={jobCheckView ? 'Search job ad checks...' : jobView ? 'Search job comments...' : recruitmentView ? 'Search applicants or messages...' : 'Search name, message, product...'}
              className="h-10 pl-9 lg:h-9"
              aria-label={jobCheckView ? 'Search job ad checks' : jobView ? 'Search job comments' : recruitmentView ? 'Search recruitment chats' : 'Search leads'}
            />
          </div>

          {!deliveryFocus && needsReplyActive && query.trim() && matchingApplicants.length > 0 ? (
            <button type="button" onClick={() => switchQueue('recruitment')}
              className="text-left text-xs font-medium text-primary underline underline-offset-2">
              View {matchingApplicants.length} matching {matchingApplicants.length === 1 ? 'chat' : 'chats'} in Recruitment
            </button>
          ) : null}

          {!deliveryFocus && needsReplyActive && query.trim() && matchingJobComments.length > 0 ? (
            <button type="button" onClick={() => switchQueue('job-comments', true)}
              className="text-left text-xs font-medium text-primary underline underline-offset-2">
              View {matchingJobComments.length} matching {matchingJobComments.length === 1 ? 'comment' : 'comments'} in Job comments
            </button>
          ) : null}

          <div id="leads-filters" className={filtersOpen && !deliveryFocus ? 'flex max-h-[35dvh] min-w-0 flex-col gap-2 overflow-y-auto lg:max-h-none' : 'hidden'}>
          {lastEventAt !== null ? <p className="text-[11px] text-muted-foreground">
            Live update received <time dateTime={new Date(lastEventAt).toISOString()}>{new Date(lastEventAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
          </p> : null}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">Missing older messages?</span>
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { void syncFacebook() }} disabled={syncing}>{syncing ? 'Syncing Facebook…' : 'Sync Facebook'}</Button>
          </div>
          <Select value={page} onValueChange={setPage}>
            <SelectTrigger className="h-8 w-full min-w-0 text-xs" aria-label="Filter inbox by Facebook Page"><SelectValue className="min-w-0 flex-1 truncate text-left" style={{ display: 'block' }} /></SelectTrigger>
            <SelectContent><SelectItem value="all">All Pages & WhatsApp</SelectItem>
              {pages.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {!pageOnly && page !== 'all' ? <div className="rounded-md border border-border bg-muted/30 p-2 text-xs">
            <p className="text-muted-foreground">Includes Messenger, comments and WhatsApp linked to this Page. Other WhatsApp numbers stay under All Pages.</p>
            <Button type="button" variant="link" size="sm" className="mt-1 h-auto px-0 py-1 text-xs" onClick={() => { setPage('all'); setChannel('whatsapp') }}>All WhatsApp numbers</Button>
          </div> : null}

          {/* Channel filter replaces the old per-channel tabs: same reach, but
              the queue stays in one place. */}
          <div className={pageOnly ? 'hidden' : 'grid min-w-0 grid-cols-4 gap-1'}>
            {CHANNELS.map((c) => {
              const Icon = c.icon
              const on = channel === c.value
              return (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => setChannel(c.value)}
                  aria-pressed={on}
                  title={c.label}
                  className={`flex min-w-0 flex-1 items-center justify-center gap-1 rounded-md border px-1.5 py-1.5 text-xs transition-colors ${
                    on
                      ? 'border-border bg-muted text-foreground'
                      : 'border-transparent text-muted-foreground hover:bg-muted/60'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 truncate">{c.label}</span>
                </button>
              )
            })}
          </div>

          <div className={pageOnly ? 'hidden' : 'flex flex-wrap items-center gap-1.5'}>
            <button
              type="button"
              onClick={() => setLiveOnly((v) => !v)}
              aria-pressed={liveOnly}
              className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                liveOnly
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border text-muted-foreground hover:bg-muted'
              }`}
            >
              Live ads
            </button>
          </div>

          <div className="grid min-w-0 grid-cols-2 gap-2">
            <Select value={queueView} onValueChange={(v) => switchQueue(v as QueueView)}>
              <SelectTrigger className="col-span-2 h-8 w-full min-w-0 text-xs" aria-label="Filter queue">
                <SelectValue className="min-w-0 flex-1 truncate text-left" style={{ display: 'block' }} />
              </SelectTrigger>
              <SelectContent>
                {QUEUE_VIEWS.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {!pageOnly && products.length > 0 ? (
              <Select value={product} onValueChange={setProduct}>
                <SelectTrigger className={'h-8 w-full min-w-0 text-xs ' + (campaigns.length ? '' : 'col-span-2')} aria-label="Filter by product">
                  <SelectValue className="min-w-0 flex-1 truncate text-left" style={{ display: 'block' }} />
                </SelectTrigger>
                <SelectContent className="max-h-[320px]">
                  <SelectItem value="all">Any product</SelectItem>
                  {products.map((p) => (
                    <SelectItem key={p.key} value={p.key}>
                      {p.name} ({p.count})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}

            {!pageOnly && campaigns.length > 0 ? (
              <Select value={campaign} onValueChange={setCampaign}>
                <SelectTrigger className={'h-8 w-full min-w-0 text-xs ' + (products.length ? '' : 'col-span-2')} aria-label="Filter by campaign">
                  <SelectValue className="min-w-0 flex-1 truncate text-left" style={{ display: 'block' }} />
                </SelectTrigger>
                <SelectContent className="max-h-[320px]">
                  <SelectItem value="all">Any campaign</SelectItem>
                  {campaigns.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.active ? '● ' : ''}
                      {c.name} ({c.count})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
          </div>
        </div>

        {/* Partial outage: name what is missing rather than under-reporting. On a phone the
            full explanation ate five lines above the first lead, so it folds to one. */}
        {!jobView && (mData?.conversations?.length ?? 0) >= 200 ? (
          <details className="group hidden border-b px-4 py-1.5 text-xs text-muted-foreground sm:block">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden">
              <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Search covers loaded chats</span>
              <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <p className="pb-1 pl-5 pt-1.5 leading-relaxed text-pretty">The list includes recent chats, stars and a selection of older leads. Messenger review checks both Pages for unanswered requests over the last 30 days.</p>
          </details>
        ) : null}
        {throttled ? (
          <p className="border-b border-sky-500/20 bg-sky-500/10 px-4 py-2 text-xs leading-relaxed text-pretty">
            Facebook has limited an update request. Available conversations are still shown;
            some new activity may take longer to arrive.
          </p>
        ) : null}
        {queueView.startsWith('client-silent') && channel !== 'comment' && aiAgent.reattackOn ? (
          <p className="flex items-center gap-1.5 border-b border-emerald-500/20 bg-emerald-500/5 px-4 py-1.5 text-xs leading-relaxed text-muted-foreground text-pretty" title="Each row shows the AI's last re-attack, or when the next one is due. The chase stops the moment the client writes back or an order is booked.">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <span className="truncate">AI re-attacks quiet clients at 30 min, 3 h, 6 h, 1 day{aiAgent.reattacksToday ? ` · sent today: ${Object.entries(aiAgent.reattacksToday).map(([b, n]) => `${b} ${n}`).join(' · ')}` : ''}</span>
          </p>
        ) : null}

        <div data-lead-list className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {loading && !deliveryFocus ? (
            <p className="p-6 text-sm text-muted-foreground">Loading leads...</p>
          ) : deliveryFocus && rows.length === 0 ? null : rows.length === 0 ? (
            <p className="p-6 text-sm leading-relaxed text-muted-foreground text-pretty">
              {jobCheckView ? mError || wError || cError ? 'Some job chats could not load. Refresh to retry.'
                : query.trim() ? 'No job ad checks match this search.' : 'No job ad checks are waiting in the loaded chats.'
                : jobView ? cError ? 'Job comments could not load. Refresh to retry.' : query.trim() ? 'No loaded job comments match this search.' : 'No job comments on the selected Pages.'
                : recruitmentView ? mError || wError ? 'Some recruitment chats could not load. Refresh to retry.'
                  : query.trim() ? 'No waiting recruitment chats match this search.' : 'No private recruitment chats are waiting in the loaded conversations.'
                : errors.length ? 'Some conversations could not load. Refresh to retry.'
                : query.trim() ? `No loaded customer conversation matches "${query.trim()}"${queueView !== 'all' ? ' in this queue. Try All' : ''}. Try a name or phone number with or without spaces.`
                : queueView === 'starred' ? 'No starred conversations match this view.'
                : queueView === 'all' ? 'No conversations match this view.'
                : channel === 'comment' && queueView === 'needs-reply-24h' ? 'No customer comments from the last 24 hours need a reply here.'
                : channel === 'comment' && queueView === 'client-silent-24h' ? 'No comment you replied to in the last 24 hours is still waiting on the commenter.'
                : channel === 'comment' ? 'No comments match these filters.'
                : queueView === 'needs-reply-24h' && aiLive && showAiAnswering ? 'The AI Agent has nothing in hand right now.'
                : queueView === 'needs-reply-24h' && aiAnswering ? `The AI Agent is answering ${aiAnswering} lead${aiAnswering === 1 ? '' : 's'}. Customer replies shows any that still need the team.`
                : queueView === 'needs-reply-24h' ? 'No customer messages from the last 24 hours need a reply here.'
                : queueView === 'client-silent-24h' ? 'No unanswered sales follow-ups in the last 24 hours.'
                : queueView === 'unread' ? 'Nothing unread from the last 24 hours. Older unread conversations are in "All waiting · any age".'
                : 'No leads match these filters.'}
            </p>
          ) : (
            <ul>
              {rows.map((r, index) => {
                const Icon = CHANNEL_ICON[r.channel]
                const jobSource = !r.productId && /^apply now$/i.test(r.product?.trim() ?? '')
                const productLabel = jobSource ? (jobAdList(r) || !isClientThread(r) || !leadWaiting(r)
                  ? 'Job ad' : 'Job ad · check customer request') : r.product
                const active = r.key === selectedKey
                const jobLabel = jobAdList(r) === 'finished' ? 'Recruitment · finished'
                  : jobAdList(r) === 'job-review' ? 'Check job ad' : jobAdList(r) === 'recruitment' ? 'Recruitment · waiting'
                  : isClientThread(r) ? null : manualCustomerReview(r) ? 'Customer support' : leadWaiting(r) ? 'Recruitment · waiting'
                  : r.commentHidden ? 'Recruitment · hidden' : r.mark ? 'Recruitment · marked' : 'Recruitment · answered'
                return (
                  <li key={r.key}>
                    {index === rows.length - contextCount && (
                      <div id="customer-context-review" className="border-y border-border bg-muted/50 px-4 py-2 text-xs">
                        <h3 className="font-semibold text-foreground">Check context · {contextCount}</h3>
                        <p className="mt-0.5 text-muted-foreground">These job chats may include a customer request. Read the latest messages before replying.</p>
                      </div>
                    )}
                    <button
                      type="button"
                      aria-describedby={index >= rows.length - contextCount ? 'customer-context-review' : undefined}
                      onClick={() => { selectedSnapshot.current = originals.get(r.key) ?? r; setSelectedKey(r.key); setMobilePane('conversation') }}
                      aria-current={active ? 'true' : undefined}
                      className={`flex w-full items-start gap-3 border-b border-border px-4 py-3.5 text-left transition-colors active:bg-muted lg:py-3 ${
                        active ? 'bg-muted' : 'hover:bg-muted/60'
                      }`}
                    >
                      <span className="flex w-full min-w-0 items-center gap-3 lg:hidden">
                        <span className="relative flex size-10 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-sm font-semibold text-primary" aria-hidden="true">
                          {r.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?'}
                          <Icon className="absolute -bottom-1 -right-1 size-4 rounded bg-card" />
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex items-center gap-2">
                            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{r.name}</span>
                            {r.star && <Star className="size-3 shrink-0 fill-current text-primary" aria-label="Starred" />}
                            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{waitedFor(r.updatedAt, now)}</span>
                          </span>
                          <span className="truncate text-xs text-muted-foreground">{r.snippet || 'No message preview'}</span>
                          <span className="flex min-w-0 items-center gap-2 text-[10px]">
                            <span className="min-w-0 flex-1 truncate text-muted-foreground">{isClientThread(r) ? productLabel || r.source : r.source}</span>
                            <span className="max-w-[65%] truncate font-medium text-primary">
                              {jobLabel ?? (presence.byThread.get(r.key)?.length ? `${firstName(presence.byThread.get(r.key)![0].name)} viewing` : aiLive && aiAnswers(r) ? 'AI answering' : isWaitingOnUs(r) ? 'Needs reply' : r.mark ? THREAD_MARK_LABELS[r.mark.kind] : r.done || r.closingAck ? 'Done' : r.answeredByPhone ? 'Replied on phone' : isAwaitingCustomer(r) ? 'Awaiting client' : 'Open')}
                            </span>
                          </span>
                        </span>
                      </span>
                      <Icon
                        className="mt-1 hidden h-4 w-4 shrink-0 text-muted-foreground lg:block"
                        aria-hidden="true"
                      />
                      <span className="hidden min-w-0 flex-1 flex-col gap-1 lg:flex">
                        <span className="flex items-center gap-2">
                          <span className="block flex-1 truncate text-left text-base font-semibold lg:text-sm lg:font-medium">
                            {r.name}
                          </span>
                          {presence.byThread.get(r.key)?.length ? (
                            <Badge variant="outline" className="h-5 shrink-0 gap-1 border-amber-500/60 text-amber-600 dark:text-amber-400" title={`${presence.byThread.get(r.key)!.map((e) => e.name).join(', ')} ${presence.byThread.get(r.key)!.length > 1 ? 'have' : 'has'} this lead open right now`}>
                              <Users className="h-3 w-3" aria-hidden="true" />
                              {presence.byThread.get(r.key)!.map((e) => firstName(e.name)).join(', ')}
                            </Badge>
                          ) : null}
                          {r.star ? (
                            <Badge variant="outline" className="h-5 shrink-0 gap-1 border-amber-500/50 text-amber-500" title={`${r.star.note}\n\nStarred by ${r.star.starredByName ?? 'a teammate'} · ${new Date(r.star.starredAt).toLocaleString()}`}>
                              <Star className="h-3 w-3 fill-current" aria-hidden="true" />
                              {r.star.starredByName ? r.star.starredByName.split(' ')[0] : 'Starred'}
                            </Badge>
                          ) : null}
                          {(() => {
                            // AI first: the AI is answering this one, or it looked at this very
                            // message and left it to the team - say which, in the queue.
                            if (jobAdList(r)) return null
                            if (aiLive && aiAnswers(r)) return (
                              <Badge variant="outline" className="h-5 shrink-0 gap-1 border-emerald-500/50 text-emerald-600 dark:text-emerald-400" title="The AI Agent is answering this lead. Press Take over to reply yourself.">
                                <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                                AI answering
                              </Badge>
                            )
                            const held = isWaitingOnUs(r) ? aiAgent.heldFor(r.key, r.updatedAt) : null
                            return held ? (
                              <Badge variant="outline" className="h-5 max-w-[14rem] shrink-0 gap-1 border-sky-500/50 text-sky-600 dark:text-sky-400" title={`AI Agent held this reply · ${held.label}${held.detail ? `\n${held.detail}` : ''}`}>
                                <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                                <span className="truncate">AI held · {held.label}</span>
                              </Badge>
                            ) : null
                          })()}
                          {jobLabel ? (
                            <Badge variant={leadWaiting(r) ? 'default' : 'secondary'} className="h-5 shrink-0">{jobLabel}</Badge>
                          ) : isWaitingOnUs(r) ? (
                            <Badge variant="default" className="h-5 shrink-0 tabular-nums">
                              {queueView === 'needs-reply-24h' ? `Waiting ${waitedFor(r.updatedAt, now)}` : 'Waiting'}
                            </Badge>
                          ) : queueView.startsWith('client-silent') && isAwaitingCustomer(r) ? (
                            <>
                              {(() => {
                                const chip = aiAgent.reattackFor(r, now)
                                return chip ? (
                                  <Badge variant="outline" className={`h-5 max-w-[16rem] shrink-0 gap-1 tabular-nums ${chip.tone === 'sent' ? 'border-emerald-500/50 text-emerald-600 dark:text-emerald-400' : chip.tone === 'planned' ? 'border-amber-500/50 text-amber-600 dark:text-amber-400' : 'border-muted-foreground/40 text-muted-foreground'}`} title={chip.title}>
                                    <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                                    <span className="truncate">{chip.label}</span>
                                  </Badge>
                                ) : null
                              })()}
                              <Badge variant="outline" className="h-5 shrink-0 tabular-nums" title={r.answeredByPhone ? 'Your last reply was sent from the phone' : 'You replied last'}>
                                {`Silent ${waitedFor(r.updatedAt, now)}`}
                              </Badge>
                            </>
                          ) : r.mark ? (
                            <Badge variant="secondary" className="h-5 shrink-0 gap-1" title={`${THREAD_MARK_LABELS[r.mark.kind]} · marked ${new Date(r.mark.at).toLocaleString()}${r.mark.by ? ` by ${r.mark.by}` : ''}`}>
                              {r.mark.kind === 'confirmed' ? <PackageCheck className="h-3 w-3" aria-hidden="true" /> : r.mark.kind === 'not-interested' ? <UserX className="h-3 w-3" aria-hidden="true" /> : <CheckCheck className="h-3 w-3" aria-hidden="true" />}
                              {THREAD_MARK_LABELS[r.mark.kind]}
                            </Badge>
                          ) : r.closingAck ? (
                            <Badge variant="secondary" className="h-5 shrink-0 gap-1" title="The customer's last message only acknowledges your reply (ok / thanks / emoji), so nobody is waiting">
                              <ThumbsUp className="h-3 w-3" aria-hidden="true" />Closed by client
                            </Badge>
                          ) : r.done ? (
                            <Badge variant="secondary" className="h-5 shrink-0 gap-1" title={`Marked Done in Meta Business Suite · ${new Date(r.done.at).toLocaleString()}`}>
                              <CheckCheck className="h-3 w-3" aria-hidden="true" />Done
                            </Badge>
                          ) : r.answeredByPhone ? (
                            <Badge variant="secondary" className="h-5 shrink-0 gap-1" title="The phone (GREEN-API) saw an outgoing reply after the customer's last message">
                              <Smartphone className="h-3 w-3" aria-hidden="true" />Answered on phone
                            </Badge>
                          ) : null}
                        </span>

                        <span className="block truncate text-sm text-muted-foreground lg:text-xs">
                          {r.snippet || 'No message preview'}
                        </span>

                        <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                          <span className="truncate">{r.source}</span>
                          {r.channel === 'whatsapp' && r.unreadStateKnown !== true ? <span>Unread status unconfirmed</span> : null}
                          {r.product && isClientThread(r) ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate font-medium text-foreground">
                                {productLabel}
                              </span>
                            </>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Columns 2 and 3: the open lead. On a phone it takes the whole screen, over the app
          bar and footer, so the conversation gets every pixel; "Leads" brings the shell back. */}
      {selected ? (
        <div className={'flex min-h-0 min-w-0 flex-1 flex-col ' + (mobilePane === 'queue' ? 'hidden lg:flex' : 'fixed inset-0 z-50 bg-background pb-[env(safe-area-inset-bottom)] lg:static lg:inset-auto lg:z-auto lg:bg-transparent lg:pb-0')}>
          <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
            <Button variant="ghost" size="sm" className="-ml-1 h-9 gap-1 px-2 lg:hidden" onClick={() => { setDirectKey(null); setMobilePane('queue') }} aria-label="Back to leads">
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span className="text-sm">Leads</span>
            </Button>
            <span className="hidden min-w-0 flex-1 truncate text-xs text-muted-foreground lg:block">{selected.source}</span>
            <span className="flex-1 lg:hidden" />
            {aiLocked ? (
              // AI first: the AI has this one. Say so, name a teammate who is
              // only watching, and make answering it yourself a deliberate act -
              // the AI steps back the moment you do.
              <span role="status" aria-live="polite" className="flex min-w-0 shrink items-center gap-1.5 rounded-md border border-emerald-500/60 bg-emerald-500/10 px-2 py-1 text-xs text-emerald-700 dark:text-emerald-300">
                <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  AI Agent is answering this lead - it replies within a minute or hands it to you
                  {locked ? ` · ${firstName(presence.holder!.name)} is watching too` : ''}
                </span>
                <Button variant="outline" size="sm" className="h-6 shrink-0 px-2 text-xs" onClick={takeOverFromAi}>
                  Take over
                </Button>
              </span>
            ) : locked ? (
              // The lead belongs to someone else: say who, say whether they are
              // actually replying, and make taking it a deliberate act.
              <span role="status" aria-live="polite" className="flex min-w-0 shrink items-center gap-1.5 rounded-md border border-amber-500/60 bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">
                <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {presence.holder!.composing
                    ? `${firstName(presence.holder!.name)} is replying now`
                    : `${firstName(presence.holder!.name)} has this lead (since ${new Date(presence.holder!.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`}
                  {' '}- read only for you
                </span>
                <Button variant="outline" size="sm" className="h-6 shrink-0 px-2 text-xs" onClick={presence.takeOver}>
                  Take over
                </Button>
              </span>
            ) : othersHere.length ? (
              <span role="status" aria-live="polite" className="flex min-w-0 shrink items-center gap-1.5 rounded-md border border-emerald-500/60 bg-emerald-500/10 px-2 py-1 text-xs text-emerald-700 dark:text-emerald-300">
                <Users className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  You have this lead. {othersHere.map((e) => firstName(e.name)).join(', ')} {othersHere.length > 1 ? 'are' : 'is'} watching
                  {othersHere.some((e) => e.composing) ? ' and typing' : ''}
                </span>
              </span>
            ) : null}
            {shown && sorting?.success && !sortingError && !deliveryFocus && !locked && !aiLocked && (
              <SortLeadButton key={selected.key} row={selected} display={shown} saved={currentSort}
                latestId={selected.channel === 'comment' ? selected.nativeId : latestCustomerMessage?.id}
                disabled={sending || (selected.channel !== 'comment' && (tLoading || !!tError || !!transcriptData?.syncError))}
                onSave={sortTurn} />
            )}
            {allowOrder && <Button variant={mobilePane === 'order' ? 'secondary' : 'outline'} size="sm" onClick={() => setMobilePane((value) => value === 'order' ? 'conversation' : 'order')}>
              {mobilePane === 'order' ? 'Conversation' : 'Quick order'}
            </Button>}
          </div>
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <div className={'min-h-0 min-w-0 flex-1 ' + (allowOrder && mobilePane === 'order' ? 'hidden 2xl:flex' : 'flex')}>
              <LeadConversation key={selected.key} thread={selected} messages={messages} visible={conversationVisible}
                comment={selected.channel === 'comment' ? cData?.comments?.find((comment) => comment.id === selected.nativeId) : undefined}
                loading={Boolean(transcriptKey) && tLoading} rateLimited={Boolean(tData?.rateLimited)}
                error={tError?.message ?? transcriptData?.syncError ?? null} onRefresh={() => { void tMutate() }} updating={tv}
                draft={draft} draftOrigin={session.draftOrigin}
                readOnly={locked || aiLocked} readOnlyReason={aiLocked ? 'The AI Agent is answering this lead. Use "Take over" if you need to answer it yourself.' : locked ? `${firstName(presence.holder!.name)} has this lead open. Use "Take over" if you need to answer it.` : null}
                onDraftChange={(value) => { presence.setComposing(value.trim().length > 0); updateSession(selected.key, (state) => ({ ...state, draft: value, draftTouched: true, draftVersion: state.draftVersion + 1, draftOrigin: 'manual' })) }}
                onSend={send} sending={sending} sendError={sendErrors[selected.key] ?? null}
                attachment={session.attachment} mediaProductId={session.order.productId ?? selected.productId ?? null}
                onAttach={(attachment) => updateSession(selected.key, (state) => ({ ...state, attachment }))}
                onRemoveAttachment={() => updateSession(selected.key, (state) => ({ ...state, attachment: null }))}
              sendCreatesOrder={allowOrder && !session.orderOperation.created && !session.orderOperation.pair && (isOrderConfirmationMessage(draft) || containsExchangeTemplate(draft)) && session.order.contact1.replace(/\D/g, '').length > 0}
              sendUpdatesOrder={allowOrder ? orderUpdateLabels || null : null}
              quantityBlock={allowOrder ? quantityBlock : null}
              onDismissSendError={() => clearSendError(selected.key)} aiPending={assisting} aiError={assistError} aiNotice={assistNotice} aiSpecGap={assistSpecGap}
                onMark={(kind) => { void setMark(selected.key, kind) }}
                onStar={(note) => setStar(selected.key, note)}
                onCall={selected.channel === 'whatsapp' ? (outcome) => recordCall(selected.key, outcome) : undefined}
                onModerateComment={selected.channel === 'comment' ? (action) => moderateComment(selected, action) : undefined}
                aiHasRun={session.assisted}
                aiSends={{ ids: aiAgent.sentIds, onThread: aiAgent.sentOn(selected.key) }}
                aiBlockedReason={aiBlockedReason} readabilityNotice={readabilityNotice} onGreenContextChange={onGreenContextChange}
                onRegenerate={() => runAssist(selected, messages, true)} />
            </div>
            {allowOrder && <div className={'h-full min-h-0 shrink-0 ' + (mobilePane === 'order' ? 'flex w-full 2xl:w-[340px]' : 'hidden 2xl:flex 2xl:w-[340px]')}>
              <QuickOrderPanel thread={selected} draft={order} controller={orderController}
                messageText={draft} customerMessages={messages}
                readOnly={locked || aiLocked} readOnlyReason={aiLocked ? 'The AI Agent is answering this lead.' : locked ? `${firstName(presence.holder!.name)} has this lead open.` : null}
                onAmendmentsChange={setOrderUpdateLabels} onQuantityBlock={setQuantityBlock}
                operation={session.orderOperation}
                onOperationChange={updateOrderOperation}
                onChange={(next, field) => updateSession(selected.key, (state) => editOrderField(state, next, field))}
                salesTypeConfirmed={Boolean(session.orderTouched.salesType)}
                aiRegion={session.aiOrder?.region ?? null}
                addressReview={session.addressReview}
                aiPending={assisting} unmatched={unmatched} onPrefill={prefillOrder}
                onOrderCreated={(result) => updateSession(selected.key, (state) => orderReply(state, result))}
                // An existing order's receipt is appended, never overwriting what the agent already wrote.
                onInsertReceipt={(url) => updateSession(selected.key, (state) => state.draft.includes(url) ? state : {
                  ...state,
                  draft: state.draft.trim() ? `${state.draft.trim()}\n${url}` : `Here is your receipt: ${url}`,
                  draftTouched: true, draftVersion: state.draftVersion + 1, draftOrigin: 'order',
                })} />
            </div>}
          </div>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-8">
          <p className="max-w-[38ch] text-center text-sm leading-relaxed text-muted-foreground text-pretty">
            {jobView ? 'Choose a job comment to read the post and reply privately.'
              : recruitmentView ? 'Choose a private application to review the latest messages before replying.'
              : 'Pick a lead to read the conversation and raise an order. AI reply and order assistance is available when you choose it.'}
          </p>
        </div>
      )}
    </div>
  )
}
