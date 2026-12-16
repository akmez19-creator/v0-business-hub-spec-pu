'use client'

import Link from 'next/link'
import { ArrowUpRight, MessageSquare, ClipboardList, X } from 'lucide-react'
import { phoneLookup } from '@/lib/admin-account-panel/browser'

import { useState, useEffect, useRef } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Search, Phone, MapPin, AlertTriangle, Loader2, ChevronDown } from 'lucide-react'
import {
  searchClientsForAgent,
  getClientOrders,
  type AgentClientResult,
  type AgentEntry,
  type ClientOrder,
} from '@/lib/agent-actions'
import { AgentOrderEditor } from '@/components/dashboard/agent-order-editor'

function formatTime(iso: string) {
  // Entries are timestamped in UTC but the agents work in Mauritius, so the
  // clock has to be rendered in their timezone or an 08:31 entry reads 04:31.
  return new Date(iso).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Indian/Mauritius',
  })
}

/**
 * The marketing agent's home: an order search, not a client database. The
 * agent finds ONE customer by phone or name, sees that customer's orders and
 * can amend a pending one (every change is logged for the owner). Ratings,
 * lifetime sales and the bulk client list stay with admin and manager.
 */
export function MarketingAgentHome({
  agentName,
  initialEntries,
}: {
  agentName: string
  initialEntries: AgentEntry[]
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<AgentClientResult[]>([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)

  // Guards against out-of-order responses: a slow request for "kim" must not
  // overwrite the results of the newer "kimberley" the agent has since typed.
  const requestId = useRef(0)

  const [openPhone, setOpenPhone] = useState<string | null>(null)
  const [orders, setOrders] = useState<ClientOrder[]>([])
  const [loadingOrders, setLoadingOrders] = useState(false)

  const orderId = useRef(0)
  const selected = useRef<string | null>(null)
  const [orderError, setOrderError] = useState(false)
  const [searchError, setSearchError] = useState(false)
  const [retry, setRetry] = useState(0)
  const searchInput = useRef<HTMLInputElement>(null)

  async function refreshOrders(phone: string) {
    if (selected.current !== phone) return
    const id = ++orderId.current
    setLoadingOrders(true)
    setOrderError(false)
    try {
      const next = await phoneLookup('orders', phone, () => getClientOrders(phone))
      if (id === orderId.current) setOrders(next)
    } catch {
      if (id === orderId.current) setOrderError(true)
    } finally {
      if (id === orderId.current) setLoadingOrders(false)
    }
  }

  function selectClient(phone: string | null) {
    orderId.current++
    selected.current = phone
    setOpenPhone(phone)
    setOrders([])
    if (phone) void refreshOrders(phone)
  }

  function changeQuery(value: string) {
    requestId.current++
    selectClient(null)
    setResults([])
    setSearched(false)
    setSearchError(false)
    setSearching(value.trim().length >= 2)
    setQuery(value)
  }

  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) return
    const id = ++requestId.current
    setSearching(true)
    setSearchError(false)
    const timer = setTimeout(async () => {
      try {
        const found = await phoneLookup('clients', q, () => searchClientsForAgent(q))
        if (id !== requestId.current) return
        setResults(found)
        setSearched(true)
      } catch {
        if (id === requestId.current) setSearchError(true)
      } finally {
        if (id === requestId.current) setSearching(false)
      }
    }, 300)
    return () => { clearTimeout(timer); requestId.current++ }
  }, [query, retry])

  return (
    <div className="mx-auto max-w-[1280px] [overflow-wrap:anywhere]">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 sm:mb-7">
        <div>
          <p className="text-sm font-medium text-[#a5c5c9]">Hi, {agentName}</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Order desk</h1>
        </div>
        <Link href="/dashboard/inbox" prefetch={false} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#a7edd1] px-4 text-sm font-semibold text-[#12382f] hover:bg-[#c5f8e5]">
          <MessageSquare size={17} aria-hidden="true" />Open inbox<ArrowUpRight size={16} aria-hidden="true" />
        </Link>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:gap-6">
      <Card className="min-w-0 gap-4 rounded-2xl border-[#30464f] bg-[#14262e] py-5">
        <CardHeader className="gap-2 px-4 sm:px-6">
          <CardTitle className="flex items-center gap-2 text-lg"><Search size={19} className="text-[#a7edd1]" aria-hidden="true" />Find an order</CardTitle>
          <CardDescription className="text-[#b0c7cf]">Search by customer name or phone number.</CardDescription>
        </CardHeader>
        <CardContent className="px-4 sm:px-6">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-[#9cb5be]" aria-hidden="true" />
            <Input
              ref={searchInput}
              value={query}
              onChange={(e) => changeQuery(e.target.value)}
              placeholder="5xxx xxxx or customer name"
              className="h-13 border-[#49616a] bg-[#0d1c23] pl-11 pr-16 text-base placeholder:text-[#9db5be] focus-visible:ring-[#a7edd1]/40"
              aria-label="Search orders by phone number or customer name"
            />
            {searching && (
              <Loader2 className="absolute right-11 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-[#abc2cc]" aria-hidden="true" />
            )}
          {query && <button type="button" aria-label="Clear search" className="absolute right-0 top-0 grid h-full w-11 place-items-center" onClick={() => { changeQuery(''); searchInput.current?.focus() }}><X size={18} /></button>}
          </div>
          {searchError && <p role="alert" className="mt-3 text-sm">Customer search failed. <button className="underline" onClick={() => setRetry(n => n + 1)}>Try again</button></p>}
          {query.trim().length > 0 && query.trim().length < 2 && (
            <p className="mt-3 text-sm text-[#abc2cc]">Keep typing to search.</p>
          )}

          {searched && results.length === 0 && !searching && (
            <div className="mt-4 rounded-lg border border-border p-4">
              <p className="text-sm font-medium">{`No customer found for "${query.trim()}"`}</p>
              <p className="mt-1 text-sm text-[#abc2cc]">
                Check the spelling or <Link href="/dashboard/inbox" className="underline">open the inbox</Link> to create an order.
              </p>
            </div>
          )}

          {results.length > 0 && (
            <ul className="mt-4 flex flex-col gap-2">
              {results.map((c) => {
                const open = openPhone === c.phone
                return (
                  <li key={c.id} className="rounded-lg border border-[#334953] bg-[#0e1c24] p-3">
                    <button
                      type="button"
                      onClick={() => selectClient(open ? null : c.phone)}
                      aria-expanded={open}
                      className="flex w-full flex-wrap items-start justify-between gap-2 text-left"
                    >
                      <div className="min-w-0">
                        <span className="font-medium">{c.name || 'Unnamed customer'}</span>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#abc2cc]">
                          <span className="flex items-center gap-1">
                            <Phone className="h-3 w-3" aria-hidden="true" />
                            {c.phone}
                          </span>
                          {c.region && (
                            <span className="flex items-center gap-1">
                              <MapPin className="h-3 w-3" aria-hidden="true" />
                              {c.region}
                            </span>
                          )}
                          <span>
                            {c.total_orders} past order{c.total_orders === 1 ? '' : 's'}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {c.open_orders > 0 && (
                          <span className="flex items-center gap-1 rounded-md bg-warning/10 px-2 py-1 text-xs font-semibold text-warning">
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            {c.open_orders} open
                          </span>
                        )}
                        <ChevronDown
                          className={`h-4 w-4 text-[#abc2cc] transition-transform ${open ? 'rotate-180' : ''}`}
                          aria-hidden="true"
                        />
                      </div>
                    </button>

                    {open && (
                      <div className="mt-3 flex flex-col gap-2 border-t border-border pt-3">
                        {loadingOrders ? (
                          <p className="flex items-center gap-2 py-2 text-sm text-[#abc2cc]">
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> Loading orders...
                          </p>
                        ) : orderError ? (
                          <p role="alert">Orders could not load. <button className="underline" onClick={() => void refreshOrders(c.phone)}>Try again</button></p>
                        ) : orders.length === 0 ? (
                          <p className="py-2 text-sm text-[#abc2cc]">No orders on record for this customer.</p>
                        ) : (
                          orders.map((o) => (
                            <AgentOrderEditor key={o.id} order={o} onDone={() => refreshOrders(c.phone)} />
                          ))
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          <p className="mt-4 text-xs leading-relaxed text-[#a3bdc5]">Changes are recorded with your name and reason.</p>
        </CardContent>
      </Card>

      <Card className="min-w-0 gap-4 rounded-2xl border-[#30464f] bg-[#112129] py-5">
        <CardHeader className="gap-2 px-4 sm:px-6">
          <CardTitle className="flex items-center gap-2 text-lg"><ClipboardList size={19} className="text-sky-300" aria-hidden="true" />My orders today<span className="rounded-full bg-sky-300/10 px-2.5 py-1 text-sm text-sky-200">{initialEntries.length}</span></CardTitle>
          <Link href="/dashboard/activity" prefetch={false} className="inline-flex w-fit items-center gap-1 text-sm text-sky-200 hover:underline">View activity <ArrowUpRight size={15} aria-hidden="true" /></Link>
        </CardHeader>
        <CardContent className="px-4 sm:px-6">
          {initialEntries.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#39515a] px-3 py-6 text-center text-sm text-[#b0c7cf]">Orders you create today will appear here.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {initialEntries.map((e) => (
                <li
                  key={e.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#334953] bg-[#0e1c24] p-3"
                >
                  <div className="min-w-0">
                    <p className="font-medium">{e.customer_name || 'No name'}</p>
                    <p className="text-sm text-[#abc2cc]">
                      {e.products || 'No products'}
                      {e.locality ? ` - ${e.locality}` : ''}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-medium">Rs {Number(e.amount || 0).toLocaleString()}</p>
                    <p className="text-xs capitalize text-[#abc2cc]">
                      {e.status} - {formatTime(e.created_at)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      </div>
    </div>
  )
}
