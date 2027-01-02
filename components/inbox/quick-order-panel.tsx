'use client'

/**
 * Quick Order, docked beside the conversation.
 *
 * This posts to the same /api/extension endpoint the Chrome extension uses,
 * so an order raised here is identical to one raised on facebook.com: the
 * server still resolves the locality to a route code, contractor and rider,
 * and still pushes the delivery date off Sundays and configured holidays.
 * Nothing about those rules is reimplemented on the client.
 */

import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { beginAnotherOrder, readInbox, type OrderOperation, type OrderResult, type RecordSeedFields } from './inbox-session'
import { pairUnitLabel, quotePair } from '@/lib/orders/quick-pair'
import { initialPairQuantity, paidLabel, pairMessage, pairReceipt, rupees, type PairDraft } from './quick-pair'
import { isOurBusinessLine, localContactDigits } from '@/lib/orders/quick-order'
import useSWR from 'swr'
import { Check, Copy, Loader2, PackagePlus, Sparkles, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useToast } from '@/hooks/use-toast'
import { deliveryDayLabel, isNonWorkingDay, MAX_QUICK_ORDER_QTY, offerLabel, priceFor, unitPrice, upcomingDeliveryDates, type Holiday, type QuickOrderProduct } from '@/lib/orders/quick-order'
import type { UnifiedThread } from '@/lib/inbox/unified'
import { todayInMauritius, mauritiusNow } from '@/lib/business-date'
import { composeReturnLine, settle } from '@/lib/orders/follow-up'
import { Checkbox } from '@/components/ui/checkbox'
import { amendmentLabel, customerWordsSince, describeAmendments, detectAmendments, type AmendableField, type Amendment } from '@/lib/inbox/order-amendment'
import { wantsDifferentItem } from '@/lib/inbox/after-sales'
import { amendableOrders, differentRecipients, needsOrderDateReview } from '@/lib/inbox/ride-with'
import { crossCheckLocality } from '@/lib/inbox/locality-crosscheck'
import type { AddressReview } from '@/lib/inbox/address-review'
import { quantityReview } from './quantity-review'
import { namedSetChoice, namedSetQuestion, namedSetSize } from '@/lib/inbox/named-set'
import { currentEnquiry, setsCounted } from '@/lib/inbox/thread-subject'
import { CustomerOrderHistory } from './customer-order-history'
import { OrderProductSelect } from './order-product-select'
import { localMobile, prefillFromLastDelivery, prefillFromOpenOrder, primaryOpenOrder, useCustomerRecord } from './use-customer-record'

const fetcher = readInbox

export type OrderDraft = {
  customerName: string
  contact1: string
  contact2: string
  region: string
  productId: string | null
  qty: number
  notes: string
  deliveryDate: string
  /**
   * 'exchange' = the rider swaps a faulty unit for the same item, no charge.
   * 'trade_in' = a DIFFERENT item goes out; what they paid is credited and only
   * the difference changes hands (lib/orders/follow-up settle()).
   */
  salesType: 'sale' | 'exchange' | 'trade_in'
  /** The delivered order the exchange / trade-in replaces (deliveries.source_delivery_id). */
  sourceDeliveryId: string | null
}

export const EMPTY_ORDER: OrderDraft = {
  customerName: '',
  contact1: '',
  contact2: '',
  region: '',
  productId: null,
  qty: 1,
  notes: '',
  deliveryDate: '',
  salesType: 'sale',
  sourceDeliveryId: null,
}

/**
 * Lets the conversation pane raise the order itself when the agent sends an
 * order confirmation, so the confirmation is never sent for an order that was
 * not recorded. Mirrors the panel's own button exactly (same checks, same POST).
 */
export type QuickOrderController = {
  /** Every required field is present and no order has been created yet in this session. */
  readyToCreate: boolean
  /** An order already exists for this session (nothing more to create). */
  created: boolean
  /** What the form still lacks, for the message shown when Send is refused. */
  missing: string[]
  submit: () => Promise<{ ok: boolean; error?: string; dateMoved?: { from: string; to: string } }>
  /** Changes to an EXISTING open order that this reply promises and the agent kept ticked. */
  pendingAmendments: Amendment[]
  quantityBlock: string | null
  /** Writes those changes to the open order; called just before the reply goes out. */
  applyAmendments: () => Promise<{ ok: boolean; error?: string }>
}

export function QuickOrderPanel({
  thread,
  draft,
  onChange,
  aiPending,
  unmatched,
  addressReview,
  onOrderCreated,
  onInsertReceipt,
  onPrefill,
  operation,
  onOperationChange,
  controller,
  messageText,
  customerMessages,
  readOnly = false,
  readOnlyReason = null,
  onAmendmentsChange,
  onQuantityBlock,
  salesTypeConfirmed = true,
  aiRegion = null,
}: {
  /** The locality the AI read from the conversation, for the cross-check under Locality. */
  aiRegion?: string | null
  thread: UnifiedThread
  /**
   * The agent picked the order type with their own click. An exchange or trade-in the AI filled in is never
   * booked on its own (owner, 15 Nov: Bisson Deepaksingh's Electric Grinder was a Rs 875 sale, the AI set
   * "exchange", the order went out at Rs 0 and the rider had to change it at the door).
   */
  salesTypeConfirmed?: boolean
  /** Another agent holds this lead, so this tab must not raise an order on it. */
  readOnly?: boolean
  readOnlyReason?: string | null
  /** Which existing-order fields this send will change, for the composer's button. */
  onAmendmentsChange?: (labels: string) => void
  onQuantityBlock?: (reason: string | null) => void
  /**
   * The reply about to be sent. An order that already exists is only changed
   * for the fields this text actually promises - see lib/inbox/order-amendment.
   */
  messageText: string
  /** The thread: a note the customer asked for since the order was created is ticked even when the reply only says "Noted". */
  customerMessages?: ReadonlyArray<{ fromBusiness: boolean; text: string | null; createdAt: string | null }>
  controller?: MutableRefObject<QuickOrderController | null>
  operation: OrderOperation
  onOperationChange: (update: (value: OrderOperation) => OrderOperation) => void
  draft: OrderDraft
  onChange: (next: OrderDraft, field: keyof OrderDraft) => void
  /** The AI is still reading the thread, so fields may yet fill in. */
  aiPending: boolean
  /** Values the AI read but could not match to the catalogue. */
  unmatched?: { product: string | null; locality: string | null } | null
  addressReview?: AddressReview | null
  onOrderCreated: (result: OrderResult) => void
  /** Details recorded on this number's last delivery; the session fills only empty, untouched fields. */
  onPrefill: (fields: RecordSeedFields) => void
  /** Append an existing order's receipt link to the reply being written. */
  onInsertReceipt?: (url: string) => void
}) {
  const { saving, created, previousCreated, business, pair, pairUnverified } = operation
  const [reviewed, setReviewed] = useState<string | null>(null)
  const submitting = useRef(false)
  const setSaving = (value: boolean) => onOperationChange((state) => ({ ...state, saving: value }))
  const setCreated = (value: OrderOperation['created']) => onOperationChange((state) => ({ ...state, created: value }))
  const setBusiness = (value: string) => onOperationChange((state) => ({ ...state, business: value }))
  const { toast } = useToast()

  // Same endpoint and payload the extension loads, so the catalogue, the
  // locality list and the pricing rules can never drift between the two.
  const { data } = useSWR<{
    authenticated?: boolean
    products?: QuickOrderProduct[]
    regions?: string[]
    regionDelivery?: Record<string, { contractor: string; rider: string | null }>
    regionDistrict?: Record<string, string | null>
    settings?: {
      pageMappings?: { match: string; code: string; pageId?: string }[]
      cutoffTime?: string
      deliveryDayScheme?: Record<string, string>
      holidays?: Holiday[]
      pinnedDeliveryDate?: string | null
    }
  }>('/api/extension', fetcher, { revalidateOnFocus: false })

  const products = data?.products ?? []
  const regions = data?.regions ?? []

  // The same delivery-day rules the AI draft quotes to the customer, so the
  // chips and the draft can never offer different days.
  // The panel stays open for hours: the clock is re-read every 30 s so the cut-off (20:11 on 25 Nov) is
  // noticed while the agent is typing, not only when the server lifts the day at creation.
  const [clockTick, setClockTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setClockTick((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [])
  const deliveryOptions = useMemo(() => {
    const s = data?.settings
    if (!s) return []
    // Mauritius, not the agent's device clock: a laptop left on another
    // timezone must not offer a different day from the server.
    return upcomingDeliveryDates(mauritiusNow(), s.cutoffTime || '20:00', s.deliveryDayScheme || {}, s.holidays || [], 4, s.pinnedDeliveryDate)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.settings, clockTick])

  const product = useMemo(
    () => products.find((p) => p.id === draft.productId) ?? null,
    [products, draft.productId],
  )

  // An exchange is the same product going out again at no charge; the faulty
  // unit comes back with the rider, so the row carries Rs 0 and return_product.
  const isExchange = draft.salesType === 'exchange'
  const isTradeIn = draft.salesType === 'trade_in'
  const isFollowUp = isExchange || isTradeIn
  const outValue = product && !isExchange ? priceFor(product, draft.qty) : 0
  const unit = isExchange ? 0 : unitPrice(product) * draft.qty
  const saved = unit - outValue

  const routing = draft.region ? data?.regionDelivery?.[draft.region] : undefined

  /**
   * Which business the order belongs to (MBM, DBM, HSM...).
   *
   * `medium` is NOT a channel column: every existing row holds a business code,
   * and reports group by it. The extension endpoint falls back to the literal
   * string "Extension" when no code is sent, which would quietly add a bogus
   * business to those reports - so resolve it from the same admin-configured
   * mappings the extension uses, matching on Page id first and only then on
   * the display name.
   */
  const pageMappings = data?.settings?.pageMappings

  const businesses = useMemo(() => {
    const codes = (pageMappings ?? []).map((m) => m.code).filter(Boolean)
    return Array.from(new Set(codes))
  }, [pageMappings])

  const pageCode = useMemo(() => {
    const mappings = pageMappings ?? []
    const byId = thread.pageId
      ? mappings.find((m) => m.pageId && m.pageId === thread.pageId)
      : undefined
    if (byId) return byId.code
    // WhatsApp threads carry a phone number as their source, never a Page name,
    // so this match only ever succeeds for Messenger and comments.
    const source = thread.source.toLowerCase()
    return mappings.find((m) => source.includes(m.match.toLowerCase()))?.code
  }, [pageMappings, thread.pageId, thread.source])

  // Seeded from the mapping but kept editable, because auto-detection cannot
  // work for WhatsApp and an unmapped Page would otherwise be filed silently.
  useEffect(() => {
    if (pageCode) onOperationChange((state) => state.business ? state : { ...state, business: pageCode })
  }, [pageCode, thread.key, onOperationChange])

  // A returning client's recorded details land in the form as soon as the record
  // and the locality list are both here. Keyed on the delivery id so a re-render
  // never re-applies; the session helper is a no-op for anything already filled.
  const lookup = localMobile(draft.contact1) ?? (thread.channel === 'whatsapp' ? localMobile(thread.recipientId) : null)
  const { data: record, mutate: mutateRecord, isValidating: checkingRecord, error: recordError } = useCustomerRecord(lookup, draft.customerName?.trim() || thread.name)
  const lastDelivery = record?.lastDelivery ?? null
  const openOrders = record?.openOrders ?? []
  const orderBusiness = operation.business || pageCode || null
  const today = todayInMauritius()
  // Check the named customer before the open order can seed another person's
  // details. Keep all original rows visible for duplicate checks.
  const recipient = draft.customerName?.trim() || thread.name
  const lookupPending = Boolean(lookup && (checkingRecord || !Array.isArray(record?.openOrders) || recordError))
  const checkDate = openOrders.some(needsOrderDateReview)
  const candidate = created || isFollowUp || pair || checkDate ? null : primaryOpenOrder(openOrders, today, orderBusiness)
  const differentCustomer = differentRecipients(recipient, candidate?.customerName)
  const addOnTarget = differentCustomer ? null : candidate
  const hasCurrentDrop = Boolean(addOnTarget)
  // Found by name alone (no number on the thread): their number comes along
  // with the address, so a returning Messenger customer is not asked for it.
  const phoneOnFile = record?.matchedByName ? record.phone ?? null : null
  const prefill = useMemo(
    () => (lastDelivery && regions.length && (isFollowUp || !differentRecipients(recipient, lastDelivery.customerName)) ? prefillFromLastDelivery(lastDelivery, regions, phoneOnFile, hasCurrentDrop) : null),
    [lastDelivery, regions, phoneOnFile, hasCurrentDrop, isFollowUp, recipient],
  )
  const appliedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!prefill || !lastDelivery) return
    const key = `${thread.key}:${lastDelivery.id}`
    if (appliedFor.current === key) return
    appliedFor.current = key
    onPrefill(prefill.fields)
  }, [prefill, lastDelivery, thread.key, onPrefill])

  // Matching the product on a pending sale does not identify an exchange
  // source. Keep staff's explicit exchange option available without a link.
  // A trade-in comes back FROM a different item, so its source is the AI's pick,
  // else the newest past-dated order on this number (the one they are holding).
  // MANUAL TRADE-IN (owner, 8 Nov): when no past order is found on this number (bought under another number, walk-in,
  // before the system), the agent names the item coming back and what the client paid; the door figure is the
  // difference. The server applies the same rule.
  // The last refused creation, shown under the button: the toast sits at the bottom of the screen and was half
  // hidden behind the panel on the agents' laptops ('cannot create, only a warning', 8 Nov).
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [manualReturnItem, setManualReturnItem] = useState('')
  const [manualCredit, setManualCredit] = useState('')
  const noteTradeIn = /trade[\s-]*in\s*:\s*([^|\n]+)/i.exec(draft.notes ?? '')?.[1]?.trim() ?? ''
  const returnItem = manualReturnItem.trim() || noteTradeIn
  const exchangeOf = isExchange
    ? openOrders.find(o => o.id === draft.sourceDeliveryId && o.status === 'delivered') ?? null
    : isTradeIn
      ? openOrders.find(o => o.id === draft.sourceDeliveryId)
        ?? [...openOrders].filter(o => o.deliveryDate && o.deliveryDate.slice(0, 10) < today).sort((a, b) => (b.deliveryDate ?? '').localeCompare(a.deliveryDate ?? ''))[0]
        ?? null
      : null
  // Trade-in money, the house rule: credit = what they paid for the item coming
  // back; the door figure is the difference and may be a payout. The server
  // recomputes this from the source row, so the browser figure is display only.
  const tradeIn = isTradeIn && exchangeOf
    ? settle({ kind: 'trade_in', orderAmount: exchangeOf.amount, orderQty: exchangeOf.qty, returnQty: Math.max(1, exchangeOf.qty ?? 1), outValue, allowance: 0 })
    : null
  const manualTradeIn = isTradeIn && !exchangeOf
    ? settle({ kind: 'trade_in', orderAmount: Math.max(0, Number(manualCredit) || 0), orderQty: 1, returnQty: 1, outValue, allowance: 0 })
    : null
  const amount = isTradeIn ? (exchangeOf ? tradeIn?.amount ?? 0 : manualTradeIn?.amount ?? outValue) : outValue
  // An add-on uses the live order's day and address, including one-day overrides.
  const addOnPrefill = useMemo(
    () => (addOnTarget && regions.length ? prefillFromOpenOrder(addOnTarget, regions) : null),
    [addOnTarget, regions],
  )
  const addOnAppliedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!addOnPrefill || !addOnTarget) return
    const key = `${thread.key}:${addOnTarget.id}`
    if (addOnAppliedFor.current === key) return
    addOnAppliedFor.current = key
    onPrefill(addOnPrefill)
  }, [addOnPrefill, addOnTarget, thread.key, onPrefill])
  // Only orders this chat can still be about: ahead, or missed within the last
  // week. A pending row weeks past its day was delivered and never marked, so
  // it is neither a duplicate of what is being ordered now nor the order this
  // reply changes (Marie-Ange, 9 Oct: new Sun Protection Sleeves were going to
  // "update" her 31 Aug Spatula Tongs).
  const liveOrders = amendableOrders(openOrders, today)
  const pairConflict = liveOrders.some(o => !business || !o.business || o.business === business)
  const staleOpen = openOrders.filter(o => !needsOrderDateReview(o) && !liveOrders.includes(o) && !o.parentDeliveryId)
  // Same product as a live open line is the duplicate case, not an add-on.
  // (An exchange is the same product by definition, so it is never a duplicate.)
  const sameAsOpen = !isFollowUp && Boolean(product) && liveOrders.some(o => (o.products ?? '').trim().toLowerCase() === product!.name.trim().toLowerCase())
  const addingTo = addOnTarget && product && !sameAsOpen ? addOnTarget : null

  // --- Changing an order that already exists ------------------------------
  // The order this conversation is about: the live row carrying the same
  // product, else the only live root order on the number. Rows missed in the
  // last week count here (rescheduling one is exactly the point), unlike the
  // add-on target which must still be ahead.
  const proposedAmendment = created || isFollowUp || pair || checkDate
    ? null
    : (product ? liveOrders.find(o => (o.products ?? '').trim().toLowerCase() === product.name.trim().toLowerCase()) : undefined)
      ?? (() => {
        // A DIFFERENT product the customer asks for is a new order (or an add-on
        // riding with an order still ahead) - never a change to the open row,
        // unless they say "instead of / change it to". Vimla (21 Oct): "Need one
        // navy blue" Card Holder Wallet was going to reschedule her missed Sun
        // Protection Sleeve to Pamplemousses.
        const roots = liveOrders.filter(o => !o.parentDeliveryId && (!orderBusiness || !o.business || o.business === orderBusiness))
        if (roots.length !== 1) return null
        const swapAsked = wantsDifferentItem(messageText)
          || wantsDifferentItem(customerMessages ? customerWordsSince(customerMessages, roots[0].createdAt) : null)
        if (product && !addingTo && !swapAsked) return null
        // No product named (the item itself may be what is changing), so fall
        // back to the one live order this chat can only mean. Add-ons follow
        // their root, and the other business's orders are not this chat's.
        return roots[0]
      })()
      ?? null
  const amendTarget = differentRecipients(recipient, proposedAmendment?.customerName) ? null : proposedAmendment
  // While adding a SECOND item, the quantity and product describe that new
  // item, not the open row - only the shared day and address may move.
  const amendments = useMemo(() => amendTarget ? detectAmendments({
    open: { deliveryDate: amendTarget.deliveryDate, qty: amendTarget.qty, locality: amendTarget.locality, products: amendTarget.products, notes: amendTarget.notes },
    next: {
      deliveryDate: draft.deliveryDate,
      qty: addingTo ? Number(amendTarget.qty ?? 0) : draft.qty,
      region: draft.region,
      productName: addingTo ? null : product?.name ?? null,
      notes: draft.notes,
    },
    text: messageText,
    regions,
    addingItem: Boolean(addingTo),
    customerText: customerMessages ? customerWordsSince(customerMessages, amendTarget.createdAt) : null,
  }) : [], [amendTarget, addingTo, draft.deliveryDate, draft.qty, draft.region, draft.notes, product, messageText, regions, customerMessages])

  // A name mismatch also prevents a confident quantity promise. The
  // proposed change is for review only and must never enter picked[].
  const conflictingQuantity = proposedAmendment && !amendTarget && !addingTo
    ? detectAmendments({
        open: proposedAmendment,
        next: { ...draft, productName: product?.name ?? null }, text: messageText,
      }).find(a => a.field === 'qty' && a.confirmed)
    : undefined
  const quantityChange = amendments.find(a => a.field === 'qty') ?? conflictingQuantity
  const phone = lookup ?? phoneOnFile
  const quantityKey = quantityChange && amendTarget && phone
    ? `/api/clients/rating?phone=${encodeURIComponent(phone)}&quantityOrder=${encodeURIComponent(amendTarget.id)}` : null
  const check = useSWR<{ state: string }>(quantityKey, fetcher, { shouldRetryOnError: false, revalidateOnMount: true })

  // Fields the message (or, for a note, the customer's own words) states are
  // ticked for the agent; the rest are theirs to decide. Keyed by what is on
  // offer so a new draft re-proposes cleanly.
  const [amendChoice, setAmendChoice] = useState<Partial<Record<AmendableField, boolean>>>({})
  const amendKey = `${thread.key}|${amendTarget?.id ?? ''}|${amendments.map(a => `${a.field}:${a.to}:${a.confirmed}`).join(',')}`
  const amendKeyRef = useRef(amendKey)
  if (amendKeyRef.current !== amendKey) { amendKeyRef.current = amendKey; if (Object.keys(amendChoice).length) setAmendChoice({}) }
  const quantity = quantityReview(quantityChange, conflictingQuantity ? 'different_customer' : check.error ? undefined : check.data?.state, check.isValidating, amendChoice.qty)
  useEffect(() => { onQuantityBlock?.(quantity.block) }, [quantity.block, onQuantityBlock])
  // Text generated by the assistant must not re-select a locality that was
  // deliberately withheld. A person can still pick the corrected area.
  const isPicked = (a: Amendment) => a.field === 'qty' && quantity.warning ? false : amendChoice[a.field] ??
    (a.field === 'region' && addressReview?.status === 'unresolved' && !draft.region ? false : a.confirmed)
  const picked = amendments.filter(isPicked)

  // The composer labels its own button ("Update order & send"), and it renders
  // BEFORE this panel, so the controller ref it could read would always be one
  // render behind. Report the choice upward instead.
  const pickedLabels = picked.map((a) => amendmentLabel(a.field)).join(', ')
  useEffect(() => { onAmendmentsChange?.(pickedLabels) }, [pickedLabels, onAmendmentsChange])

  const applyAmendments = async (): Promise<{ ok: boolean; error?: string }> => {
    if (!amendTarget || !picked.length) return { ok: true }
    if (lookupPending) return { ok: false, error: 'Verify the current open orders before making an amendment.' }
    const payload: Record<string, unknown> = { id: amendTarget.id, contact1: draft.contact1.trim() }
    for (const a of picked) {
      if (a.field === 'deliveryDate') payload.deliveryDate = a.value
      if (a.field === 'qty') payload.qty = a.value
      if (a.field === 'region') payload.region = a.value
      if (a.field === 'product') payload.products = a.value
      if (a.field === 'notes') payload.notes = a.value
    }
    try {
      const res = await fetch('/api/inbox/order-amendment', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
      const json = (await res.json()) as { success: boolean; error?: string; changed?: string[]; movedAddOns?: number }
      if (!json.success) {
        toast({ title: 'Order not changed', description: json.error ?? 'Unknown error', variant: 'destructive' })
        return { ok: false, error: json.error ?? 'Unknown error' }
      }
      await mutateRecord()
      toast({
        title: 'Order updated',
        description: `${describeAmendments(picked)}${json.movedAddOns ? ` · ${json.movedAddOns} item${json.movedAddOns === 1 ? '' : 's'} riding with it moved too` : ''}`,
      })
      return { ok: true }
    } catch (e) {
      const error = e instanceof Error ? e.message : 'Network error'
      toast({ title: 'Order not changed', description: error, variant: 'destructive' })
      return { ok: false, error }
    }
  }
  // The new total is that drop's: the root plus add-ons already riding with it.
  const openTotal = addingTo
    ? openOrders.filter(o => o.id === addingTo.id || o.parentDeliveryId === addingTo.id).reduce((sum, o) => sum + o.amount, 0)
    : 0

  const set = <K extends keyof OrderDraft>(key: K, value: OrderDraft[K]) =>
    onChange({ ...draft, [key]: value }, key)

  // Keep the exchange pointed at the order it replaces once the history loads.
  const exchangeOfId = exchangeOf?.id ?? null
  useEffect(() => {
    if (isFollowUp && exchangeOfId && draft.sourceDeliveryId !== exchangeOfId) onChange({ ...draft, sourceDeliveryId: exchangeOfId }, 'sourceDeliveryId')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the draft object changes every keystroke; only the link matters here
  }, [isFollowUp, exchangeOfId, draft.sourceDeliveryId])

  // Second look at the locality before the order exists: does it agree with the
  // place the customer wrote, the AI's reading, and the last delivery here?
  // Only the customer's own words naming another district hold Create.
  const regionDistrict = data?.regionDistrict
  const localityRows = useMemo(() => regions.map((name) => ({ name, district: regionDistrict?.[name] ?? null })), [regions, regionDistrict])
  const customerTexts = useMemo(
    () => (customerMessages ?? []).filter((m) => !m.fromBusiness && m.text).slice(-12).map((m) => m.text as string),
    [customerMessages],
  )
  const localityCheck = useMemo(() => created ? null : crossCheckLocality({
    chosen: draft.region,
    rows: localityRows,
    customerTexts,
    aiRegion,
    lastDelivered: lastDelivery?.addressReusable && lastDelivery.status === 'delivered' ? { locality: lastDelivery.locality, when: lastDelivery.createdAt } : null,
  }), [created, draft.region, localityRows, customerTexts, aiRegion, lastDelivery])
  const [keptLocality, setKeptLocality] = useState<string | null>(null)
  const localityHeld = Boolean(localityCheck?.blocking) && keptLocality !== `${thread.key}|${draft.region}`

  // A catalogue name can already include a paid set. In this case 3 ×
  // the product is 9 pieces, even if a discount tier also exists for two.
  const paidSize = !pair && !isFollowUp ? namedSetSize(product) : 0
  const [checkedCount, setCheckedCount] = useState<string | null>(null)
  const setReview = useMemo(() => {
    if (!paidSize || !product || created || liveOrders.length || !customerMessages?.length) return null
    const { turns } = currentEnquiry(customerMessages.slice(-25).map(m => ({
      from: m.fromBusiness ? 'business' as const : 'customer' as const, text: m.text ?? '',
      at: m.createdAt ? Date.parse(m.createdAt) : undefined,
    })), thread.adClickedAt ?? null)
    const asked = turns.findLastIndex(t => t.from === 'customer' && namedSetQuestion(product, t.text))
    if (asked < 0) return null
    const later = turns.slice(asked + 1)
    let confirmed: number | null = null
    for (const [i, t] of later.entries()) {
      if (t.from !== 'customer') continue
      const previous = later[i - 1]
      const choice = previous?.from === 'business' ? namedSetChoice(paidSize, previous.text, t.text) : null
      confirmed = choice ?? setsCounted(t.text) ?? confirmed
    }
    return { confirmed, key: JSON.stringify([thread.key, product.id, product.price, product.bundle_prices, turns[asked], confirmed, turns.at(-1)]) }
  }, [paidSize, product, created, liveOrders.length, customerMessages, thread.adClickedAt, thread.key])
  const checkSets = Boolean(setReview && setReview.confirmed !== draft.qty && checkedCount !== setReview.key + ':' + draft.qty)
  const chooseQuantity = (qty: number) => {
    if (setReview) setCheckedCount(setReview.key + ':' + qty)
    set('qty', qty)
  }

  const missing: string[] = []
  if (checkSets) missing.push('the confirmed number of sets')
  if (!isFollowUp && lookupPending) missing.push('a successful open order check')
  if (!isFollowUp && checkDate) missing.push('Dispatch to verify the open delivery date')
  if (localityHeld && localityCheck) missing.push(`a look at the locality (the customer wrote ${localityCheck.suggestion})`)
  const followUpUnconfirmed = isFollowUp && !salesTypeConfirmed
  if (isExchange && draft.sourceDeliveryId && openOrders.some(o => o.id === draft.sourceDeliveryId && o.status !== 'delivered')) {
    missing.push('a delivered item for the exchange. The selected order is still open')
  }
  if (followUpUnconfirmed) missing.push(`your confirmation that this is really ${isExchange ? 'an exchange' : 'a trade-in'} (the AI set it)`)
  // Without the order the item came from there is no paid figure to credit.
  if (isTradeIn && !exchangeOf && !returnItem) missing.push('the item coming back (type it below, or "TRADE IN : item" in the notes)')
  if (!draft.customerName.trim()) missing.push('name')
  if (!draft.contact1.trim()) missing.push('phone')
  if (!draft.region.trim()) missing.push('locality')
  if (!product) missing.push('product')
  if (!business) missing.push('business')
  // Catch a Sunday/holiday HERE so the agent picks again before promising it -
  // the server refuses such a date rather than moving it behind their back.
  const closedDay = (() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(draft.deliveryDate)
    if (!m) return null
    const holidays = (data?.settings?.holidays || []) as Array<Holiday & { label?: string }>
    if (!isNonWorkingDay(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])), holidays)) return null
    const hit = holidays.find(h => draft.deliveryDate >= h.start && draft.deliveryDate <= (h.end || h.start))
    return hit?.label || 'a Sunday'
  })()
  if (closedDay) missing.push(`another delivery date (${deliveryDayLabel(draft.deliveryDate)} is ${closedDay})`)

  const second = pair ? products.find(p => p.id === pair.second.productId) : null
  const quote = pair ? quotePair(products, [{ productId: draft.productId ?? '', qty: pair.firstQty }, pair.second]) : null
  const basket = quote && 'lines' in quote ? quote : null
  const editPair = (next?: PairDraft) => {
    if (readOnly || saving || pairUnverified || created) return
    setReviewed(null)
    setSubmitError(null)
    onOperationChange(state => ({ ...state, pair: next }))
  }
  if (pair && !created) {
    if (isFollowUp || draft.sourceDeliveryId) missing.push('a new sale')
    if (!draft.deliveryDate) missing.push('delivery date')
    if (!pair.second.productId) missing.push('second product')
    else if (quote && 'error' in quote) missing.push(quote.error)
    if (draft.contact1.trim() && (!localContactDigits(draft.contact1) || isOurBusinessLine(draft.contact1))) missing.push('a valid customer phone')
    if (draft.contact2.trim() && (!localContactDigits(draft.contact2) || isOurBusinessLine(draft.contact2))) missing.push('a valid alternate phone')
    if (pairConflict) missing.push('check the existing order first. Use the add-on option for an extra item')
    if (aiPending) missing.push('the current conversation check')
    if (pairUnverified) missing.push('verification of the last save')
  }
  // A review only applies to these exact prices, customer details and latest conversation.
  const reviewKey = pair && basket && !missing.length && !readOnly
    ? JSON.stringify([thread.key, thread.updatedAt, thread.adId, thread.productId, customerMessages?.length, customerMessages?.slice(-3),
        draft, business, pair, basket]) : null
  const reviewedBoth = Boolean(reviewKey && reviewed === reviewKey)
  useEffect(() => { setReviewed(key => key === reviewKey ? key : null) }, [reviewKey])
  const uncertainPair = () => {
    const error = 'Could not verify both products. Check the order history before trying again.'
    onOperationChange(state => ({ ...state, pairUnverified: true }))
    void mutateRecord().catch(() => {})
    return { ok: false, error }
  }

  const submit = async (manualPair = false): Promise<{ ok: boolean; error?: string; dateMoved?: { from: string; to: string } }> => {
    if (created) return { ok: true }
    if (pair && (!manualPair || !reviewedBoth || !basket || pairUnverified)) return { ok: false, error: 'Review both products in Quick order before saving.' }
    if (missing.length || !product) return { ok: false, error: `Still need: ${missing.join(', ')}` }
    if (saving || submitting.current) return { ok: false, error: 'An order is already being created.' }
    submitting.current = true
    setSaving(true)
    try {
      const res = await fetch('/api/extension', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: draft.customerName.trim(),
          contact1: draft.contact1.trim(),
          contact2: draft.contact2.trim(),
          region: draft.region,
          products: basket ? basket.lines.map(line => line.name).join(' + ') : product.name,
          qty: basket ? basket.lines.reduce((sum, line) => sum + line.qty, 0) : draft.qty,
          amount: basket ? basket.total : amount,
          ...(pair && basket ? { quickPairId: pair.requestId, productLines: basket.lines, adProductId: thread.productId === product.id ? product.id : undefined } : {}),
          deliveryDate: draft.deliveryDate || undefined,
          notes: draft.notes.trim(),
          // Ties the order back to the ad that produced the lead, so the
          // campaign gets credit for the sale without anyone typing an id.
          adId: pair && thread.productId !== product.id ? undefined : thread.adId ?? undefined,
          pageCode: business,
          salesType: draft.salesType,
          // The faulty unit the rider collects, and the delivered order it came
          // from; the server re-checks that order belongs to this phone.
          returnProduct: isExchange ? product.name : isTradeIn ? (exchangeOf ? composeReturnLine(exchangeOf.products ?? '', Math.max(1, exchangeOf.qty ?? 1)) : returnItem) : undefined,
          // Manual trade-in (no past order on this number): the credit the agent typed; the server settles with it.
          tradeInCredit: isTradeIn && !exchangeOf ? Math.max(0, Number(manualCredit) || 0) : undefined,
          sourceDeliveryId: isFollowUp ? draft.sourceDeliveryId ?? exchangeOf?.id ?? undefined : undefined,
          // Trade-in: the server reads the credit off the source row and settles
          // against this catalogue value; the amount above is display only.
          outValue: isTradeIn ? outValue : undefined,
          returnQty: isTradeIn && exchangeOf ? Math.max(1, exchangeOf.qty ?? 1) : undefined,
          // Links the row to the order it rides with; the server re-checks that
          // order is still open on this phone before accepting the link.
          parentDeliveryId: addingTo?.id,
        }),
      })
      const json = (await res.json()) as {
        success: boolean
        error?: string
        proformaLink?: string | null
        proformaLinks?: {id: string; products: string; url: string}[]
        orderIds?: string[]
        entryCount?: number
        deliveryDate?: string
        deliveryDateLifted?: string | null
      }
      if (pair && (res.status >= 500 || typeof json.success !== 'boolean')) return uncertainPair()
      if (!json.success) {
        setReviewed(null)
        setSubmitError(json.error ?? 'Unknown error')
        toast({
          title: 'Order not created',
          description: json.error ?? 'Unknown error',
          variant: 'destructive',
        })
        return { ok: false, error: json.error ?? 'Unknown error' }
      }
      setSubmitError(null)
      if (pair && basket) {
        const receipt = pairReceipt(json, pair.requestId, draft.deliveryDate, basket, products)
        if (!receipt) return uncertainPair()
        const result = { proformaLink: null, pair: receipt }
        onOperationChange(state => ({ ...state, pair: undefined, created: result }))
        onOrderCreated(result)
        void mutateRecord().catch(() => {})
        toast({ title: 'Both products saved', description: `${rupees(receipt.total)} · ${deliveryDayLabel(receipt.deliveryDate)}. Review your reply before sending.` })
        return { ok: true }
      }
      const result = { proformaLink: json.proformaLink ?? null }
      setCreated(result)
      onOrderCreated(result)
      // The server lifted a stale / too-early date to the rule's first delivery day: the agent must tell the client.
      const dateMoved = typeof json.deliveryDateLifted === 'string' && typeof json.deliveryDate === 'string'
        ? { from: json.deliveryDateLifted, to: json.deliveryDate } : undefined
      if (dateMoved) {
        toast({
          title: `Delivery moved to ${dateMoved.to}`,
          description: `${dateMoved.from} is before the first delivery day the rule allows (the cut-off has passed or the vans had left). The confirmation now says ${dateMoved.to}.`,
          variant: 'destructive',
        })
      }
      toast({
        title: isExchange ? 'Exchange created' : isTradeIn ? 'Trade-in created' : addingTo ? 'Added to order' : 'Order created',
        description: isExchange
          ? `${product.name} replacement for ${draft.customerName} - the rider collects the faulty unit`
          : isTradeIn
            ? `${draft.qty} × ${product.name} for ${draft.customerName} - the rider collects ${exchangeOf?.products?.trim() || 'the delivered item'}; ${amount > 0 ? `collects Rs ${amount.toLocaleString('en-GB')}` : amount < 0 ? `pays back Rs ${Math.abs(amount).toLocaleString('en-GB')}` : 'nothing to collect'}`
            : addingTo ? `${product.name} rides with ${addingTo.products?.trim() || 'the open order'} for ${draft.customerName}` : `${product.name} for ${draft.customerName}`,
      })
      return { ok: true, dateMoved }
    } catch (e) {
      if (pair) return uncertainPair()
      const error = e instanceof Error ? e.message : 'Network error'
      toast({ title: 'Order not created', description: error, variant: 'destructive' })
      return { ok: false, error }
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  if (controller) {
    controller.current = { readyToCreate: !pair && !created && missing.length === 0 && Boolean(product), created: Boolean(created), missing, submit: () => submit(), pendingAmendments: picked, quantityBlock: quantity.block, applyAmendments }
  }

  if (created?.pair) {
    const receipt = created.pair
    const reply = pairMessage(receipt)
    return (
      <aside className="flex h-full min-h-0 w-full flex-col gap-4 overflow-y-auto border-l border-border p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-primary"><Check className="size-4" />Both products saved</h3>
        <p className="text-sm">{draft.customerName} · {draft.region} · {deliveryDayLabel(receipt.deliveryDate)}</p>
        {receipt.lines.map(line => (
          <div key={line.productId} className="space-y-1 rounded-lg border p-3 text-sm">
            <div className="font-medium">{line.name}</div>
            <div className="text-xs text-muted-foreground">{line.label} · {rupees(line.amount)}</div>
            <a className="inline-block py-1.5 text-xs text-primary underline" href={line.url} target="_blank" rel="noopener noreferrer">View proforma</a>
          </div>
        ))}
        <p className="flex items-center justify-between font-semibold">Total <span>{rupees(receipt.total)}</span></p>
        <Button variant="outline" disabled={readOnly || Boolean(messageText.trim())} onClick={() => onOrderCreated(created)}>
          Use both in reply
        </Button>
        <p className="text-xs text-muted-foreground">{messageText.trim() && !messageText.includes(reply)
          ? 'Your draft was kept. Clear it to use the confirmation for both items.'
          : 'Saving does not send a message. Check both items before sending.'}</p>
        <Button variant="ghost" disabled={readOnly || Boolean(messageText.trim())} onClick={() => onOperationChange(beginAnotherOrder)}>New order for this customer</Button>
      </aside>
    )
  }

  return (
    <aside className="flex h-full min-h-0 w-full shrink-0 flex-col overflow-hidden border-l border-border">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <PackagePlus className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <h3 className="flex-1 text-sm font-semibold">Quick order</h3>
        {aiPending ? (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            Reading
          </span>
        ) : null}
      </div>

      <fieldset disabled={Boolean(pair && (saving || pairUnverified || readOnly))} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {/* What we already know about this number: past orders and, critically,
            any order still in flight - the guard against two agents raising the
            same order. Falls back to the WhatsApp number until the phone fills. */}
        <CustomerOrderHistory
          exchangeOfId={exchangeOfId}
          phone={draft.contact1}
          waId={thread.channel === 'whatsapp' ? thread.recipientId : null}
          draft={draft}
          localityNotInList={prefill?.localityNotInList ?? false}
          differentCustomer={differentCustomer}
          addingToId={addingTo?.id ?? null}
          sameAsOpen={sameAsOpen}
          onInsertReceipt={onInsertReceipt}
        />

        {/* This reply changes an order that already exists. Ticked items are
            written to that order the moment Send is pressed, so the rider never
            keeps the old day or the old address. Anything the message only ASKS
            about stays unticked with the reason. */}
        {amendments.length ? (
          <div className="flex flex-col gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5">
            <p className="text-xs font-medium">
              {quantity.warning ? 'Review changes to the open order' : 'Sending this updates the open order'}
              {amendTarget?.deliveryDate ? ` of ${deliveryDayLabel(amendTarget.deliveryDate)}` : ''}
            </p>
            {quantity.warning && <p role="status" className="text-xs">{quantity.warning}</p>}
            <ul className="flex flex-col gap-1.5">
              {amendments.map((a) => (
                <li key={a.field} className="flex items-start gap-2">
                  <Checkbox
                    id={`qo-amend-${a.field}`}
                    className="mt-0.5"
                    disabled={a.field === 'qty' && Boolean(quantity.warning)}
                    checked={isPicked(a)}
                    onCheckedChange={(value) => setAmendChoice((state) => ({ ...state, [a.field]: value === true }))}
                  />
                  <Label htmlFor={`qo-amend-${a.field}`} className="cursor-pointer text-xs font-normal leading-relaxed text-pretty">
                    {amendmentLabel(a.field)}:{' '}
                    <span className="text-muted-foreground line-through">
                      {a.field === 'deliveryDate' ? deliveryDayLabel(a.from) : a.from}
                    </span>{' '}
                    <span className="font-medium">
                      {a.field === 'deliveryDate' ? deliveryDayLabel(String(a.value)) : a.to}
                    </span>
                    {a.hold ? <span className="text-muted-foreground"> — not ticked: {a.hold}</span> : null}
                  </Label>
                </li>
              ))}
            </ul>
            {picked.length || quantity.block ? null : (
              <p className="text-xs text-muted-foreground text-pretty">
                Nothing is ticked, so the order stays as it is and only the message goes out.
              </p>
            )}
          </div>
        ) : null}

        {/* An order weeks past its day is still "pending" only because nobody
            marked it delivered. Say so, so the agent knows this reply does not
            rewrite it - and that Deliveries needs a tick. */}
        {!created && !isFollowUp && staleOpen.length ? (
          <p className="text-xs leading-relaxed text-muted-foreground text-pretty">
            {staleOpen.length === 1
              ? `${staleOpen[0].deliveryDate ? `The ${deliveryDayLabel(staleOpen[0].deliveryDate)} order` : 'An undated order'} (${staleOpen[0].products ?? 'no product'}) is still marked pending but is over a week old, so this reply starts a new order and leaves it as it is.`
              : `${staleOpen.length} orders over a week old are still marked pending; this reply starts a new order and leaves them as they are.`}
          </p>
        ) : null}

        {/* Say plainly what the AI could not resolve. A blank field with no
            explanation reads as a bug; this reads as a decision to confirm. */}
        {unmatched?.product || unmatched?.locality ? (
          <p className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs leading-relaxed text-pretty">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" />
            <span>
              The customer said
              {unmatched.product ? ` "${unmatched.product}"` : ''}
              {unmatched.product && unmatched.locality ? ' and' : ''}
              {unmatched.locality ? ` "${unmatched.locality}"` : ''}
              {', which does not match the catalogue. Pick the right one below.'}
            </span>
          </p>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="qo-name">Customer name</Label>
          <Input
            id="qo-name"
            value={draft.customerName}
            onChange={(e) => set('customerName', e.target.value)}
            placeholder="Full name"
          />
        </div>

        <div className="flex gap-2">
          <div className="flex flex-1 flex-col gap-1.5">
            <Label htmlFor="qo-c1">Phone</Label>
            <Input
              id="qo-c1"
              value={draft.contact1}
              onChange={(e) => set('contact1', e.target.value)}
              placeholder="5xxx xxxx"
              inputMode="tel"
            />
          </div>
          <div className="flex flex-1 flex-col gap-1.5">
            <Label htmlFor="qo-c2">Alt. phone</Label>
            <Input
              id="qo-c2"
              value={draft.contact2}
              onChange={(e) => set('contact2', e.target.value)}
              placeholder="Optional"
              inputMode="tel"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label id="qo-type-label">Type</Label>
          <div role="radiogroup" aria-labelledby="qo-type-label" className="flex gap-1.5">
            {(['sale', 'exchange', 'trade_in'] as const).map((type) => (
              <Button
                key={type}
                type="button"
                role="radio"
                disabled={Boolean(pair) && type !== 'sale'}
                aria-checked={draft.salesType === type}
                variant={draft.salesType === type ? 'default' : 'outline'}
                size="sm"
                onClick={() => onChange({ ...draft, salesType: type, sourceDeliveryId: type === 'sale' ? null : draft.sourceDeliveryId }, 'salesType')}
              >
                {type === 'sale' ? 'Sale' : type === 'exchange' ? 'Exchange' : 'Trade-in'}
              </Button>
            ))}
          </div>
          {followUpUnconfirmed ? (
            <div role="alert" className="flex flex-col gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5">
              <p className="text-xs font-medium text-amber-600 dark:text-amber-400">
                {`The AI set this as ${isExchange ? 'an EXCHANGE (Rs 0, faulty unit comes back)' : 'a TRADE-IN'}. Held until you confirm.`}
              </p>
              <div className="flex gap-1.5">
                <Button type="button" size="sm" variant="outline" onClick={() => onChange({ ...draft, salesType: 'sale', sourceDeliveryId: null }, 'salesType')}>
                  {"No, it's a sale"}
                </Button>
                <Button type="button" size="sm" onClick={() => onChange({ ...draft }, 'salesType')}>
                  {isExchange ? 'Yes, exchange' : 'Yes, trade-in'}
                </Button>
              </div>
            </div>
          ) : null}
          {isExchange ? (
            <p className="text-xs text-muted-foreground">Replacement at no charge; the rider brings the new unit and takes the faulty one back.</p>
          ) : null}
          {isTradeIn ? (
            <p className="text-xs text-muted-foreground">
              {exchangeOf
                ? `A different item goes out; the rider collects ${exchangeOf.products?.trim() || 'the delivered item'} and Rs ${exchangeOf.amount.toLocaleString('en-GB')} they paid for it is credited.`
                : 'A different item goes out in place of one already delivered. No past order found on this number - name the item coming back and what the client paid for it.'}
            </p>
          ) : null}
          {isTradeIn && !exchangeOf ? (
            <div className="grid grid-cols-[1fr_7rem] gap-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="qo-return-item" className="text-xs">Item coming back</Label>
                <Input id="qo-return-item" value={manualReturnItem || noteTradeIn} onChange={(e) => setManualReturnItem(e.target.value)} placeholder="e.g. Geemy nose trimmer" className="h-9" />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="qo-credit" className="text-xs">Paid before (Rs)</Label>
                <Input id="qo-credit" type="number" inputMode="numeric" min={0} value={manualCredit} onChange={(e) => setManualCredit(e.target.value)} placeholder="0" className="h-9" />
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="qo-product">{pair ? 'First product' : 'Product'}</Label>
          <OrderProductSelect id="qo-product" disabled={Boolean(pair)} products={products} value={draft.productId ?? ''} onChange={(id) => set('productId', id)} />
          {product && offerLabel(product) ? (
            <p className="text-xs text-primary">{paidSize ? offerLabel(product).replace(' for ', ' sets for ') : offerLabel(product)}</p>
          ) : null}
        </div>

        <div className="flex gap-2">
          <div className="flex w-[110px] flex-col gap-1.5">
            <Label htmlFor="qo-qty">{pair && product ? pairUnitLabel(product) : paidSize ? `Sets of ${paidSize}` : 'Quantity'}</Label>
            <Input
              id="qo-qty"
              type="number"
              min={1}
              max={MAX_QUICK_ORDER_QTY}
              value={pair ? pair.firstQty || '' : checkSets ? '' : draft.qty}
              disabled={checkSets}
              placeholder={checkSets ? 'Check' : undefined}
              onChange={(e) => pair ? editPair({ ...pair, firstQty: Number(e.target.value) }) :
                chooseQuantity(Math.min(MAX_QUICK_ORDER_QTY, Math.max(1, Number(e.target.value) || 1)))}
            />
          </div>
          <div className="flex flex-1 flex-col gap-1.5">
            <Label htmlFor="qo-date">Delivery date</Label>
            <Input
              id="qo-date"
              type="date"
              value={draft.deliveryDate}
              onChange={(e) => set('deliveryDate', e.target.value)}
              aria-invalid={Boolean(closedDay)}
            />
          </div>
        </div>
        {checkSets && product && (
          <div role="status" className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
            <p>{setReview?.confirmed
              ? 'Check the latest set count before saving.'
              : `Check with the customer before saving. Do they want ${paidSize} pieces or ${paidSize} sets?`}</p>
            {(setReview?.confirmed && setReview.confirmed <= MAX_QUICK_ORDER_QTY ? [setReview.confirmed] : [1, paidSize]).map(n => (
              <Button type="button" key={n} variant="outline" size="sm" className="w-full"
                disabled={readOnly || saving || aiPending} onClick={() => chooseQuantity(n)}>
                {`${n} ${n === 1 ? 'set' : 'sets'} · ${n * paidSize} pieces · ${rupees(priceFor(product, n))}`}
              </Button>
            ))}
          </div>
        )}
        {pair ? (
          <div className="space-y-2 rounded-xl border border-primary/25 bg-primary/5 p-3">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="qo-second">Second product</Label>
              <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={() => editPair()}>Remove</Button>
            </div>
            <OrderProductSelect id="qo-second" products={products.filter(p => p.id !== draft.productId)}
              value={pair.second.productId} onChange={id => editPair({ ...pair, second: { productId: id, qty: 1 } })} />
            <div className="flex items-end gap-3">
              <div className="flex w-[110px] flex-col gap-1.5">
                <Label htmlFor="qo-second-qty">{second ? pairUnitLabel(second) : 'Quantity'}</Label>
                <Input id="qo-second-qty" type="number" min={1} max={MAX_QUICK_ORDER_QTY} disabled={!second}
                  value={pair.second.qty || ''} onChange={e => editPair({ ...pair, second: { ...pair.second, qty: Number(e.target.value) } })}/>
              </div>
              {second && <span className="pb-2 text-xs text-primary">{offerLabel(second)}</span>}
            </div>
            <p className="text-xs text-muted-foreground">Same customer, address and delivery day. Count each set or buy-one-get-one offer once.</p>
            {product && pair.firstQty !== initialPairQuantity(product, draft.qty) && (
              <p className="text-xs text-amber-700 dark:text-amber-400">Removing the second product restores the original first quantity of {draft.qty}.</p>
            )}
          </div>
        ) : !created && !isFollowUp && !pairConflict && product ? (
          <Button type="button" variant="outline" className="w-full shrink-0 gap-2 border-dashed text-primary"
            disabled={readOnly || saving || aiPending || checkSets}
            onClick={() => editPair({ requestId: crypto.randomUUID(), firstQty: initialPairQuantity(product, draft.qty), second: { productId: '', qty: 1 } })}>
            <PackagePlus className="size-4" aria-hidden="true" /> Add another product
          </Button>
        ) : null}
        {closedDay ? (
          <p className="flex items-start gap-2 text-xs text-amber-500">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{deliveryDayLabel(draft.deliveryDate)} is {closedDay} - no deliveries. Pick one of the days below.</span>
          </p>
        ) : null}
        {deliveryOptions.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Next delivery days">
            {deliveryOptions.map((d, i) => {
              const active = draft.deliveryDate === d
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => set('deliveryDate', d)}
                  aria-pressed={active}
                  className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                    active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  {deliveryDayLabel(d)}
                  {i === 0 && <span className="sr-only"> (next available)</span>}
                </button>
              )
            })}
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="qo-business">Business</Label>
          <Select value={business} onValueChange={setBusiness}>
            <SelectTrigger id="qo-business">
              <SelectValue placeholder="Which business is this order for?" />
            </SelectTrigger>
            <SelectContent>
              {businesses.map((code) => (
                <SelectItem key={code} value={code}>
                  {code}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!pageCode ? (
            <p className="text-xs text-muted-foreground">
              {thread.channel === 'whatsapp'
                ? 'WhatsApp numbers are not mapped to a business, so pick one.'
                : `No mapping for ${thread.source} - pick the business.`}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="qo-region">Locality</Label>
          <Select value={draft.region} onValueChange={(v) => set('region', v)}>
            <SelectTrigger id="qo-region">
              <SelectValue placeholder="Choose a locality" />
            </SelectTrigger>
            <SelectContent className="max-h-[320px]">
              {regions.map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!created && !draft.region && (addressReview?.status === 'unresolved' || lastDelivery?.addressReusable === false) ? (
            <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
              {addressReview?.status === 'unresolved'
                ? 'Check the delivery area with the customer and select the confirmed locality.'
                : 'The last delivery address may be for that order only. Check the area for this delivery.'}
            </p>
          ) : !created && addressReview?.status === 'check' && draft.region && draft.region === addressReview.locality ? (
            <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
              Confirm {draft.region} with the customer on the delivery call.
            </p>
          ) : null}
          {/* Confirms the parcel will actually be routed, before the order
              exists. A locality with no contractor is the silent failure. */}
          {routing ? (
            <p className="text-xs text-muted-foreground">
              {/* Labelled, because a bare uppercase name in the form reads as a
                  stray value rather than the resolved delivery route. */}
              <span className="text-muted-foreground/70">Routed to </span>
              <span className="text-foreground">{routing.contractor}</span>
              {routing.rider ? ` · ${routing.rider}` : ''}
            </p>
          ) : null}
          {localityCheck ? (
            <div
              role={localityHeld ? 'alert' : 'status'}
              className={`flex flex-col gap-2 rounded-md border p-2.5 ${localityHeld ? 'border-amber-500/40 bg-amber-500/10' : 'border-border bg-muted/40'}`}
            >
              <p className={`text-xs font-medium text-pretty ${localityHeld ? 'text-amber-600 dark:text-amber-400' : 'text-foreground'}`}>
                {localityHeld
                  ? `Check the locality: ${localityCheck.chosen} is in ${localityCheck.chosenDistrict}.`
                  : `${localityCheck.chosen} (${localityCheck.chosenDistrict}) differs from:`}
              </p>
              <ul className="flex flex-col gap-1 text-xs leading-relaxed text-muted-foreground">
                {localityCheck.conflicts.map((c) => (
                  <li key={c.source} className="text-pretty">
                    {c.source === 'customer'
                      ? <>Customer wrote <span className="text-foreground">{`"${c.quote}"`}</span> = {c.locality} ({c.district})</>
                      : c.source === 'ai'
                        ? <>The AI read {c.locality} ({c.district})</>
                        : <>Last delivered here: {c.locality} ({c.district}){c.when ? `, ${deliveryDayLabel(c.when.slice(0, 10))}` : ''}</>}
                  </li>
                ))}
              </ul>
              {localityCheck.suggestion && localityCheck.suggestion !== draft.region ? (
                <div className="flex flex-wrap gap-1.5">
                  <Button type="button" size="sm" onClick={() => set('region', localityCheck.suggestion!)}>
                    Use {localityCheck.suggestion}
                  </Button>
                  {localityHeld ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => setKeptLocality(`${thread.key}|${draft.region}`)}>
                      Keep {localityCheck.chosen}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="qo-notes">Notes</Label>
          <Textarea
            id="qo-notes"
            value={draft.notes}
            onChange={(e) => set('notes', e.target.value)}
            rows={2}
            className="resize-none"
            placeholder="Delivery instructions"
          />
        </div>
      </fieldset>

      <div className={'flex flex-col gap-2 border-t border-border p-4' + (pair ? ' max-h-[50%] shrink-0 overflow-y-auto' : '')}>
        {pair && basket && product && second ? (
          <div aria-live="polite" className="space-y-2 text-sm">
            {basket.lines.map((line, i) => (
              <div key={line.productId} className="flex items-start justify-between gap-2">
                <div className="min-w-0 break-words">{line.name}
                  <div className="text-xs text-muted-foreground">{paidLabel(i ? second : product, line.qty)}</div>
                </div>
                <span className="shrink-0 tabular-nums">{rupees(line.amount)}</span>
              </div>
            ))}
            <div className="flex items-center justify-between border-t pt-2 font-semibold">Total for both
              <span className="text-lg tabular-nums">{rupees(basket.total)}</span>
            </div>
            {reviewedBoth && <div className="rounded-lg bg-primary/5 p-2 text-xs">
              <p className="font-medium">{business} · {draft.customerName} · {draft.contact1}</p>
              <p>{draft.region} · {deliveryDayLabel(draft.deliveryDate)}</p>
              <p className="mt-1">Save both together. Review the reply separately.</p>
            </div>}
          </div>
        ) : !pair && product && !checkSets ? (
          <div className="flex items-baseline justify-between">
            <span className="text-xs text-muted-foreground">
              {draft.qty} × {product.name}{paidSize ? ` · ${draft.qty * paidSize} pieces` : ''}
            </span>
            <span className="flex items-baseline gap-2">
              {saved > 0 ? (
                <span className="text-xs text-muted-foreground line-through tabular-nums">
                  Rs{unit.toLocaleString()}
                </span>
              ) : null}
              <span className="text-lg font-semibold tabular-nums">
                {isExchange
                  ? 'No charge'
                  : isTradeIn
                    ? amount > 0 ? `Collect Rs${amount.toLocaleString()}` : amount < 0 ? `Pay back Rs${Math.abs(amount).toLocaleString()}` : 'Nothing to collect'
                    : `Rs${amount.toLocaleString()}`}
              </span>
            </span>
          </div>
        ) : null}
        {isExchange && product ? (
          <p className="text-xs text-muted-foreground">Rider collects the faulty {product.name} and hands over the replacement.</p>
        ) : null}
        {isTradeIn && product && tradeIn && exchangeOf ? (
          <p className="text-xs text-muted-foreground">
            Rs{outValue.toLocaleString()} for {draft.qty} × {product.name}, less Rs{tradeIn.credit.toLocaleString()} paid for {exchangeOf.products?.trim() || 'the delivered item'}. Rider collects it back.
          </p>
        ) : null}

        {created ? (
          <div className="flex flex-col gap-2">
            <p className="flex items-center gap-1.5 text-xs text-primary">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              {isExchange ? 'Exchange created' : isTradeIn ? 'Trade-in created' : 'Order created'}
            </p>
            {created.proformaLink ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(created.proformaLink!)
                  toast({ title: 'Proforma link copied' })
                }}
              >
                <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                Copy proforma link
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => onOperationChange(beginAnotherOrder)}>New order for this customer</Button>
          </div>
        ) : (
          <>
            {previousCreated?.proformaLink ? <a href={previousCreated.proformaLink} target="_blank" rel="noopener noreferrer" className="text-center text-xs underline">View previous order confirmation</a> : null}
            {previousCreated?.pair?.lines.map(line => <a key={line.productId} href={line.url} target="_blank" rel="noopener noreferrer" className="text-center text-xs underline">Previous proforma · {line.name}</a>)}
            <Button onClick={() => pair && !reviewedBoth ? setReviewed(reviewKey) : void submit(Boolean(pair))} disabled={missing.length > 0 || saving || readOnly}>
              {saving ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="mr-1.5 h-4 w-4" aria-hidden="true" />
              )}
              {saving ? (addingTo ? 'Adding...' : 'Creating...') : pair ? reviewedBoth ? 'Save both products' : 'Review both products' : isExchange ? 'Create exchange' : isTradeIn ? 'Create trade-in' : addingTo ? 'Add to open order' : 'Create order'}
            </Button>
            {readOnly ? (
              <p role="status" className="text-center text-xs text-amber-600 dark:text-amber-400">
                {readOnlyReason || 'Another agent has this lead.'} Take over the lead to raise the order.
              </p>
            ) : pairUnverified ? (
              <p role="alert" className="text-xs font-medium text-amber-700 dark:text-amber-400">Save unverified. Check both products in order history before reloading. Do not submit a second order.</p>
            ) : submitError ? (
              <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-center text-xs font-medium text-destructive">
                Not created: {submitError}
              </p>
            ) : missing.length ? (
              <p className="text-center text-xs text-muted-foreground">
                Still need: {missing.join(', ')}
              </p>
            ) : addingTo && product ? (
              <p className="text-center text-xs text-muted-foreground">
                Rides with {addingTo.products?.trim() || 'the open order'}
                {addingTo.deliveryDate ? ` on ${deliveryDayLabel(addingTo.deliveryDate)}` : ''} · order total becomes Rs {(openTotal + amount).toLocaleString('en-GB')}
              </p>
            ) : null}
          </>
        )}
      </div>
    </aside>
  )
}
