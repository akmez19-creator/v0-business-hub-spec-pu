'use client'

import { useEffect, useState, useTransition, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowLeft, Phone, PhoneCall, MapPin, Clock, Gift, MessageCircle, ChevronDown, Loader2, AlertTriangle, CheckCircle2, ScrollText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { ALREADY_CALLED_REASON, CALL_CHANNELS, CALL_REASONS, CONFIRM_OUTCOMES, CONFIRM_OUTCOME_LABEL, MAX_CONFIRM_ATTEMPTS, canMarkAlreadyCalled, callReasonLabel, confirmationCallTime, confirmationQueueScope, dayLabel, nextUnansweredAttempt, scheduledCallRetry, stillToCall, telFor, whatsappCallChat, type CallChannel, type ConfirmCallRecord, type ConfirmOutcome, type FollowUpOutcome } from '@/lib/confirmation-calls'
import { recordAlreadyCalled, recordConfirmationCall } from '@/lib/confirmation-call-actions'
import { ConfirmationLocation } from '@/components/inbox/confirmation-location'
import { confirmationLocationError, type ConfirmedLocation } from '@/lib/confirmation-location'
import type { AddressRevision, VerifiedAddress } from '@/lib/delivery-address'
import { CALL_LANGUAGES, callScriptHighlights, confirmationScript, scriptEmphasis, type CallLanguage } from '@/lib/confirmation-call-script'
import type { Holiday, QuickOrderProduct } from '@/lib/orders/quick-order'
import { CallOrderChange } from '@/components/inbox/call-order-change'

export type ConfirmOrder = {
  id: string
  code: string | null
  customer: string
  phone: string
  phone2: string
  product: string
  productId: string | null
  itemLocked: boolean
  qty: number
  amount: number
  locality: string
  day: string
  window: string | null
  page: string
  hotline: string | null
  hasPin: boolean
  pinRecheck: boolean
  pinRequested: boolean
  address: VerifiedAddress | null
  addressReview?: string
  revision: AddressRevision
  withRider: boolean
  enteredBy: string | null
  salesType: string
  offer: { qty: number; extra: number; total: number } | null
  call: ConfirmCallRecord | null
  earlierRound?: boolean
  deliveryDate: string
  notes: string
  /** First delivery day, when the order was postponed to a later day: the client must hear the NEW day. */
  postponedFrom: string | null
}

const rs = (n: number) => `Rs ${n.toLocaleString('en-GB')}`

type CallBookingOptions = { catalogue: QuickOrderProduct[]; today: string; holidays: Holiday[]; deliveryDays: string[] }

export function ConfirmationCalls({ orders, agentName, loadedAt, roundDay, addressCheckUnavailable, focusId, ...booking }: { orders: ConfirmOrder[]; focusId?: string; addressCheckUnavailable?: boolean; agentName: string; loadedAt: number; roundDay?: string | null } & CallBookingOptions) {
  const [language, setLanguage] = useState<CallLanguage>('mfe')
  const focused = focusId ? orders.find(o => o.id === focusId) : undefined
  const [chosenTab, setTab] = useState<'todo' | 'scheduled' | 'done' | null>(null)
  const [openId, setOpenId] = useState<string | null>(focused?.id ?? null)
  const [feedback, setFeedback] = useState<{ text: string; warning: boolean } | null>(null)
  const [clock, setClock] = useState(loadedAt)
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  const now = Math.max(clock, loadedAt)
  const { today: currentDay } = confirmationQueueScope(now)
  const todo: ConfirmOrder[] = [], scheduled: ConfirmOrder[] = [], done: ConfirmOrder[] = []
  for (const order of orders) {
    if (stillToCall(order.call, now) || (order.addressReview && order.call?.outcome === 'confirmed')) todo.push(order)
    else if (scheduledCallRetry(order.call)) scheduled.push(order)
    else done.push(order)
  }
  scheduled.sort((a, b) => Date.parse(scheduledCallRetry(a.call)!) - Date.parse(scheduledCallRetry(b.call)!))
  // Use the existing queues, including overdue retries and address checks.
  const tab = chosenTab ?? (focused && done.includes(focused) ? 'done' : focused && scheduled.includes(focused) ? 'scheduled' : 'todo')
  const group = { todo, scheduled, done }[tab]
  const list = focused && group.includes(focused) ? [focused, ...group.filter(o => o !== focused)] : group
  const noWindow = todo.filter((o) => !o.window && o.day >= currentDay).length

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-3 pb-28 pt-1 md:px-6">
      <header className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <Link href="/dashboard/inbox" className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-border hover:bg-muted" aria-label="Back to Lead Desk"><ArrowLeft className="size-4" aria-hidden="true" /></Link>
          <div className="min-w-0 flex-1">
            <h1 className="text-lg font-semibold leading-tight">Confirmation calls</h1>
            <p className="hidden text-xs text-muted-foreground sm:block">Every confirmed order gets a call before its delivery day.</p>
          </div>
          <label htmlFor="call-script-language" className="sr-only">Script language</label>
          <select id="call-script-language" value={language} onChange={(event) => setLanguage(event.target.value as CallLanguage)} className="h-10 shrink-0 rounded-xl border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title="Language of the spoken script">
            {CALL_LANGUAGES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        <Button asChild variant="outline" className="w-fit"><Link href="/dashboard/deliveries/tv">Open Operations TV</Link></Button>
        {roundDay && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2 text-sm"><p>Delivery date: <strong>{dayLabel(roundDay)}</strong></p><Link href="/dashboard/inbox/confirmations" className="rounded-sm font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Show all delivery dates</Link></div>}
        <div className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-muted/30 p-1" role="group" aria-label="Filter calls">
          {([['todo', 'To call', todo.length], ['scheduled', 'Scheduled', scheduled.length], ['done', 'Called', done.length]] as const).map(([value, label, count]) => (
            <button key={value} type="button" aria-pressed={tab === value} onClick={() => setTab(value)} className={cn('h-10 rounded-lg px-1 text-xs font-semibold transition-colors sm:text-sm', tab === value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground')}>{label} · {count}</button>
          ))}
        </div>
      </header>

      {focusId !== undefined && !focused && <p role="status" className="rounded-xl border border-amber-500/40 p-3 text-sm">The linked order is no longer in this call list. Check its current date and status in Dispatch.</p>}
      {addressCheckUnavailable && <p role="status" className="text-sm text-amber-600 dark:text-amber-400">Some booking history was unavailable. Verify the exact delivery area and a landmark on the call.</p>}
      {feedback && <div className="flex items-start justify-between gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm">
        <p role="status" className="flex items-start gap-2">
          {feedback.warning ? <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
          {feedback.text}
        </p>
        <Button type="button" size="sm" variant="ghost" onClick={() => setFeedback(null)}>Dismiss</Button>
      </div>}
      {tab === 'todo' && noWindow > 0 && (
        <p className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          {noWindow} without a time window (Store Ops › Times).
        </p>
      )}

      {list.length === 0 ? (
        <p className="glass-card rounded-xl p-6 text-center text-sm text-muted-foreground">{tab === 'todo' ? 'Nobody left to call right now.' : tab === 'scheduled' ? 'No retries scheduled.' : 'No completed call results yet.'}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.map((o) => (
            <OrderCall key={o.id} order={o} linked={o === focused} agentName={agentName} language={language} booking={booking} now={now} pastRound={o.day < currentDay} open={openId === o.id} onToggle={() => setOpenId(openId === o.id ? null : o.id)} onSaved={setFeedback} />
          ))}
        </ul>
      )}
    </main>
  )
}

function OrderCall({ order, linked, agentName, language, booking, now, pastRound, open, onToggle, onSaved }: { order: ConfirmOrder; linked: boolean; agentName: string; language: CallLanguage; booking: CallBookingOptions; now: number; pastRound: boolean; open: boolean; onToggle: () => void; onSaved: (feedback: { text: string; warning: boolean }) => void }) {
  const [location, setLocation] = useState<ConfirmedLocation>({ locality: order.locality, detail: order.address?.detail ?? '', checked: false, routingConfirmed: false })
  const locationError = confirmationLocationError(location)
  const locationReady = !locationError && location.locality.trim().toLowerCase() === order.locality.trim().toLowerCase()
  const pinConflict = location.pinConflict === true || Boolean(order.address && order.address.detail !== location.detail.trim())
  const usablePin = order.hasPin && !pinConflict
  const script = confirmationScript({ ...order, hasPin: usablePin }, agentName, language)
  const highlights = callScriptHighlights(order, agentName, language)
  const router = useRouter()
  const [receiptName, setReceiptName] = useState(order.call?.receiptName ?? order.customer)
  const [pin, setPin] = useState(false)
  const [offer, setOffer] = useState(false)
  const [offerNote, setOfferNote] = useState('')
  const [hotline, setHotline] = useState(false)
  const [note, setNote] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [followUp, setFollowUp] = useState<FollowUpOutcome | null>(null)
  const [pending, startTransition] = useTransition()
  const tel = telFor(order.phone)
  const whatsAppLinks = [...new Map([order.phone, order.phone2].flatMap((phone) => {
    const url = whatsappCallChat(phone)
    return url ? [[url, phone] as const] : []
  })).entries()]
  const retryAt = scheduledCallRetry(order.call)
  const waiting = retryAt !== null && Date.parse(retryAt) > now
  const unansweredBlocked = order.call?.outcome === 'no_answer' && waiting
  const alreadyCalled = order.call?.outcome === 'confirmed' && order.call.reason === ALREADY_CALLED_REASON
  const [showAlreadyCalled, setShowAlreadyCalled] = useState(false)
  const [shortcutError, setShortcutError] = useState<string | null>(null)
  const saveEarlierCall = () => {
    setShortcutError(null)
    startTransition(async () => {
      const result = await recordAlreadyCalled({ deliveryId: order.id, day: order.day, updatedAt: order.revision.updatedAt, expectedCallAt: order.call?.calledAt ?? null })
      if (result.error) { setShortcutError(result.error); return }
      onSaved({ warning: false, text: `${order.customer || order.code || 'Order'}: Already called for ${dayLabel(order.day)}. No repeat call is scheduled.` })
      setShowAlreadyCalled(false)
      router.refresh()
    })
  }

  const save = (outcome: ConfirmOutcome, reason?: string, channel?: CallChannel) => {
    if (outcome === 'confirmed' && (pastRound || !locationReady)) {
      setMessage(locationError ?? 'Save the exact locality and wait for the order to refresh before confirming.')
      return
    }
    setMessage(null)
    startTransition(async () => {
      const res = await recordConfirmationCall({ deliveryId: order.id, outcome, receiptName, pinRequested: pin, upsellOffered: offer, upsellNote: offerNote, hotlineGiven: hotline, note, location: locationReady ? location : undefined, revision: order.revision, reason, channel, expectedCallAt: order.call?.calledAt ?? null })
      if (res.error) { setMessage(res.error); return }
      const next = res.retryAt ? ` · Next call: ${confirmationCallTime(res.retryAt)} (MU)` : ''
      onSaved({ warning: !!res.warning, text: `${order.customer || order.code || 'Order'}: ${res.warning ?? `Saved: ${CONFIRM_OUTCOME_LABEL[outcome]}${next}`}` })
      setFollowUp(null)
      setNote('')
      router.refresh()
    })
  }

  const otherOutcomes = CONFIRM_OUTCOMES.filter((o) => o !== 'confirmed')

  return (
    <li className={cn('glass-card overflow-hidden rounded-2xl', linked && 'ring-2 ring-primary')}>
      {linked && <p className="bg-primary/10 px-3 py-1.5 text-xs font-semibold">Linked order{order.code && ` · ${order.code}`}</p>}
      <div className="flex items-stretch">
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-w-0 flex-1 items-start gap-3 p-3 text-left">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="flex items-center gap-2">
              <span className="truncate text-base font-semibold">{order.customer || 'No name'}</span>
              {order.call && (
                <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold', order.call.outcome === 'confirmed' && !order.addressReview ? 'bg-emerald-500/15 text-emerald-500' : order.call.outcome === 'cancelled' || order.call.outcome === 'wrong_number' ? 'bg-destructive/15 text-destructive' : 'bg-amber-500/15 text-amber-500')}>
                  {order.addressReview && order.call.outcome === 'confirmed' ? 'Verify address' : alreadyCalled ? 'Already called' : CONFIRM_OUTCOME_LABEL[order.call.outcome]}{order.call.outcome === 'no_answer' ? ` ${order.call.attempts}/${MAX_CONFIRM_ATTEMPTS}` : ''}
                </span>
              )}
            </p>
            <p className="truncate text-sm">{order.qty} x {order.product} · <span className="font-semibold tabular-nums">{rs(order.amount)}</span></p>
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <span>{dayLabel(order.day).split(' ').slice(0, 3).join(' ')}</span>
              <span aria-hidden="true">·</span>
              <span className="truncate">{order.locality || 'no locality'}</span>
              {order.window ? <><span aria-hidden="true">·</span><span>{order.window}</span></> : <span className="text-amber-500">· no window</span>}
            </p>
            {order.address && <p className="break-words text-xs text-muted-foreground">Address / landmark: {order.address.detail}</p>}
            {order.addressReview && <p className="text-xs font-medium text-amber-600 dark:text-amber-400">{order.addressReview}</p>}
            {pastRound && <p className="text-xs font-medium text-amber-500">Delivery date passed · check with Dispatch</p>}
            {waiting && retryAt && <p className="text-xs text-muted-foreground">Next call: {confirmationCallTime(retryAt)} (MU)</p>}
            {order.postponedFrom && <p className="text-xs font-medium text-amber-500">Postponed from {dayLabel(order.postponedFrom).split(' ').slice(0, 3).join(' ')}: tell the client the new day</p>}
          </div>
          <ChevronDown className={cn('mt-1 size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden="true" />
        </button>
        {tel && (
          <a href={tel} className="flex w-16 shrink-0 flex-col items-center justify-center gap-1 border-l border-border bg-emerald-500/10 text-emerald-500 transition-colors hover:bg-emerald-500/15" aria-label={`Call ${order.customer || 'the client'} on ${order.phone}`}>
            <PhoneCall className="size-5" aria-hidden="true" />
            <span className="text-[10px] font-semibold">Call</span>
          </a>
        )}
      </div>

      {open && (
        <div className="flex flex-col gap-4 border-t border-border p-3">
          {/* Numbers and who called last. */}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {tel ? <a href={tel} className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-500 px-4 font-semibold text-white"><PhoneCall className="size-4" aria-hidden="true" />{order.phone}</a> : <span className="text-destructive">No dialable number</span>}
            {order.phone2 && telFor(order.phone2) && <a href={telFor(order.phone2)!} className="inline-flex h-10 items-center gap-2 rounded-xl border border-border px-3"><Phone className="size-4" aria-hidden="true" />{order.phone2}</a>}
            {order.call && <span className="text-xs text-muted-foreground">{alreadyCalled ? 'Earlier call logged by' : 'Last call:'} {order.call.calledByName ?? 'someone'}, {confirmationCallTime(order.call.calledAt)} (MU)</span>}
          </div>
          {!pastRound && !order.addressReview && !order.earlierRound && canMarkAlreadyCalled(order.call?.outcome) && (
            <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/20 p-3">
              <Button type="button" variant="outline" className="min-h-11 justify-start" aria-expanded={showAlreadyCalled} disabled={pending} onClick={() => { setShortcutError(null); setShowAlreadyCalled(!showAlreadyCalled) }}>
                <CheckCircle2 data-icon="inline-start" aria-hidden="true" />Already called
              </Button>
              {showAlreadyCalled && <>
                <p className="text-sm">Use this only if you reached the customer and they agreed to <strong>{dayLabel(order.day)}</strong>. It stops repeat calls for this date without changing the address, rider or stock.</p>
                <Button type="button" className="min-h-11" disabled={pending} onClick={saveEarlierCall}>{pending ? 'Saving…' : 'Mark already called'}</Button>
                {shortcutError && <p role="alert" className="text-sm text-destructive">{shortcutError}</p>}
              </>}
            </div>
          )}

          <section className="flex flex-col gap-2 rounded-xl border border-border bg-muted/20 p-3" aria-label="If the client does not answer">
            <p className="text-sm font-semibold">If the client doesn&apos;t answer</p>
            <p className="text-xs leading-relaxed text-muted-foreground">Try the regular number first. On a later attempt, try the alternate number or open WhatsApp and tap the phone icon in the chat. Opening WhatsApp doesn&apos;t place or log a call.</p>
            {whatsAppLinks.length > 0 && <div className="flex flex-wrap gap-2">
              {whatsAppLinks.map(([url, phone]) => <Button key={url} asChild variant="outline" className="min-h-11"><a href={url} target="_blank" rel="noopener noreferrer"><MessageCircle data-icon="inline-start" aria-hidden="true" />WhatsApp {phone}</a></Button>)}
            </div>}
            <p className="text-xs leading-relaxed text-muted-foreground">Log each attempt. Space calls by 2 hours, up to 3 in a day. After the third, try again the next morning at 09:00 (Mauritius time) if the order is still open.</p>
            {order.call && <CallAttemptHistory call={order.call} />}
          </section>

          {/* The call script, only when wanted. */}
          <details className="group rounded-xl border border-border bg-muted/20">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              <span className="flex items-center gap-2"><ScrollText className="size-4 text-primary" aria-hidden="true" />Show call script</span>
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div lang={language} className="flex flex-col gap-3 border-t border-border p-3">
              {script.typeWarning && <p role="note" className="text-sm text-destructive">{script.typeWarning}</p>}
              <Step n={1} title={script.titles[0]}>
                <Say highlights={highlights}>{script.intro}</Say>
                <Say highlights={highlights}>{script.receipt}</Say>
              </Step>
              <Step n={2} title={script.titles[1]} icon={<Clock className="size-4" aria-hidden="true" />}>
                <Say highlights={highlights}>{script.locationQuestion}</Say>
                {pastRound ? <p role="note" className="text-sm font-semibold">The delivery date passed. Check with Dispatch before quoting a new day.</p> : locationReady ? <Say highlights={highlights}>{script.delivery}</Say> : <p role="status" className="text-sm font-semibold">{script.locationPending}</p>}
                {!pastRound && locationReady && !order.window && <p className="text-xs text-muted-foreground">{script.noWindow}</p>}
                <Say highlights={highlights}>{script.pin}</Say>
              </Step>
              <Step n={3} title={script.titles[2]} icon={<Gift className="size-4" aria-hidden="true" />}>
                <Say highlights={highlights}>{script.offer}</Say>
              </Step>
              <Step n={4} title={script.titles[3]} icon={<MessageCircle className="size-4" aria-hidden="true" />}>
                <Say highlights={highlights}>{script.hotline}</Say>
              </Step>
              <details className="rounded-lg border border-border p-3">
                <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{script.refusalTitle}</summary>
                <div className="mt-3 flex flex-col gap-2">
                  <h3 className="text-xs font-medium">{script.clarifyLabel}</h3>
                  <Say highlights={highlights}>{script.clarifyRefusal}</Say>
                  <h3 className="text-xs font-medium">{script.offerDeclinedLabel}</h3>
                  <Say highlights={highlights}>{script.offerDeclined}</Say>
                  <h3 className="text-xs font-medium">{script.objectionLabel}</h3>
                  <Say highlights={highlights}>{script.objectionQuestion}</Say>
                  {script.objections.map((objection) => (
                    <details key={objection.label} className="rounded-md border border-border p-2">
                      <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{objection.label}</summary>
                      <div className="mt-2"><Say highlights={highlights}>{objection.reply}</Say></div>
                    </details>
                  ))}
                  <h3 className="text-xs font-medium">{script.recoveryLabel}</h3>
                  <Say highlights={highlights}>{script.recoveryClose}</Say>
                  <h3 className="text-xs font-medium">{script.orderDeclinedLabel}</h3>
                  <Say highlights={highlights}>{script.orderDeclined}</Say>
                  <p role="note" className="text-xs text-muted-foreground">{script.refusalNote}</p>
                </div>
              </details>
            </div>
          </details>

          {/* What to check on the call, always visible and short. */}
          <section className="flex flex-col gap-3" aria-label="Check on the call">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`rn-${order.id}`} className="text-xs">Name for the receipt</Label>
              <Input id={`rn-${order.id}`} value={receiptName} onChange={(e) => setReceiptName(e.target.value)} className="h-11" />
            </div>
            <div lang="en"><ConfirmationLocation order={order} value={location} onChange={setLocation} disabled={pending} /></div>
            <div className="flex flex-col gap-2 rounded-xl border border-border p-3">
              <p className="text-xs text-muted-foreground" role="status">{usablePin ? 'Map pin on file' : order.pinRecheck || (order.hasPin && pinConflict) ? 'Old pin needs rechecking; request a fresh pin.' : order.pinRequested ? 'Pin requested previously; no usable pin received yet.' : 'No map pin received.'}</p>
              {!usablePin && <Check id={`pin-${order.id}`} checked={pin} onChange={setPin} icon={<MapPin className="size-3.5" aria-hidden="true" />}>Asked for the location pin on this call</Check>}
              <Check id={`of-${order.id}`} checked={offer} onChange={setOffer} icon={<Gift className="size-3.5" aria-hidden="true" />}>
                {order.offer ? `Offered ${order.offer.qty} for ${rs(order.offer.total)} (+${rs(order.offer.extra)})` : 'Made an offer'}
              </Check>
              {offer && <Input value={offerNote} onChange={(e) => setOfferNote(e.target.value)} aria-label="What the client said to the offer" placeholder="What did the client say?" className="h-10" />}
              <Check id={`hl-${order.id}`} checked={hotline} onChange={setHotline} icon={<MessageCircle className="size-3.5" aria-hidden="true" />}>Gave the WhatsApp hotline{order.hotline ? ` (${order.hotline})` : ''}</Check>
            </div>
          </section>

          {order.call?.outcome === 'cancelled' ? (
            <p className="rounded-lg border border-destructive/40 p-3 text-sm">Client cancelled on the call. Ask dispatch to review the order before sending it.</p>
          ) : <CallOrderChange order={order} {...booking} />}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`nt-${order.id}`} className="text-xs">Call note <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Textarea id={`nt-${order.id}`} value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="e.g. call after 4pm, gate code" />
          </div>

          {/* Result: one big Confirm, the rest in a grid. */}
          <div className="flex flex-col gap-2" role="group" aria-label="Call result">
            <Button className="h-12 text-base" disabled={pending || !locationReady || pastRound} onClick={() => save('confirmed')}>
              {pending ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="mr-2 size-4" aria-hidden="true" />}
              {CONFIRM_OUTCOME_LABEL.confirmed}
            </Button>
            {(pastRound || !locationReady) && <p className="text-xs text-muted-foreground">{pastRound ? 'Check with Dispatch and update the delivery day before confirming. The retry did not move the order.' : 'Check the locality above to confirm.'}</p>}
            <div className="grid grid-cols-2 gap-2">
              {otherOutcomes.map((outcome) => (
                <Button key={outcome} type="button" className="h-11" disabled={pending || (outcome === 'no_answer' && unansweredBlocked)} variant={outcome === 'cancelled' || outcome === 'wrong_number' ? 'destructive' : 'outline'} aria-expanded={followUp === outcome} onClick={() => { setMessage(null); setFollowUp(followUp === outcome ? null : outcome) }}>
                  {CONFIRM_OUTCOME_LABEL[outcome]}
                </Button>
              ))}
            </div>
            {unansweredBlocked && retryAt && <p className="text-xs text-muted-foreground">Next unanswered attempt can be logged from {confirmationCallTime(retryAt)} (MU).</p>}
            {followUp && <CallFollowUpForm key={followUp} outcome={followUp} note={note} attempt={nextUnansweredAttempt(order.call, now)} pending={pending || (followUp === 'no_answer' && unansweredBlocked)} onSave={(reason, channel) => save(followUp, reason, channel)} />}
          </div>
          {(order.call?.outcome === 'wrong_number' || followUp === 'wrong_number') && <WrongNumberFix deliveryId={order.id} code={order.code} currentPhone={order.phone} onSaved={onSaved} />}
          {order.withRider && <p className="text-xs text-muted-foreground">If the client cancels, tell dispatch. Logging the call does not remove the order from the rider’s list.</p>}
          {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
        </div>
      )}
    </li>
  )
}

/**
 * Wrong number on the order (Sam Sam, 25 Nov: booked on another Sam Sam's
 * number, the rider out with it). Ask the customer for the right one on the
 * conversation the order came from, and write the number they give on the
 * order - logged, add-ons follow, the call reopens for the right number.
 */
function WrongNumberFix({ deliveryId, code, currentPhone, onSaved }: { deliveryId: string; code: string | null; currentPhone: string | null; onSaved: (result: { warning: boolean; text: string }) => void }) {
  const router = useRouter()
  const [number, setNumber] = useState('')
  const [busy, setBusy] = useState<'ask' | 'apply' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fallback, setFallback] = useState<{ text: string; links: { phone: string; url: string }[] } | null>(null)
  const post = async (action: 'ask' | 'apply') => {
    setBusy(action)
    setError(null)
    setFallback(null)
    try {
      const res = await fetch('/api/inbox/order-number', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, deliveryId, number }) })
      const json = (await res.json()) as { success?: boolean; error?: string; channel?: string; changed?: string[]; fallback?: { text: string; links: { phone: string; url: string }[] } }
      if (json.fallback) setFallback(json.fallback)
      if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`)
      onSaved({ warning: false, text: action === 'ask' ? `${code ?? 'Order'}: asked the customer for the right number on ${json.channel === 'whatsapp' ? 'WhatsApp' : 'Messenger'}.` : `${code ?? 'Order'}: ${json.changed?.join(', ') || 'number updated'}. The rider sees the new number; the call is back in your list.` })
      if (action === 'apply') {
        setNumber('')
        router.refresh()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed')
    } finally {
      setBusy(null)
    }
  }
  const digits = number.replace(/\D/g, '').replace(/^230(?=\d{7,8}$)/, '')
  const valid = /^(?:5\d{7}|[2-4]\d{6,7})$/.test(digits) && digits !== (currentPhone ?? '').replace(/\D/g, '').replace(/^230/, '')
  return (
    <fieldset className="flex min-w-0 flex-col gap-2 rounded-xl border border-destructive/40 p-3">
      <legend className="px-1 text-sm font-semibold">Wrong number{currentPhone ? ` (${currentPhone})` : ''}</legend>
      <Button type="button" variant="outline" className="min-h-11 justify-start" disabled={busy !== null} onClick={() => void post('ask')}>
        {busy === 'ask' ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" /> : <MessageCircle className="mr-2 size-4" aria-hidden="true" />}
        Ask for the right number by message
      </Button>
      <div className="flex gap-2">
        <Input inputMode="tel" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="Number the client gave" aria-label="New contact number" className="h-11" />
        <Button type="button" className="h-11 shrink-0" disabled={!valid || busy !== null} onClick={() => void post('apply')}>
          {busy === 'apply' ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" /> : null}Save number
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">Saving changes the number on the order and its add-ons at once, even if it is on today’s round, and logs who changed it.</p>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {fallback && (
        <div className="flex flex-col gap-2 rounded-lg border border-border p-2.5 text-xs">
          <p className="font-medium">Send it yourself from the business WhatsApp:</p>
          <p className="whitespace-pre-wrap rounded-md bg-muted px-2 py-1.5 text-muted-foreground">{fallback.text}</p>
          <div className="flex flex-wrap gap-2">
            {fallback.links.map((link) => (
              <Button key={link.phone} asChild variant="outline" size="sm" className="h-9">
                <a href={link.url} target="_blank" rel="noopener noreferrer"><MessageCircle className="mr-1.5 size-3.5" aria-hidden="true" />Open WhatsApp to {link.phone}</a>
              </Button>
            ))}
            <Button type="button" variant="ghost" size="sm" className="h-9" onClick={() => void navigator.clipboard?.writeText(fallback.text)}>Copy message</Button>
          </div>
        </div>
      )}
    </fieldset>
  )
}

function CallFollowUpForm({ outcome, note, attempt, pending, onSave }: { outcome: FollowUpOutcome; note: string; attempt: number; pending: boolean; onSave: (reason: string, channel?: CallChannel) => void }) {
  const [reason, setReason] = useState('')
  const [channel, setChannel] = useState<CallChannel | ''>('')
  const unanswered = outcome === 'no_answer'
  const selectClass = 'min-h-11 w-full rounded-lg border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
  return (
    <fieldset disabled={pending} className="flex min-w-0 flex-col gap-3 rounded-xl border border-border p-3">
      <legend className="px-1 text-sm font-semibold">{unanswered ? `Log unanswered attempt ${attempt} of ${MAX_CONFIRM_ATTEMPTS}` : CONFIRM_OUTCOME_LABEL[outcome]}</legend>
      {unanswered && <label className="flex flex-col gap-1.5 text-xs font-medium">How did you call?
        <select className={selectClass} value={channel} onChange={(event) => setChannel(event.target.value as CallChannel | '')}>
          <option value="">Choose a method</option>
          {Object.entries(CALL_CHANNELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>}
      <label className="flex flex-col gap-1.5 text-xs font-medium">Reason
        <select className={selectClass} value={reason} onChange={(event) => setReason(event.target.value)}>
          <option value="">Choose a reason</option>
          {Object.entries(CALL_REASONS[outcome]).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      {reason === 'other' && !note.trim() && <p className="text-xs text-muted-foreground">Use the Call note field above to explain the reason.</p>}
      <Button type="button" className="min-h-11" disabled={pending || !reason || (unanswered && !channel) || (reason === 'other' && !note.trim())} onClick={() => onSave(reason, channel || undefined)}>{unanswered ? 'Save attempt' : 'Save call result'}</Button>
    </fieldset>
  )
}

function CallAttemptHistory({ call }: { call: ConfirmCallRecord }) {
  const reason = callReasonLabel(call.outcome, call.reason)
  return (
    <>
      {reason && <p className="text-xs text-muted-foreground">Last result: {reason}</p>}
      {call.note && <p className="break-words text-xs text-muted-foreground">Last note: {call.note}</p>}
      {call.unansweredHistory.length > 0 && <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer rounded-sm py-1.5 font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Recent unanswered attempts</summary>
        <ul className="flex flex-col gap-2 py-1">
          {call.unansweredHistory.slice().reverse().map(({ at, channel, reason, note }) => <li key={at} className="break-words">{confirmationCallTime(at)} · {CALL_CHANNELS[channel]} · {callReasonLabel('no_answer', reason)}{note ? ` — ${note}` : ''}</li>)}
        </ul>
      </details>}
    </>
  )
}

function Step({ n, title, icon, children }: { n: number; title: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex gap-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">{n}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h3 className="flex items-center gap-1.5 text-sm font-bold">{icon}{title}</h3>
        {children}
      </div>
    </section>
  )
}

function Say({ children, highlights }: { children: string; highlights: readonly string[] }) {
  return (
    <p className="rounded-md bg-muted/40 px-3 py-2 text-sm leading-7 text-pretty">
      {scriptEmphasis(children, highlights).map((part, index) => part.strong
        ? <strong key={index} className="rounded-sm bg-primary/15 px-0.5 font-bold text-foreground">{part.text}</strong>
        : part.text)}
    </p>
  )
}

function Check({ id, checked, onChange, icon, children }: { id: string; checked: boolean; onChange: (v: boolean) => void; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center gap-3">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} className="size-5" />
      <Label htmlFor={id} className="flex flex-1 items-center gap-1.5 text-sm font-normal">{icon}{children}</Label>
    </div>
  )
}
