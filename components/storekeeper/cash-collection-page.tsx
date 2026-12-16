'use client'

import { useState, useMemo, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import { cn } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import {
  Banknote, ArrowLeft, CheckCircle2, Loader2,
  Calendar, ChevronLeft, ChevronRight, Store
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'

// Mauritius currency - notes and coins
const NOTES_HIGH = [2000, 1000, 500, 200] as const
const NOTES_LOW = [100, 50, 25] as const
const COINS = [20, 10, 5, 1] as const
const ALL_DENOMS = [...NOTES_HIGH, ...NOTES_LOW, ...COINS] as const

const DENOM_COLORS: Record<number, { bg: string; text: string }> = {
  2000: { bg: 'from-purple-600 to-purple-800', text: 'text-white' },
  1000: { bg: 'from-red-500 to-red-700', text: 'text-white' },
  500: { bg: 'from-green-500 to-green-700', text: 'text-white' },
  200: { bg: 'from-blue-500 to-blue-700', text: 'text-white' },
  100: { bg: 'from-orange-500 to-orange-700', text: 'text-white' },
  50: { bg: 'from-teal-500 to-teal-700', text: 'text-white' },
  25: { bg: 'from-pink-500 to-pink-700', text: 'text-white' },
  20: { bg: 'from-yellow-400 to-amber-500', text: 'text-amber-900' },
  10: { bg: 'from-gray-300 to-gray-500', text: 'text-gray-800' },
  5: { bg: 'from-amber-500 to-orange-600', text: 'text-amber-900' },
  1: { bg: 'from-slate-300 to-slate-500', text: 'text-gray-800' },
}

function fmtRs(n: number) { return `Rs ${n.toLocaleString()}` }

function fmtDate(d: string) {
  const dt = new Date(d + 'T00:00:00')
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1)
  if (dt.getTime() === today.getTime()) return 'Today'
  if (dt.getTime() === yesterday.getTime()) return 'Yesterday'
  return dt.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}

interface Delivery {
  id: string
  index_no?: string
  customer_name: string
  payment_cash: number
  delivery_date: string
  rider_id?: string
  rider_name?: string
  contractor_id: string | null
  cash_collected: boolean
  contractor_cash_denoms?: Record<string, number> | null
  contractor_cash_counted?: number
  contractor_cash_counted_at?: string | null
}

interface Contractor {
  id: string
  name: string
  photo_url: string | null
}

interface Props {
  userId: string
  deliveries: Delivery[]
  contractors: Contractor[]
  availableDates: string[]
  selectedDate: string
  /** What was already collected on the selected day (counted at the store), so the cards cover the whole day. */
  collected?: { expected: number; counted: number; contractors: number }
}

export function CashCollectionPage({ userId, deliveries, contractors, availableDates, selectedDate, collected = { expected: 0, counted: 0, contractors: 0 } }: Props) {
  const router = useRouter()
  const [currentDate, setCurrentDate] = useState(selectedDate)
  const [activeContractor, setActiveContractor] = useState<string | null>(null)

  // Get contractor map
  const contractorMap = useMemo(() => {
    const map = new Map<string, Contractor>()
    for (const c of contractors) map.set(c.id, c)
    return map
  }, [contractors])

  // Group deliveries by date
  const deliveriesByDate = useMemo(() => {
    const map = new Map<string, Delivery[]>()
    for (const d of deliveries) {
      const date = d.delivery_date
      if (!map.has(date)) map.set(date, [])
      map.get(date)!.push(d)
    }
    return map
  }, [deliveries])

  // Current date deliveries
  const currentDeliveries = deliveriesByDate.get(currentDate) || []
  
  // Group by contractor for current date
  const contractorGroups = useMemo(() => {
    const map = new Map<string, { contractor: Contractor | null; deliveries: Delivery[]; expectedTotal: number; contractorCounted: number; hasContractorCount: boolean }>()
    for (const d of currentDeliveries) {
      const cid = d.contractor_id || 'unknown'
      if (!map.has(cid)) {
        map.set(cid, {
          contractor: contractorMap.get(cid) || null,
          deliveries: [],
          expectedTotal: 0,
          contractorCounted: 0,
          hasContractorCount: false
        })
      }
      const group = map.get(cid)!
      group.deliveries.push(d)
      group.expectedTotal += Number(d.payment_cash || 0)
      // Check if contractor has counted (contractor_cash_counted_at is set means counted)
      // contractor_cash_counted can be 0 for batch items, so check the timestamp instead
      if (d.contractor_cash_counted_at) {
        group.hasContractorCount = true
        // Only add if > 0 (first delivery has total, others have 0)
        if (d.contractor_cash_counted && d.contractor_cash_counted > 0) {
          group.contractorCounted += Number(d.contractor_cash_counted)
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => b.expectedTotal - a.expectedTotal)
  }, [currentDeliveries, contractorMap])

  // Total expected (from delivery payment_cash) and contractor counted totals
  const toCollectExpected = currentDeliveries.reduce((sum, d) => sum + Number(d.payment_cash || 0), 0)
  const toCollectCounted = contractorGroups.reduce((sum, g) => sum + g.contractorCounted, 0)
  // The cards cover the WHOLE day: cash still to collect plus what was already collected and counted. They used to
  // read "Expected Rs 0 / Not yet" on a day that was fully collected, right above its Rs 118,000 of collections.
  const totalExpected = toCollectExpected + collected.expected
  const totalContractorCounted = toCollectCounted + collected.counted
  const collectedContractors = collected.contractors + contractorGroups.filter(g => g.hasContractorCount).length
  const hasAnyContractorCount = collectedContractors > 0
  // Short / over compares only the contractors who have actually been counted: one still to count is not a shortage.
  const countedExpected = collected.expected + contractorGroups.filter(g => g.hasContractorCount).reduce((n, g) => n + g.expectedTotal, 0)
  const countedDifference = totalContractorCounted - countedExpected
  const dealsLabel = `${currentDeliveries.length} to collect${collected.contractors ? ` · ${collected.contractors} collected` : ''}`

  // Date navigation
  const dateIndex = availableDates.indexOf(currentDate)
  const canPrev = dateIndex < availableDates.length - 1
  const canNext = dateIndex > 0

  const goToPrevDate = () => {
    if (canPrev) {
      const newDate = availableDates[dateIndex + 1]
      setCurrentDate(newDate)
      router.push(`/dashboard/storekeeper/cash-collection?date=${newDate}`)
    }
  }

  const goToNextDate = () => {
    if (canNext) {
      const newDate = availableDates[dateIndex - 1]
      setCurrentDate(newDate)
      router.push(`/dashboard/storekeeper/cash-collection?date=${newDate}`)
    }
  }

  // Show counting sheet for a contractor
  if (activeContractor) {
    const group = contractorGroups.find(g => g.contractor?.id === activeContractor)
    if (group) {
      return (
        <CountingSheet
          userId={userId}
          contractor={group.contractor!}
          deliveries={group.deliveries}
          totalExpected={group.expectedTotal}
          contractorCounted={group.contractorCounted}
          hasContractorCount={group.hasContractorCount}
          date={currentDate}
          onBack={() => setActiveContractor(null)}
          onSuccess={() => {
            // Re-render the server layout too, so the "Rs X pending" chip drops immediately.
            router.refresh()
            // Navigate to stock-in (returns) page after collection
            router.push(`/dashboard/storekeeper/stock-in?contractor=${activeContractor}`)
          }}
        />
      )
    }
  }

  return (
    <div className="p-4 space-y-4">
      {/* Date Navigation Header */}
      <div className="flex items-center justify-between">
        <button
          onClick={goToPrevDate}
          disabled={!canPrev}
          className={cn(
            "w-10 h-10 rounded-xl flex items-center justify-center transition-all",
            canPrev ? "bg-muted hover:bg-muted/80" : "opacity-30"
          )}
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        
        <div className="text-center">
          <div className="flex items-center justify-center gap-2">
            <Calendar className="w-4 h-4 text-muted-foreground" />
            <span className="font-bold">{fmtDate(currentDate)}</span>
          </div>
          <div className="text-xs text-muted-foreground">{currentDate}</div>
        </div>
        
        <button
          onClick={goToNextDate}
          disabled={!canNext}
          className={cn(
            "w-10 h-10 rounded-xl flex items-center justify-center transition-all",
            canNext ? "bg-muted hover:bg-muted/80" : "opacity-30"
          )}
        >
          <ChevronRight className="w-5 h-5" />
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3">
        <Card className="border-amber-500/30">
          <CardContent className="py-3 px-4">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Expected</p>
            <p className="text-xl font-bold text-amber-500">{fmtRs(totalExpected)}</p>
            <p className="text-[9px] text-muted-foreground">{dealsLabel}</p>
          </CardContent>
        </Card>
        <Card className={cn("border", hasAnyContractorCount ? "border-blue-500/30" : "border-muted")}>
          <CardContent className="py-3 px-4">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Contractor Counted</p>
            <p className={cn("text-xl font-bold", hasAnyContractorCount ? "text-blue-500" : "text-muted-foreground")}>
              {hasAnyContractorCount ? fmtRs(totalContractorCounted) : 'Not yet'}
            </p>
            <p className="text-[9px] text-muted-foreground">{collectedContractors} contractors</p>
          </CardContent>
        </Card>
      </div>

      {/* Difference Alert */}
      {hasAnyContractorCount && countedDifference !== 0 && (
        <Card className={cn("border", countedDifference < 0 ? "border-red-500/50 bg-red-500/5" : "border-blue-500/50 bg-blue-500/5")}>
          <CardContent className="py-2 px-4">
            <p className={cn("text-xs font-medium", countedDifference < 0 ? "text-red-500" : "text-blue-500")}>
              {countedDifference < 0
                ? `Short by ${fmtRs(-countedDifference)}`
                : `Over by ${fmtRs(countedDifference)}`}
            </p>
          </CardContent>
        </Card>
      )}

      {/* Contractor List */}
      <div className="space-y-3">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Contractors</p>
        
        {contractorGroups.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center">
              <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto mb-3" />
              <p className="font-medium">All Collected</p>
              <p className="text-xs text-muted-foreground mt-1">No pending cash for this date</p>
            </CardContent>
          </Card>
        ) : (
          contractorGroups.map((group) => (
            <button
              key={group.contractor?.id || 'unknown'}
              onClick={() => group.contractor && setActiveContractor(group.contractor.id)}
              className="w-full text-left"
            >
              <Card className={cn(
                "border transition-all hover:border-amber-500/50",
                group.hasContractorCount && "border-blue-500/30 bg-blue-500/5"
              )}>
                <CardContent className="py-3 px-4">
                  <div className="flex items-center gap-3">
                    {/* Avatar */}
                    <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center overflow-hidden">
                      {group.contractor?.photo_url ? (
                        <Image
                          src={group.contractor.photo_url}
                          alt={group.contractor.name}
                          width={48}
                          height={48}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Store className="w-6 h-6 text-muted-foreground" />
                      )}
                    </div>
                    
                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold truncate">{group.contractor?.name || 'Unknown'}</p>
                      <p className="text-xs text-muted-foreground">{group.deliveries.length} deliveries</p>
                    </div>
                    
                    {/* Amount */}
                    <div className="text-right">
                      {group.hasContractorCount ? (
                        <>
                          <p className="text-lg font-bold text-blue-500">{fmtRs(group.contractorCounted)}</p>
                          {group.contractorCounted !== group.expectedTotal && (
                            <p className={cn("text-[10px]", group.contractorCounted < group.expectedTotal ? "text-red-500" : "text-emerald-500")}>
                              {group.contractorCounted < group.expectedTotal ? 'Short' : 'Over'}: {fmtRs(Math.abs(group.expectedTotal - group.contractorCounted))}
                            </p>
                          )}
                          <p className="text-[9px] text-muted-foreground line-through">{fmtRs(group.expectedTotal)}</p>
                        </>
                      ) : (
                        <>
                          <p className="text-lg font-bold text-amber-500">{fmtRs(group.expectedTotal)}</p>
                          <p className="text-[10px] text-muted-foreground">Not counted yet</p>
                        </>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </button>
          ))
        )}
      </div>
    </div>
  )
}

/** - / count / + for one note or coin, used when the storekeeper counts himself. */
function DenomStepper({ denom, count, onBump, onSet, small = false }: { denom: number; count: number; onBump: (d: number, by: number) => void; onSet: (d: number, value: string) => void; small?: boolean }) {
  return (
    <div className="flex items-center justify-center gap-1">
      <button type="button" onClick={() => onBump(denom, -1)} disabled={count === 0} className={cn("flex shrink-0 items-center justify-center rounded-md bg-black/25 font-black disabled:opacity-30", small ? "h-6 w-6 text-sm" : "h-7 w-7 text-base")} aria-label={`One less Rs ${denom}`}>−</button>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        value={count === 0 ? '' : count}
        placeholder="0"
        onChange={(e) => onSet(denom, e.target.value)}
        aria-label={`Number of Rs ${denom}`}
        className={cn("min-w-0 rounded-md bg-black/20 text-center font-black outline-none placeholder:opacity-50 focus:ring-2 focus:ring-white/40 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none", small ? "h-6 w-8 text-sm" : "h-7 w-10 text-lg")}
      />
      <button type="button" onClick={() => onBump(denom, 1)} className={cn("flex shrink-0 items-center justify-center rounded-md bg-black/25 font-black", small ? "h-6 w-6 text-sm" : "h-7 w-7 text-base")} aria-label={`One more Rs ${denom}`}>+</button>
    </div>
  )
}

// Counting Sheet Component
function CountingSheet({
  userId,
  contractor,
  deliveries,
  totalExpected,
  contractorCounted,
  hasContractorCount,
  date,
  onBack,
  onSuccess
}: {
  userId: string
  contractor: Contractor
  deliveries: Delivery[]
  totalExpected: number
  contractorCounted: number
  hasContractorCount: boolean
  date: string
  onBack: () => void
  onSuccess: () => void
}) {
  const supabase = createClient()
  
  // Get contractor's pre-counted denominations
  const contractorDenoms = useMemo(() => {
    const result: Record<number, number> = {}
    for (const d of ALL_DENOMS) result[d] = 0
    
    const denomDelivery = deliveries.find(d => d.contractor_cash_denoms && typeof d.contractor_cash_denoms === 'object')
    if (denomDelivery?.contractor_cash_denoms) {
      for (const d of ALL_DENOMS) {
        const key = `denomination_${d}`
        result[d] = Number(denomDelivery.contractor_cash_denoms[key] || 0)
      }
    }
    return result
  }, [deliveries])
  
  const contractorTotal = ALL_DENOMS.reduce((t, d) => t + d * contractorDenoms[d], 0)
  
  const [saving, setSaving] = useState(false)

  // UNCOUNTED DAY (owner, 2 Dec): Kavish handed over a day's cash the contractor
  // never counted in the app, so "To collect" was Rs 0 and Collect stayed grey -
  // the storekeeper had no way to log money he was holding. When the contractor
  // has not counted, the storekeeper counts it here, note by note.
  const selfCount = !hasContractorCount
  const [ownDenoms, setOwnDenoms] = useState<Record<number, number>>(() => Object.fromEntries(ALL_DENOMS.map((d) => [d, 0])) as Record<number, number>)
  const bump = (d: number, by: number) => setOwnDenoms((prev) => ({ ...prev, [d]: Math.max(0, (prev[d] || 0) + by) }))
  const setCount = (d: number, value: string) => {
    const n = Number.parseInt(value, 10)
    setOwnDenoms((prev) => ({ ...prev, [d]: Number.isFinite(n) && n > 0 ? Math.min(n, 9999) : 0 }))
  }
  const denoms = selfCount ? ownDenoms : contractorDenoms
  const ownTotal = ALL_DENOMS.reduce((t, d) => t + d * (ownDenoms[d] || 0), 0)

  // Contractor counted: his count, read-only. Not counted: the storekeeper's own count.
  const counted = selfCount ? ownTotal : contractorCounted
  // Compare against expected amount
  const diff = counted - totalExpected

  const handleSave = async () => {
    // A shortage can be collected DELIBERATELY: the missing amount is recorded against the rider with his
    // promise ("Divesh returns it tonight"). An OVERAGE is collected too (owner, 9 Nov: "counting over - take it
    // into account"): the surplus is recorded on the session, never blocked and never silently absorbed.
    let shortageNote: string | null = null
    if (diff > 0) {
      const why = window.prompt(`Counted Rs ${diff.toLocaleString()} MORE than expected. Collect it and record the surplus?\n\nNote where it comes from if known (e.g. "client paid Rs 500 for Rs 475"), or leave empty:`)
      if (why === null) return
      shortageNote = `SURPLUS Rs ${diff.toLocaleString()} collected: ${why.trim() || 'origin to be checked against the deliveries of the day'}`
    }
    if (diff < 0) {
      const promise = window.prompt(`Short by Rs ${Math.abs(diff).toLocaleString()}. Collect anyway and record the missing amount against the rider?\n\nWrite the agreement (e.g. "Divesh returns it tonight"), or Cancel:`)
      if (promise === null) return
      shortageNote = `SHORTAGE Rs ${Math.abs(diff).toLocaleString()} acknowledged: ${promise.trim() || 'to be settled by the rider'}`
    }

    setSaving(true)
    try {
      const ids = deliveries.map(d => d.id)
      
      // Mark deliveries as collected
      const { error } = await supabase.from('deliveries').update({
        cash_collected: true,
        cash_collected_at: new Date().toISOString(),
        cash_collected_by: userId,
      }).in('id', ids)

      if (error) throw error

      // Save the collection session with the notes and coins actually counted:
      // the contractor's, or the storekeeper's own when the contractor did not count.
      const denomsFormatted: Record<string, number> = {}
      for (const [denom, count] of Object.entries(denoms)) {
        denomsFormatted[`denomination_${denom}`] = count as number
      }
      const countNote = selfCount ? 'Counted at the store by the storekeeper (the contractor had not counted)' : null

      const { error: sessionError } = await supabase.from('cash_collection_sessions').insert({
        contractor_id: contractor.id,
        collection_date: date,
        expected_cash: totalExpected,
        collected_cash: counted,
        ...denomsFormatted,
        collected_by: userId,
        status: diff === 0 ? 'matched' : diff > 0 ? 'over' : 'short',
        shortage: diff < 0 ? Math.abs(diff) : 0,
        notes: [countNote, shortageNote].filter(Boolean).join(' | ') || null,
      })
      // The cash is already marked collected above; a failed record is reported, not undone.
      if (sessionError) console.error('Cash count record not saved:', sessionError.message)

      onSuccess()
    } catch (err) {
      console.error('Save error:', err)
      alert('Failed to save. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="p-4 pb-32 space-y-4">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="w-10 h-10 rounded-xl bg-muted hover:bg-muted/80 flex items-center justify-center"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="flex-1">
          <div className="font-bold text-lg">{contractor.name}</div>
          <div className="text-xs text-muted-foreground">
            {hasContractorCount ? (
              <>
                Contractor counted: <span className="text-blue-500 font-semibold">{fmtRs(contractorCounted)}</span>
                {contractorCounted !== totalExpected && (
                  <span className="text-red-500 ml-1">({contractorCounted < totalExpected ? '-' : '+'}{fmtRs(Math.abs(totalExpected - contractorCounted))})</span>
                )}
              </>
            ) : (
              <>Expected: <span className="text-amber-500 font-semibold">{fmtRs(totalExpected)}</span></>
            )}
            <span className="mx-1">•</span>
            {fmtDate(date)}
          </div>
        </div>
      </div>

      {/* Contractor Pre-Count Banner */}
      {hasContractorCount && (
        <Card className={cn(
          "border",
          contractorCounted === totalExpected ? "border-emerald-500/50 bg-emerald-500/10" : "border-amber-500/50 bg-amber-500/10"
        )}>
          <CardContent className="py-3 px-4">
            <div className="flex items-center gap-2">
              <CheckCircle2 className={cn("w-5 h-5", contractorCounted === totalExpected ? "text-emerald-500" : "text-amber-500")} />
              <div>
                <p className="text-xs font-medium">Contractor Counted (To Collect)</p>
                <p className={cn("text-lg font-bold", contractorCounted === totalExpected ? "text-emerald-500" : "text-amber-500")}>
                  {fmtRs(contractorCounted)}
                </p>
                {contractorCounted !== totalExpected && (
                  <p className="text-[10px] text-muted-foreground">Expected was {fmtRs(totalExpected)}</p>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {selfCount && (
        <Card className="border border-amber-500/50 bg-amber-500/10">
          <CardContent className="py-3 px-4">
            <p className="text-xs font-semibold text-amber-500">Not counted by the contractor - count it here</p>
            <p className="text-[11px] text-muted-foreground">Enter how many of each note and coin you received. Expected for this day: {fmtRs(totalExpected)}.</p>
          </CardContent>
        </Card>
      )}

      {/* Status Card */}
      <Card className={cn(
        "border-2",
        diff === 0 ? "border-emerald-500" : diff > 0 ? "border-blue-500" : "border-amber-500"
      )}>
        <CardContent className="py-4 px-5">
          <div className="flex justify-between items-center">
            <div>
              <p className="text-[10px] text-muted-foreground uppercase">To Collect</p>
              <p className={cn(
                "text-3xl font-black",
                diff === 0 ? "text-emerald-500" : diff > 0 ? "text-blue-500" : "text-amber-500"
              )}>
                {fmtRs(counted)}
              </p>
            </div>
            <div className="text-right">
              <p className="text-[10px] text-muted-foreground uppercase">vs Expected</p>
              <p className={cn(
                "text-xl font-bold",
                diff === 0 ? "text-emerald-500" : diff > 0 ? "text-blue-500" : "text-amber-500"
              )}>
                {diff === 0 ? 'MATCH' : diff > 0 ? `+${fmtRs(diff)}` : fmtRs(diff)}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Contractor's Denomination Breakdown - Read Only View */}
      <div className="space-y-5">
        {/* Notes Section */}
        <div className="relative">
          {/* Section Header */}
          <div className="flex items-center gap-3 mb-3">
            <div className="h-px flex-1 bg-gradient-to-r from-transparent via-emerald-500/50 to-transparent" />
            <div className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/30">
              <Banknote className="w-4 h-4 text-emerald-400" />
              <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider">Notes</span>
            </div>
            <div className="h-px flex-1 bg-gradient-to-r from-transparent via-emerald-500/50 to-transparent" />
          </div>
          
          {/* Notes Grid - High Value */}
          <div className="grid grid-cols-4 gap-2 mb-2">
            {NOTES_HIGH.map(d => {
              const count = denoms[d] || 0
              const hasCount = count > 0
              return (
                <div key={d} className={cn(
                  "relative rounded-xl p-3 text-center transition-all",
                  "bg-gradient-to-br border",
                  DENOM_COLORS[d].bg,
                  DENOM_COLORS[d].text,
                  hasCount ? "border-white/30 shadow-lg" : selfCount ? "border-white/20" : "border-white/10 opacity-40"
                )}>
                  <p className="text-[10px] font-medium opacity-70 mb-0.5">
                    {d >= 1000 ? `Rs ${d/1000}K` : `Rs ${d}`}
                  </p>
                  {selfCount ? <DenomStepper denom={d} count={count} onBump={bump} onSet={setCount} /> : <p className="text-2xl font-black">{count}</p>}
                  {hasCount && (
                    <p className="text-[9px] opacity-60 mt-0.5">= {fmtRs(d * count)}</p>
                  )}
                </div>
              )
            })}
          </div>
          
          {/* Notes Grid - Low Value */}
          <div className="grid grid-cols-3 gap-2">
            {NOTES_LOW.map(d => {
              const count = denoms[d] || 0
              const hasCount = count > 0
              return (
                <div key={d} className={cn(
                  "relative rounded-xl p-3 text-center transition-all",
                  "bg-gradient-to-br border",
                  DENOM_COLORS[d].bg,
                  DENOM_COLORS[d].text,
                  hasCount ? "border-white/30 shadow-lg" : selfCount ? "border-white/20" : "border-white/10 opacity-40"
                )}>
                  <p className="text-[10px] font-medium opacity-70 mb-0.5">Rs {d}</p>
                  {selfCount ? <DenomStepper denom={d} count={count} onBump={bump} onSet={setCount} /> : <p className="text-2xl font-black">{count}</p>}
                  {hasCount && (
                    <p className="text-[9px] opacity-60 mt-0.5">= {fmtRs(d * count)}</p>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* Coins Section */}
        <div className="relative">
          {/* Section Header */}
          <div className="flex items-center gap-3 mb-3">
            <div className="h-px flex-1 bg-gradient-to-r from-transparent via-amber-500/50 to-transparent" />
            <div className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-500/10 border border-amber-500/30">
              <div className="w-4 h-4 rounded-full bg-gradient-to-br from-amber-400 to-amber-600 border border-amber-300" />
              <span className="text-xs font-bold text-amber-400 uppercase tracking-wider">Coins</span>
            </div>
            <div className="h-px flex-1 bg-gradient-to-r from-transparent via-amber-500/50 to-transparent" />
          </div>
          
          <div className="grid grid-cols-4 gap-2">
            {COINS.map(d => {
              const count = denoms[d] || 0
              const hasCount = count > 0
              return (
                <div key={d} className={cn(
                  "relative flex flex-col items-center justify-center transition-all",
                  selfCount ? "rounded-xl p-2" : "rounded-full aspect-square",
                  "bg-gradient-to-br border",
                  DENOM_COLORS[d].bg,
                  DENOM_COLORS[d].text,
                  hasCount ? "border-white/30 shadow-lg" : selfCount ? "border-white/20" : "border-white/10 opacity-40"
                )}>
                  <p className="text-[9px] font-medium opacity-70">Rs {d}</p>
                  {selfCount ? <DenomStepper denom={d} count={count} onBump={bump} onSet={setCount} small /> : <p className="text-xl font-black">{count}</p>}
                </div>
              )
            })}
          </div>
        </div>
      </div>

      {/* Save Button - matched collects normally; SHORT is collected with the missing amount recorded against the
          rider; OVER is collected with the surplus recorded on the session (a difference is information, not an error). */}
      <div className="fixed bottom-[calc(58px+env(safe-area-inset-bottom))] md:bottom-0 left-0 right-0 mx-auto max-w-4xl p-4 bg-gradient-to-t from-background via-background to-transparent">
        <button
          onClick={handleSave}
          disabled={saving || counted === 0}
          className={cn(
            "w-full py-4 rounded-2xl font-bold text-lg shadow-lg transition-all",
            counted === 0
              ? "bg-muted text-muted-foreground cursor-not-allowed"
              : diff === 0
                ? "bg-gradient-to-r from-emerald-500 to-emerald-600 text-white active:scale-[0.98]"
                : diff > 0
                  ? "bg-gradient-to-r from-sky-500 to-sky-600 text-white active:scale-[0.98]"
                  : "bg-gradient-to-r from-amber-500 to-amber-600 text-white active:scale-[0.98]"
          )}
        >
          {saving ? (
            <Loader2 className="w-5 h-5 animate-spin mx-auto" />
          ) : diff > 0 ? (
            `Collect ${fmtRs(counted)} (+${fmtRs(diff)} over, recorded)`
          ) : diff < 0 ? (
            `Collect short (${fmtRs(diff)} against rider)`
          ) : (
            `Collect ${fmtRs(counted)}`
          )}
        </button>
      </div>
    </div>
  )
}
