'use client'

/**
 * The middle column: one conversation, whichever channel it arrived on.
 *
 * AI assistance is an explicit action. The agent reviews the suggested draft
 * and presses Send; edits made while assistance runs always take precedence.
 */

import { useEffect, useRef, useState } from 'react'
import useSWR from 'swr'
import { whatsappReplyUnavailable } from '@/lib/inbox/whatsapp-identity'
import { matchProductName } from '@/lib/inbox/name-match'
import { priceFor, setSize, type QuickOrderProduct } from '@/lib/orders/quick-order'
import { readInbox } from './inbox-session'
import { LeadAttachment } from './lead-attachment'
import { StarDialog } from './star-dialog'
import { CallButton, callSummary } from './call-button'
import type { CallOutcome } from '@/lib/inbox/call-list'
import { MediaPicker, type ComposerAttachment } from './media-picker'
import { SpecGapActions } from './spec-gap-actions'
import { isAiMessage, type AiSendSignal } from '@/hooks/use-ai-agent-inbox'
import type { SpecGap } from '@/lib/inbox/product-facts'
import type { CommentItem } from './comments-channel'
import { format, formatDistanceToNowStrict } from 'date-fns'
import {
  AlertTriangle,
  CheckCheck,
  ChevronDown,
  ExternalLink,
  History,
  Loader2,
  PackageCheck,
  ThumbsUp,
  UserX,
  Smartphone,
  Megaphone,
  MessageCircle,
  MessageSquare,
  Phone,
  RefreshCw,
  Send,
  Sparkles,
  X,
  MoreHorizontal,
  Star,
  EyeOff,
  Eye,
  Trash2,
  Ban,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { THREAD_MARK_DESCRIPTIONS, THREAD_MARK_KINDS, THREAD_MARK_LABELS, type ThreadMarkKind } from '@/lib/inbox/thread-marks'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'

export type CommentModeration = 'hide' | 'unhide' | 'delete' | 'block'
import type { LeadMessage } from '@/lib/inbox/lead-actions'
import { isClientThread, type UnifiedChannel, type UnifiedThread } from '@/lib/inbox/unified'
import { DraftReadinessWatch } from './draft-readiness-watch'
import type { DraftContextStatus } from './draft-readiness-client'

const CHANNEL_ICON: Record<UnifiedChannel, typeof Phone> = {
  messenger: MessageCircle,
  whatsapp: Phone,
  comment: MessageSquare,
}

const CHANNEL_LABEL: Record<UnifiedChannel, string> = {
  messenger: 'Messenger',
  whatsapp: 'WhatsApp',
  comment: 'Comment',
}

/** "Rs 475" or "Rs 475 (Set of 3)" for the ad's linked product, from the live catalogue. */
export function adPriceLabel(productName: string | null | undefined, catalogue: QuickOrderProduct[] | undefined): string | null {
  if (!productName || !catalogue?.length) return null
  const product = matchProductName(productName, catalogue)
  if (!product) return null
  const pack = setSize(product)
  const amount = priceFor(product, pack || 1)
  if (!(amount > 0)) return null
  return `Rs ${amount.toLocaleString('en-GB')}${pack > 1 ? ` (Set of ${pack})` : ''}${product.is_b1g1 ? ' · Buy 1 Get 1' : ''}`
}

/** "Clicked ad" when the click is recent, "Earlier ad" once it is days old or undated. */
function adLabel(clickedAt: string | null | undefined): string {
  const at = clickedAt ? Date.parse(clickedAt) : NaN
  return Number.isFinite(at) && Date.now() - at < 2 * 86_400_000 ? 'Clicked ad' : 'Earlier ad'
}

function clickedWhen(iso: string): string {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return ''
  const days = Math.floor((Date.now() - at) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 30) return `${days} days ago`
  return format(new Date(at), 'd MMM')
}

/**
 * The ads this customer clicked before the current one, with the product each
 * sold - a returning customer's past, so nobody re-pitches the Phone Holder
 * they bought in September when they clicked the Juicer today.
 */
function AdHistoryLine({ history, currentAdId }: { history: UnifiedThread['adHistory']; currentAdId: string | null }) {
  const earlier = (history ?? []).filter((h) => h.adId !== currentAdId)
  if (!earlier.length) return null
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title="Ads clicked before the current one">
      <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">
        Before: {earlier.slice(0, 3).map((h, i) => (
          <span key={h.adId}>
            {i > 0 ? ' · ' : ''}
            {h.product ?? h.adName ?? 'ad'} <span className="opacity-70">({clickedWhen(h.clickedAt)})</span>
          </span>
        ))}
        {earlier.length > 3 ? ` · +${earlier.length - 3} more` : ''}
      </span>
    </p>
  )
}

/** Display only: sending permissions and message tags stay server-side. */
export function messengerReplyWindow(messages: Pick<LeadMessage, 'createdAt' | 'fromBusiness'>[], now: number): 'open' | 'closed' | 'unverified' {
  let latestIncoming: number | null = null
  for (const message of messages) {
    if (message.fromBusiness || !message.createdAt) continue
    const at = Date.parse(message.createdAt)
    if (Number.isFinite(at) && (latestIncoming === null || at > latestIncoming)) latestIncoming = at
  }
  return latestIncoming === null ? 'unverified' : now - latestIncoming >= 24 * 60 * 60 * 1000 ? 'closed' : 'open'
}

function MarkIcon({ kind, className }: { kind: ThreadMarkKind; className?: string }) {
  const Icon = kind === 'confirmed' ? PackageCheck : kind === 'not-interested' ? UserX : CheckCheck
  return <Icon className={className} aria-hidden="true" />
}

const URL_PATTERN = /(https?:\/\/[^\s<>"']+)/g

/** Shared pins arrive as a maps link; make any URL in a bubble tappable. */
function linkify(text: string) {
  const parts = text.split(URL_PATTERN)
  if (parts.length === 1) return text
  return parts.map((part, index) =>
    index % 2 === 1
      ? <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 break-all">{part.startsWith('https://maps.google.com/') ? 'Open in Google Maps' : part}</a>
      : part,
  )
}

export function LeadConversation({
  thread,
  messages,
  loading,
  rateLimited,
  draft,
  readOnly = false,
  readOnlyReason = null,
  onDraftChange,
  onSend,
  sending,
  sendError,
  onDismissSendError,
  aiPending,
  aiError,
  aiNotice = null,
  aiSpecGap = null,
  aiHasRun,
  onRegenerate,
  error,
  onRefresh,
  updating,
  onMark,
  onStar,
  onCall,
  onModerateComment,
  draftOrigin,
  comment,
  visible,
  aiBlockedReason,
  readabilityNotice = null,
  onGreenContextChange,
  sendCreatesOrder,
  sendUpdatesOrder,
  quantityBlock,
  attachment,
  onAttach,
  onRemoveAttachment,
  mediaProductId,
  aiSends,
}: {
  thread: UnifiedThread
  /** Staged photo/video that goes out with the draft as its caption. */
  attachment?: ComposerAttachment | null
  onAttach?: (attachment: ComposerAttachment) => void
  onRemoveAttachment?: () => void
  /** Product the picker opens on: the Quick order product, else the ad's. */
  mediaProductId?: string | null
  /** The draft is an order confirmation, so Send will record the Quick Order first. */
  sendCreatesOrder?: boolean
  /** What this send changes on an order that already exists, e.g. "Delivery date, Locality". */
  sendUpdatesOrder?: string | null
  quantityBlock?: string | null
  messages: (LeadMessage & { status?: string | null; receiptOnly?: boolean; fromCopy?: boolean })[]
  loading: boolean
  rateLimited: boolean
  draft: string
  /** Another agent holds this lead: read the conversation, do not answer it. */
  readOnly?: boolean
  readOnlyReason?: string | null
  onDraftChange: (v: string) => void
  onSend: () => void
  sending: boolean
  sendError?: string | null
  onDismissSendError?: () => void
  aiPending: boolean
  aiError: string | null
  aiNotice?: string | null
  /** The customer asked a specification nothing on file answers; offers to put it on file and redraft. */
  aiSpecGap?: SpecGap | null
  aiHasRun: boolean
  onRegenerate: () => void
  error: string | null
  onRefresh: () => void
  updating: boolean
  /** Sets or clears the agent's outcome on this chat. Absent for read-only hosts. */
  onMark?: (kind: ThreadMarkKind | null) => void
  /** null removes the star; a string is the mandatory explanation. Resolves true when saved. */
  onStar?: (note: string | null) => Promise<boolean>
  /** WhatsApp only: logs how a phone call to this lead went (null clears it). */
  onCall?: (outcome: CallOutcome | null) => Promise<void> | void
  /** Hide, delete or ban on a comment thread. Absent for read-only hosts. */
  onModerateComment?: (action: CommentModeration) => Promise<void> | void
  draftOrigin: 'manual' | 'ai' | 'order'
  comment?: CommentItem
  visible: boolean
  aiBlockedReason?: string | null
  /** Present only when the block is one the agent may waive (photos they have looked at). */
  /** What the AI could not read in this thread. Shown beside the finished draft; never blocks it. */
  readabilityNotice?: string | null
  onGreenContextChange?: (value: DraftContextStatus | null) => void
  /** Messages the AI Agent sent: labels its bubbles and says so above the box when it spoke last. */
  aiSends?: { ids: Set<string>; onThread: AiSendSignal[] }
}) {
  const endRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const nearBottom = useRef(true)
  const previousThread = useRef(thread.key)
  const [newMessages, setNewMessages] = useState(false)
  const [confirmModeration, setConfirmModeration] = useState<'delete' | 'block' | null>(null)
  const [moderating, setModerating] = useState(false)
  const [starOpen, setStarOpen] = useState(false)
  const lastMessageId = messages.at(-1)?.id
  const lastCommentReplyId = comment?.replies.at(-1)?.id
  // The newest bubble is the AI's: the thread is answered, the agent only reviews.
  const newestMessage = messages.findLast((m) => m.reaction === null || m.reaction === undefined)
  const aiRepliedLast = aiSends && newestMessage && isAiMessage(newestMessage, aiSends.ids, aiSends.onThread) ? newestMessage : null
  const previousActivity = useRef<string | undefined>(undefined)

  // Land on the newest message, which is what the agent needs to answer.
  useEffect(() => {
    if (!visible) return
    const changed = previousThread.current !== thread.key
    const activity = lastMessageId ?? lastCommentReplyId
    const newActivity = activity !== previousActivity.current
    previousThread.current = thread.key
    previousActivity.current = activity
    if (changed || nearBottom.current) {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
      nearBottom.current = true
      setNewMessages(false)
    } else if (newActivity) setNewMessages(true)
  }, [thread.key, messages.length, lastMessageId, lastCommentReplyId, visible])

  // The post behind the "Earlier ad" line, so the agent can open what the
  // customer actually saw. Same key as the media picker's "Share the ad's
  // post" tab, so one request serves both.
  const { data: adPost } = useSWR<{ post: { permalinkUrl: string } | null }>(
    isClientThread(thread) && thread.adId && thread.productSource !== 'comment' ? `/api/inbox/media?adId=${encodeURIComponent(thread.adId)}` : null,
    readInbox,
    { revalidateOnFocus: false },
  )
  const postUrl = thread.productSource === 'comment'
    ? comment?.permalink || comment?.postPermalink || null
    : adPost?.post?.permalinkUrl ?? null
  // The same catalogue the Quick Order and media picker read: the ad's product is shown with its price.
  const sales = isClientThread(thread)
  const { data: catalogue } = useSWR<{ products?: QuickOrderProduct[] }>(thread.product && sales ? '/api/extension' : null, readInbox, { revalidateOnFocus: false })
  const adPrice = adPriceLabel(thread.product, catalogue?.products)

  const Icon = CHANNEL_ICON[thread.channel]
  const isComment = thread.channel === 'comment'
  // A lead held by another agent is read-only for exactly the same reason a
  // closed WhatsApp window is: the reply must not go out from here. Reusing the
  // one path means every send control is already covered by it.
  const replyUnavailable = readOnly && readOnlyReason
    ? readOnlyReason
    : quantityBlock || (thread.channel === 'whatsapp'
      ? whatsappReplyUnavailable({ waId: thread.recipientId ?? '', phoneNumberId: thread.phoneNumberId, canSend: thread.canSend }) : null)
  const replyWindow = thread.channel === 'messenger' ? messengerReplyWindow(messages, Date.now()) : thread.outsideWindow ? 'closed' : 'open'

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <h2 className="truncate font-semibold">{thread.name}</h2>
          </div>
          <p className="truncate text-xs text-muted-foreground">
            {CHANNEL_LABEL[thread.channel]} · {thread.source}
            {thread.channel === 'messenger' && messages.length > 0 ? (
              <span className="tabular-nums"> · {messages.length} messages loaded</span>
            ) : thread.channel !== 'messenger' && thread.messageCount > 1 ? (
              <span className="tabular-nums"> · {thread.messageCount} messages</span>
            ) : null}
          </p>
          {thread.product && sales ? (
            <p className="flex min-w-0 items-center text-xs text-primary">
              {postUrl ? (
                <a
                  href={postUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-w-0 items-center gap-1.5 rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title={`${thread.adName ? thread.adName + ' · ' : ''}Open the ${thread.productSource === 'comment' ? 'post' : 'ad post'} on Facebook`}
                >
                  {thread.productSource === 'comment' ? (
                    <MessageSquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Megaphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">
                    {thread.productSource === 'comment' ? 'Commented on' : adLabel(thread.adClickedAt)}: {thread.product}{adPrice ? <span className="text-foreground/80"> · {adPrice}</span> : null}{thread.productSource !== 'comment' && thread.adClickedAt ? <span className="text-primary/70"> · {clickedWhen(thread.adClickedAt)}</span> : null}
                  </span>
                  <ExternalLink className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                  <span className="sr-only">(opens on Facebook in a new tab)</span>
                </a>
              ) : (
                <span className="flex min-w-0 items-center gap-1.5" title={thread.adName ?? undefined}>
                  {thread.productSource === 'comment' ? (
                    <MessageSquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Megaphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate" title={thread.productSource === 'comment' ? undefined : 'Historical ad attribution. Check the latest request and photos before choosing an order product.'}>
                    {thread.productSource === 'comment' ? 'Commented on' : adLabel(thread.adClickedAt)}: {thread.product}{adPrice ? <span className="text-foreground/80"> · {adPrice}</span> : null}{thread.productSource !== 'comment' && thread.adClickedAt ? <span className="text-primary/70"> · {clickedWhen(thread.adClickedAt)}</span> : null}
                  </span>
                </span>
              )}
            </p>
          ) : null}
          {sales && <AdHistoryLine history={thread.adHistory} currentAdId={thread.adId} />}
          {thread.call ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{callSummary(thread.call)}{thread.call.note ? ` · ${thread.call.note}` : ''}</span>
            </p>
          ) : null}
          {thread.mark ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <MarkIcon kind={thread.mark.kind} className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{THREAD_MARK_LABELS[thread.mark.kind]} · {format(new Date(thread.mark.at), 'd MMM HH:mm')}{thread.mark.by ? ` by ${thread.mark.by}` : ''} · reopens if the customer writes again</span>
            </p>
          ) : thread.closingAck ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ThumbsUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Closed by the client: their last message only acknowledges your reply</span>
            </p>
          ) : thread.done ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CheckCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Marked Done in Meta Business Suite · {format(new Date(thread.done.at), 'd MMM HH:mm')} · reopens if the customer writes again</span>
            </p>
          ) : thread.answeredByPhone ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Smartphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Last reply was sent from the phone (seen by GREEN-API), not through this inbox</span>
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {replyWindow !== 'open' ? (
            <Badge variant="outline" title={thread.channel === 'messenger' ? 'Based on loaded messages from the customer' : undefined} className="shrink-0 gap-1.5 border-amber-500/40 text-amber-500">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              {replyWindow === 'unverified' ? 'Reply window unverified' : '24h window closed'}
            </Badge>
          ) : null}
          {onCall && thread.channel === 'whatsapp' && thread.recipientId ? (
            <CallButton threadKey={thread.key} waId={thread.recipientId} call={thread.call} onOutcome={onCall} />
          ) : null}
          {onStar ? (
            <Button
              size="sm"
              variant="outline"
              className={`h-7 gap-1.5 text-xs ${thread.star ? 'border-amber-500/50 text-amber-500 hover:text-amber-500' : ''}`}
              onClick={() => setStarOpen(true)}
              title={thread.star ? `Starred by ${thread.star.starredByName ?? 'a teammate'}: ${thread.star.note}` : 'Flag this conversation for the team with an explanation'}
            >
              <Star className={`h-3.5 w-3.5 ${thread.star ? 'fill-current' : ''}`} aria-hidden="true" />
              {thread.star ? 'Starred' : 'Star'}
            </Button>
          ) : null}
          {onMark ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant={thread.mark ? 'secondary' : 'outline'} className="h-7 gap-1.5 text-xs">
                  {thread.mark ? <MarkIcon kind={thread.mark.kind} className="h-3.5 w-3.5" /> : null}
                  {thread.mark ? THREAD_MARK_LABELS[thread.mark.kind] : 'Mark as'}
                  <ChevronDown className="h-3 w-3 opacity-60" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel className="text-xs text-muted-foreground">{isComment ? 'Takes this comment out of Needs reply until they comment again' : 'Takes this chat out of Needs reply until the customer writes again'}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {THREAD_MARK_KINDS.map((kind) => (
                  <DropdownMenuItem key={kind} onSelect={() => onMark(kind)} className="flex-col items-start gap-0.5" aria-checked={thread.mark?.kind === kind} role="menuitemradio">
                    <span className="flex items-center gap-2 text-sm"><MarkIcon kind={kind} className="h-3.5 w-3.5" />{THREAD_MARK_LABELS[kind]}{thread.mark?.kind === kind ? <span className="text-xs text-muted-foreground">· current</span> : null}</span>
                    <span className="text-xs text-muted-foreground">{THREAD_MARK_DESCRIPTIONS[kind]}</span>
                  </DropdownMenuItem>
                ))}
                {thread.mark ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => onMark(null)}>Remove mark</DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {isComment && onModerateComment ? (
            <>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" className="h-7 w-7 p-0" aria-label="Comment actions" disabled={moderating}>
                    <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuLabel className="text-xs text-muted-foreground">Moderate on Facebook</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {comment?.hidden ? (
                    <DropdownMenuItem onSelect={() => { setModerating(true); void Promise.resolve(onModerateComment('unhide')).finally(() => setModerating(false)) }} className="gap-2">
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />Unhide comment
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem onSelect={() => { setModerating(true); void Promise.resolve(onModerateComment('hide')).finally(() => setModerating(false)) }} className="flex-col items-start gap-0.5">
                      <span className="flex items-center gap-2"><EyeOff className="h-3.5 w-3.5" aria-hidden="true" />Hide comment</span>
                      <span className="text-xs text-muted-foreground">Only they and their friends still see it</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => setConfirmModeration('delete')} className="flex-col items-start gap-0.5">
                    <span className="flex items-center gap-2"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Delete comment</span>
                    <span className="text-xs text-muted-foreground">Removed from the post for everyone</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setConfirmModeration('block')} className="flex-col items-start gap-0.5 text-destructive focus:text-destructive">
                    <span className="flex items-center gap-2"><Ban className="h-3.5 w-3.5" aria-hidden="true" />Ban {thread.name} from the Page</span>
                    <span className="text-xs text-muted-foreground">Hides all their comments; they can no longer comment or message the Page</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <AlertDialog open={confirmModeration !== null} onOpenChange={(open) => { if (!open) setConfirmModeration(null) }}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{confirmModeration === 'block' ? `Ban ${thread.name} from ${thread.source}?` : 'Delete this comment?'}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {confirmModeration === 'block'
                        ? 'All their comments on the Page are hidden and they can no longer comment on posts or message the Page. This is the same as "Ban from Page" in Business Suite and can be undone there.'
                        : 'The comment is removed from the post on Facebook for everyone. This cannot be undone.'}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={moderating}>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={moderating}
                      className={confirmModeration === 'block' ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : undefined}
                      onClick={(event) => {
                        event.preventDefault()
                        const action = confirmModeration
                        if (!action) return
                        setModerating(true)
                        void Promise.resolve(onModerateComment(action)).finally(() => { setModerating(false); setConfirmModeration(null) })
                      }}
                    >
                      {moderating ? 'Working...' : confirmModeration === 'block' ? 'Ban from Page' : 'Delete comment'}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          ) : null}
        </div>
      </header>

      {onStar ? (
        <StarDialog
          open={starOpen}
          onOpenChange={setStarOpen}
          existing={thread.star ?? null}
          customerName={thread.name}
          onSave={onStar}
        />
      ) : null}

      {error ? <div role="status" className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs"><span className="flex-1">{error} Loaded history has been kept.</span><Button size="sm" variant="ghost" onClick={onRefresh}>Retry</Button></div> : null}
      <div ref={scrollRef} onScroll={(event) => { const el = event.currentTarget; nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 96; if (nearBottom.current) setNewMessages(false) }} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        {isComment ? (
          // A comment has no thread to load: show the comment itself so the
          // agent is answering something visible, not an empty pane.
          <div className="mx-auto w-full max-w-[900px]">
            {comment?.postMessage ? <div className="mb-3 rounded-lg border p-3 text-xs"><p className="mb-1 font-medium">Post context</p><p className="whitespace-pre-wrap text-muted-foreground">{comment.postMessage}</p></div> : null}
            {comment?.permalink || comment?.postPermalink ? <a href={comment.permalink || comment.postPermalink} target="_blank" rel="noopener noreferrer" className="mb-3 inline-block text-xs underline">Open on Facebook</a> : null}
            <div className="rounded-xl bg-muted p-4">
              <p className="whitespace-pre-wrap break-words text-pretty text-sm leading-relaxed">{thread.snippet}</p>
              <p className="mt-2 text-[11px] text-muted-foreground">
                {comment?.createdTime || thread.updatedAt ? format(new Date(comment?.createdTime || thread.updatedAt!), 'd MMM HH:mm') : ''}
              </p>
            </div>
            {comment?.replies.map((reply) => <div key={reply.id} className={'mt-3 max-w-[90%] rounded-xl p-3 text-sm ' + (reply.fromPage ? 'ml-auto bg-primary text-primary-foreground' : 'bg-muted')}><p className="mb-1 text-[11px] opacity-70">{reply.from?.name || (reply.fromPage ? thread.source : 'Facebook user')}</p><p className="whitespace-pre-wrap break-words">{reply.message}</p></div>)}
            {/* Meta withholds the author on public comments until Page Public
                Content Access is approved. Say so, rather than showing a
                nameless row that looks like a bug. */}
            {thread.name === 'Facebook user' ? (
              <p className="mt-3 text-xs leading-relaxed text-muted-foreground text-pretty">
                Facebook does not release commenter names to this app, so this person shows as
                &quot;Facebook user&quot;. Replying still works normally.
              </p>
            ) : null}
          </div>
        ) : loading && messages.length === 0 ? (
          <div className="mx-auto flex w-full max-w-[900px] flex-col gap-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-2/3" />
            ))}
          </div>
        ) : rateLimited && messages.length === 0 ? (
          // A throttle is transient and says nothing about the token. Never
          // suggest regenerating it - that swaps a permanent token for one
          // that expires in about two hours.
          <div className="mx-auto max-w-[900px] rounded-lg border border-blue-500/30 bg-blue-500/10 p-4">
            <p className="text-sm font-medium">History not available right now</p>
            <p className="mt-1 text-sm text-muted-foreground text-pretty">
              Facebook has limited a history request. Please retry after a short wait.
            </p>
          </div>
        ) : messages.length === 0 ? (
          // An empty transcript after a successful fetch is usually a sync that has not caught up yet (a
          // conversation opened from an order row, or Facebook history still being pulled) - say so and
          // give a way to try again instead of a dead end.
          <div className="mx-auto max-w-[900px] rounded-lg border border-border bg-muted/30 p-4" role="status">
            <p className="text-sm font-medium">No messages loaded for this conversation yet</p>
            <p className="mt-1 text-sm text-muted-foreground text-pretty">
              The conversation exists but its history has not come through. This happens when it is opened straight from an order or while Facebook is still syncing. Reload to fetch it again.
            </p>
            <Button size="sm" variant="outline" className="mt-3" onClick={onRefresh}>Reload history</Button>
          </div>
        ) : (
          <ul className="mx-auto flex w-full max-w-[900px] flex-col gap-3">
            {messages.map((m) => m.reaction !== null && m.reaction !== undefined ? (
              // A reaction answers an earlier message, it is not a message of its
              // own - so it gets a quiet line rather than a full bubble.
              <li key={m.id} className={`flex ${m.fromBusiness ? 'justify-end' : 'justify-start'}`}>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {m.reaction.trim() ? (
                    <>
                      <span aria-hidden className="text-base leading-none">{m.reaction}</span>
                      <span>Reacted to the previous message</span>
                      <span className="sr-only">{`Reacted with ${m.reaction}`}</span>
                    </>
                  ) : (
                    <span>Removed their reaction</span>
                  )}
                  <span className="opacity-60 tabular-nums">
                    {m.createdAt ? format(new Date(m.createdAt), 'd MMM HH:mm') : ''}
                  </span>
                </span>
              </li>
            ) : (
              <li key={m.id} className={`flex ${m.fromBusiness ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`flex max-w-[75%] flex-col gap-1 rounded-xl px-4 py-2.5 lg:max-w-[62ch] ${
                    m.fromBusiness ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground'
                  }`}
                >
                  {m.text.trim() ? <p className="whitespace-pre-wrap break-words text-pretty text-sm leading-relaxed">{linkify(m.text)}</p> : !m.attachments.length ? <p className="text-xs italic opacity-70">{m.receiptOnly ? 'Delivery status only · message content is unavailable.' : m.deleted ? 'The customer deleted this message.' : m.unavailable ? 'Unavailable from WhatsApp · a view-once message, or content Meta did not deliver.' : 'Message content is unavailable.'}</p> : null}
                  {m.attachments.map((attachment, index) => <LeadAttachment key={`${m.id}:${index}:${attachment.url}`} {...attachment} />)}
                  <span className="text-[11px] opacity-60 tabular-nums">
                    {aiSends && isAiMessage(m, aiSends.ids, aiSends.onThread) ? <span className="mr-1 inline-flex items-center gap-0.5 font-medium not-italic"><Sparkles className="h-3 w-3" aria-hidden="true" />AI Agent ·</span> : null}
                    {m.createdAt ? format(new Date(m.createdAt), 'd MMM HH:mm') : ''}
                    {m.edited ? ' · edited by the customer' : ''}
                    {m.fromBusiness && m.status ? ` · ${m.status}` : ''}
                    {m.fromCopy ? ' · from WhatsApp history' : ''}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {thread.channel === 'whatsapp' && thread.phoneNumberId && thread.recipientId && onGreenContextChange && <DraftReadinessWatch
          key={`${thread.phoneNumberId}:${thread.recipientId}`} scope={{ phoneNumberId: thread.phoneNumberId, waId: thread.recipientId }}
          visible={visible} onContextChange={onGreenContextChange} />}
        <div ref={endRef} />
      </div>

      {newMessages ? <button className="shrink-0 bg-primary/10 px-4 py-2 text-xs font-medium text-primary" onClick={() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; nearBottom.current = true; setNewMessages(false) }}>New messages · jump to latest</button> : null}

      <div className="flex shrink-0 flex-col gap-2 border-t border-border p-3">
        {sendError ? (
          <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
            <div className="flex items-start justify-between gap-3">
              <p className="font-medium">Send needs attention</p>
              {onDismissSendError ? <Button type="button" variant="ghost" size="sm" onClick={onDismissSendError} className="h-auto shrink-0 px-2 py-0.5 text-xs" aria-label="Dismiss send notice">Dismiss</Button> : null}
            </div>
            <p className="mt-1 break-words">{sendError}</p>
            <p className="mt-1 text-xs text-muted-foreground">Your draft is kept. Check the conversation before sending again.</p>
          </div>
        ) : null}
        {aiBlockedReason ? (
          <p role="status" className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-xs">{aiBlockedReason}</p>
        ) : null}
        {aiRepliedLast ? (
          <p role="status" className="flex items-center gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/5 p-2 text-xs text-sky-700 dark:text-sky-300">
            <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>The AI Agent replied {aiRepliedLast.createdAt ? formatDistanceToNowStrict(new Date(aiRepliedLast.createdAt), { addSuffix: true }) : 'just now'} - the customer has not written since. Nothing to add unless you see a mistake.</span>
          </p>
        ) : null}
        {/* The draft is already written; this only says what the AI could not
            read, so the agent checks it before sending. It never blocks. */}
        {readabilityNotice ? (
          <p role="status" className="flex items-start gap-1.5 rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
            <Eye className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{readabilityNotice}</span>
          </p>
        ) : null}
        {replyUnavailable ? <p role="status" className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-xs">{replyUnavailable}</p> : null}
        {/* Phone: status line above, buttons on their own row with room to breathe.
            Desktop: side by side as before. */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {aiPending ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                Drafting a reply...
              </>
            ) : aiError ? (
              <span className="text-amber-500">{aiError}</span>
            ) : draft && draftOrigin === 'ai' ? (
              <>
                <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                AI draft — edit before sending
                {aiNotice ? <span className="text-amber-500"> · {aiNotice}</span> : null}
              </>
            ) : (
              updating ? 'Checking for new messages…' : 'Write a reply'
            )}
          </p>
          <div className="flex items-center gap-1.5 sm:shrink-0">
            {!isComment && onAttach ? (
              <MediaPicker
                productId={sales ? mediaProductId ?? thread.productId ?? null : null}
                adId={sales ? thread.adId ?? null : null}
                disabled={sending || Boolean(replyUnavailable) || Boolean(attachment)}
                onAttach={onAttach}
                onInsertLink={(url) => onDraftChange(draft.trim() ? `${draft.trimEnd()}\n${url}` : url)}
              />
            ) : null}
            {sales && <Button
              variant="outline"
              size="sm"
              onClick={onRegenerate}
              disabled={aiPending || Boolean(aiBlockedReason)}
              aria-label={aiHasRun ? 'Redraft reply and order with AI' : 'Draft reply and order with AI'}
              title="Suggest a reply and fill untouched order fields. Nothing is sent or ordered automatically."
              className="h-9 flex-1 gap-1.5 text-xs sm:h-7 sm:flex-none"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${aiPending ? 'animate-spin' : ''}`} aria-hidden="true" />
              {aiPending ? 'Working…' : aiError ? 'Retry AI assistance' : aiHasRun ? 'Redraft with AI' : 'Draft with AI'}
            </Button>}
          </div>
        </div>

        {sales && aiSpecGap && !aiPending && !readOnly ? <SpecGapActions key={`${aiSpecGap.productId}:${aiSpecGap.topic}`} gap={aiSpecGap} onResolved={onRegenerate} /> : null}

        {attachment ? (
          <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 p-1.5 pr-2">
            {attachment.kind === 'image' ? (
              <img src={attachment.url} alt="" className="h-12 w-12 shrink-0 rounded object-cover" />
            ) : (
              <video src={attachment.url} muted playsInline preload="metadata" className="h-12 w-12 shrink-0 rounded bg-black object-cover" />
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium">{attachment.kind === 'image' ? 'Photo' : 'Video'} · {attachment.label}</p>
              <p className="text-xs text-muted-foreground">{thread.channel === 'messenger' ? 'Sent first, then your text as a message' : 'Your text is sent as the caption'}</p>
            </div>
            <Button variant="ghost" size="sm" onClick={onRemoveAttachment} disabled={sending} className="h-7 px-2 text-xs" aria-label="Remove the attachment">
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
        ) : null}

        <Textarea
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends, Shift+Enter newlines. isComposing (and the 229
            // keyCode Safari reports) guard IME confirmation.
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              if (!replyUnavailable) onSend()
            }
          }}
          placeholder={isComment ? 'Reply privately to their inbox (a "check your inbox" note is posted under the comment)...' : 'Write a reply...'}
          rows={3}
          // The shared Textarea sets `field-sizing-content`, so the box grows
          // with the draft and never stops. The composer is shrink-0, so a long
          // AI draft (order confirmations run ~20 lines) ate the whole panel and
          // collapsed the transcript above it to a sliver - the conversation was
          // still there, just squeezed to nothing. Cap it and scroll instead.
          className="max-h-[30vh] resize-none overflow-y-auto"
          aria-label="Reply message"
        />

        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {replyUnavailable ? thread.source
              : sendCreatesOrder ? 'Confirmation: the order is created from Quick order, then sent'
              : sendUpdatesOrder ? `${sendUpdatesOrder} on the open order, then sent`
              : `Replying as ${thread.source} · Enter to send`}
          </p>
          <Button onClick={onSend} disabled={(!draft.trim() && !attachment) || sending || Boolean(replyUnavailable)} size="sm">
            <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {quantityBlock ? 'Check quantity' : sending ? (sendCreatesOrder ? 'Creating order...' : sendUpdatesOrder ? 'Updating order...' : 'Sending...')
              : sendCreatesOrder ? 'Create order & send'
              : sendUpdatesOrder ? 'Update order & send'
              : attachment ? (attachment.kind === 'image' ? 'Send photo' : 'Send video') : 'Send'}
          </Button>
        </div>
      </div>
    </section>
  )
}
