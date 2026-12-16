'use client'

import { useState, useMemo, useEffect } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { cn } from '@/lib/utils'
import {
  Banknote, CheckCircle2, RotateCcw, AlertTriangle, Package, Users, ChevronRight, Eye, EyeOff
} from 'lucide-react'

interface ContractorCashTotal {
  id: string
  name: string
  photoUrl: string | null
  pendingCash: number
  pendingDates: number
}

interface CMSItem {
  id: string
  delivery_date: string
  contractor_id: string | null
  contractor_name: string
  contractor_photo_url: string | null
  products: string | null
  qty: number
  stock_verified: boolean
}

interface Props {
  contractorCashTotals: ContractorCashTotal[]
  cmsItems: CMSItem[]
  outstanding: number | null
}

function fmtRs(n: number | undefined | null) { return `Rs ${(n || 0).toLocaleString()}` }

// Format cash with asterisks when hidden
function fmtRsHidden() { return 'Rs *****' }

export function StorekeeperModule({ contractorCashTotals, cmsItems, outstanding }: Props) {
  const [showCash, setShowCash] = useState(false)
  useEffect(() => {
    if (!showCash) return
    const timer = window.setTimeout(() => setShowCash(false), 5000)
    return () => window.clearTimeout(timer)
  }, [showCash])

  // Calculate CMS returns by contractor
  const cmsReturnsByContractor = useMemo(() => {
    const map = new Map<string, { name: string; photoUrl: string | null; pendingReturns: number }>()
    for (const item of cmsItems) {
      const cKey = item.contractor_id || 'unknown'
      if (!map.has(cKey)) {
        map.set(cKey, { name: item.contractor_name, photoUrl: item.contractor_photo_url, pendingReturns: 0 })
      }
      if (!item.stock_verified) {
        map.get(cKey)!.pendingReturns += item.qty
      }
    }
    return map
  }, [cmsItems])

  // Calculate pending totals for display
  const pendingTotals = useMemo(() => {
    let pendingCash = 0
    let pendingReturns = 0
    for (const c of contractorCashTotals) {
      pendingCash += c.pendingCash
    }
    for (const [, data] of cmsReturnsByContractor) {
      pendingReturns += data.pendingReturns
    }
    return { pendingCash, pendingReturns }
  }, [contractorCashTotals, cmsReturnsByContractor])

  // Merge contractors with pending cash and/or pending returns into one list
  const mergedContractors = useMemo(() => {
    const map = new Map<string, {
      id: string
      name: string
      photoUrl: string | null
      pendingCash: number
      pendingDates: number
      pendingReturns: number
    }>()

    // Add contractors with pending cash
    for (const c of contractorCashTotals) {
      map.set(c.id, {
        id: c.id,
        name: c.name,
        photoUrl: c.photoUrl,
        pendingCash: c.pendingCash,
        pendingDates: c.pendingDates,
        pendingReturns: 0,
      })
    }

    // Add/merge contractors with pending returns
    for (const [id, data] of cmsReturnsByContractor.entries()) {
      if (data.pendingReturns > 0) {
        if (map.has(id)) {
          map.get(id)!.pendingReturns = data.pendingReturns
        } else {
          map.set(id, {
            id,
            name: data.name,
            photoUrl: data.photoUrl,
            pendingCash: 0,
            pendingDates: 0,
            pendingReturns: data.pendingReturns,
          })
        }
      }
    }

    // Sort by total pending (cash + returns count)
    return [...map.values()].sort((a, b) => (b.pendingCash + b.pendingReturns) - (a.pendingCash + a.pendingReturns))
  }, [contractorCashTotals, cmsReturnsByContractor])

  // For summary counts
  const uncollectedContractors = contractorCashTotals
  const contractorsWithReturns = mergedContractors.filter(c => c.pendingReturns > 0)

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-2 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight md:text-2xl">Store dashboard</h1>
        <Link href="/dashboard/storekeeper/round" className="inline-flex min-h-11 items-center gap-1 rounded-xl border border-[#36545e] px-3 text-sm text-[#a7edd1]">View rounds <ChevronRight size={16} /></Link>
      </div>
      <nav aria-label="Dispatch tasks" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[['Calls','open-orders'],['Assign riders','assign-day'],['Opening stock','opening-stock'],['Rider sheets','stock-out']].map(([label, path]) =>
          <Link key={path} prefetch={false} className="flex min-h-12 items-center justify-between rounded-xl bg-[#19313b] px-3 text-sm font-medium text-[#d1e9ef] hover:bg-[#254751]" href={'/dashboard/storekeeper/' + path}>{label}<ChevronRight size={15} /></Link>)}
      </nav>
      {outstanding !== 0 && <Link href="/dashboard/storekeeper/shortages" className="flex items-center gap-2 rounded-xl border border-amber-400/30 p-3 text-sm text-amber-300">
        <AlertTriangle size={17} />Open shortages · {outstanding === null ? 'Check balance' : showCash ? fmtRs(outstanding) : fmtRsHidden()}<ChevronRight className="ml-auto" size={16} />
      </Link>}
      <div className="grid grid-cols-2 gap-3">
        <div className={cn(
          "glass-card min-w-0 rounded-2xl p-3 sm:p-4 border",
          pendingTotals.pendingCash > 0 ? "border-amber-500/40 bg-amber-500/5" : "border-emerald-500/40 bg-emerald-500/5"
        )}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Banknote className={cn("w-5 h-5", pendingTotals.pendingCash > 0 ? "text-amber-400" : "text-emerald-400")} />
              <span className="text-xs text-slate-300">Cash due</span>
            </div>
            <button type="button" aria-label={showCash ? 'Hide cash' : 'Show cash for five seconds'} onClick={() => setShowCash(value => !value)} className="p-1.5 rounded-lg hover:bg-white/10 active:scale-95 transition-all">
              {showCash ? <EyeOff className="w-4 h-4 text-muted-foreground" /> : <Eye className="w-4 h-4 text-muted-foreground" />}
            </button>
          </div>
          <div className={cn("break-words text-lg sm:text-2xl font-bold", pendingTotals.pendingCash > 0 ? "text-amber-400" : "text-emerald-400")}>
            {showCash ? fmtRs(pendingTotals.pendingCash) : fmtRsHidden()}
          </div>
          <div className="text-xs text-muted-foreground mt-1">
            {uncollectedContractors.length} contractor{uncollectedContractors.length !== 1 ? 's' : ''} pending
          </div>
        </div>

        <div className={cn(
          "glass-card min-w-0 rounded-2xl p-3 sm:p-4 border",
          pendingTotals.pendingReturns > 0 ? "border-violet-500/40 bg-violet-500/5" : "border-emerald-500/40 bg-emerald-500/5"
        )}>
          <div className="flex items-center gap-2 mb-2">
            <RotateCcw className={cn("w-5 h-5", pendingTotals.pendingReturns > 0 ? "text-violet-400" : "text-emerald-400")} />
            <span className="text-xs text-slate-300">Back tonight</span>
          </div>
          <div className={cn("break-words text-lg sm:text-2xl font-bold", pendingTotals.pendingReturns > 0 ? "text-violet-400" : "text-emerald-400")}>
            {pendingTotals.pendingReturns} units
          </div>
          <div className="text-xs text-muted-foreground mt-1">
            {contractorsWithReturns.length} contractor{contractorsWithReturns.length !== 1 ? 's' : ''} pending
          </div>
        </div>
      </div>

      {/* All clear message */}
      {pendingTotals.pendingCash === 0 && pendingTotals.pendingReturns === 0 && outstanding === 0 && (
        <div className="glass-card rounded-2xl p-6 border border-emerald-500/40 bg-emerald-500/5 text-center">
          <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto mb-3" />
          <div className="font-bold text-lg text-emerald-400">All Clear!</div>
          <div className="text-sm text-muted-foreground mt-1">All cash collected & returns verified</div>
        </div>
      )}

      {/* Merged Contractors List - each card opens the contractor's EVENING FLOW */}
      <div>
        <h2 className="font-semibold">Contractor check-in</h2>
        <p className="mt-1 text-sm text-slate-300">Choose a contractor to review results, settle returns and payments, then prepare the next load.</p>
      </div>
      {mergedContractors.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 px-1">
            <Users className="w-4 h-4 text-muted-foreground" />
            <span className="font-bold text-sm">Contractors</span>
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {mergedContractors.map(c => (
              <Link key={c.id} href={`/dashboard/storekeeper/evening/${c.id}`} className="block glass-card rounded-xl p-3 active:scale-[0.99] transition-all">
                <div className="flex items-center gap-3">
                  {c.photoUrl ? (
                    <Image src={c.photoUrl} alt={c.name} width={40} height={40} className="w-10 h-10 rounded-xl object-cover shrink-0" />
                  ) : (
                    <div className="w-10 h-10 rounded-xl bg-muted/30 flex items-center justify-center shrink-0">
                      <Users className="w-5 h-5 text-muted-foreground" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="font-bold text-sm truncate">{c.name}</div>
                    <div className="flex flex-wrap items-center gap-2 mt-1.5">
                      {c.pendingCash > 0 && (
                        <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-400 text-xs font-bold">
                          <Banknote className="w-3.5 h-3.5 shrink-0" />
                          <span>{showCash ? fmtRs(c.pendingCash) : fmtRsHidden()}</span>
                        </span>
                      )}
                      {c.pendingReturns > 0 && (
                        <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-violet-500/20 text-violet-400 text-xs font-bold">
                          <Package className="w-3.5 h-3.5 shrink-0" />
                          <span>{c.pendingReturns} back tonight</span>
                        </span>
                      )}
                      <span className="text-[11px] text-primary">Round flow</span>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

    </div>
  )
}
