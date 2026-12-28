'use client'

/**
 * The inbox is one screen now.
 *
 * It used to be five tabs - Leads, All messages, Messenger, Comments,
 * WhatsApp - which meant an agent answering one customer moved between a list
 * view, a channel view and a separate tool to raise the order. Everything the
 * channel tabs did (read, reply, filter) is inside Leads, which merges all
 * three channels, so the rail is gone.
 *
 * The one thing Leads cannot absorb is WhatsApp *setup*: pasting a webhook URL
 * into Meta is not lead work. It stays behind a toggle, and only announces
 * itself when a channel is actually unavailable.
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { ArrowLeft, Settings2, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LeadsChannel } from './leads-channel'
import { CoverageCheck } from './coverage-check'
import type { InboxViewer } from '@/hooks/use-inbox-presence'
import type { DeliveryConversation } from '@/lib/inbox/delivery-conversation'
import { WhatsAppChannel } from './whatsapp-channel'
import { readInbox } from './inbox-session'

type ChannelId = 'leads' | 'all' | 'messenger' | 'comments' | 'whatsapp'

type CapabilityState = {
  id: string
  label: string
  available: boolean
  missing: string[]
  reason?: string
}

type CapabilitiesResponse = {
  success: boolean
  channels?: Record<ChannelId, CapabilityState>
  whatsappConfigured?: boolean
  error?: string
}

const fetcher = readInbox

export function InboxWorkspace({ origin, viewer, deliveryConversation, holdThread, showAiManagement = false }: { holdThread?: string | null; showAiManagement?: boolean; origin: string; viewer: InboxViewer | null; deliveryConversation: DeliveryConversation | null }) {
  const [setupOpen, setSetupOpen] = useState(false)
  const [healthOpen, setHealthOpen] = useState(false)
  const [mobileFocused, setMobileFocused] = useState(true)
  const [toolsOpen, setToolsOpen] = useState(false)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1023px)')
    const previous = document.body.style.overflow
    const sync = () => { document.body.style.overflow = mobileFocused && media.matches ? 'hidden' : previous }
    sync()
    media.addEventListener('change', sync)
    return () => { media.removeEventListener('change', sync); document.body.style.overflow = previous }
  }, [mobileFocused])
  const panelRef = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number | null>(null)
  useEffect(() => {
    const measure = () => {
      if (panelRef.current) setHeight(Math.max(360, window.innerHeight - panelRef.current.getBoundingClientRect().top - 16))
    }
    measure()
    window.addEventListener('resize', measure)
    const observer = new ResizeObserver(measure)
    if (panelRef.current?.parentElement) observer.observe(panelRef.current.parentElement)
    return () => { window.removeEventListener('resize', measure); observer.disconnect() }
  }, [])
  const { data: health, error: healthError } = useSWR<{
    success: boolean
    pages: { id: string; name: string; lastMessageAt: string | null; lastWebhookAt: string | null; conversationCount: number; lastWebhookError?: string | null; lastSyncError?: string | null }[]
    messenger?: { lastSyncAt: string | null; lastError: string | null }
    checkedAt: string
  }>('/api/inbox/health', fetcher, { refreshInterval: 60_000, refreshWhenHidden: false })

  // Permissions change only when the token is replaced: no re-check on every tab focus, no retry loop on failure.
  const { data: caps } = useSWR<CapabilitiesResponse>('/api/inbox/capabilities', fetcher, {
    refreshInterval: 15 * 60_000, revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false,
  })

  // Only claim a channel is broken once capabilities have loaded - "unknown"
  // must never render as "needs permission".
  const degraded = Object.values(caps?.channels ?? {}).filter(
    (c) => c && !c.available && c.id !== 'leads' && c.id !== 'all',
  )

  return (
    <div ref={panelRef} style={{ '--inbox-height': height ? `${height}px` : '70dvh' } as CSSProperties} className={`flex min-h-0 flex-col gap-2 bg-background ${mobileFocused ? 'fixed inset-0 z-40 h-dvh px-0 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] lg:static lg:z-auto lg:h-[var(--inbox-height)] lg:px-6 lg:pb-1 lg:pt-0' : 'h-[var(--inbox-height)] px-3 pb-1 md:px-6'}`}>
      <div className="flex shrink-0 items-center justify-between border-b px-3 py-1.5 lg:hidden">
        <button type="button" onClick={() => setMobileFocused((value) => !value)} className="flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={mobileFocused ? 'Exit focused inbox' : 'Expand inbox'}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          <span className="font-semibold">{mobileFocused ? 'Lead Desk' : 'Expand inbox'}</span>
        </button>
        <button type="button" onClick={() => { setToolsOpen((value) => !value); setHealthOpen(false) }} aria-expanded={toolsOpen} aria-controls="mobile-inbox-tools" className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><Settings2 className="size-4" aria-hidden="true" />Tools</button>
      </div>
      {toolsOpen && <nav id="mobile-inbox-tools" aria-label="Inbox tools" className="flex shrink-0 flex-wrap gap-2 border-b px-3 pb-2 lg:hidden">
        <Link href="/dashboard/inbox/confirmations" className="rounded-lg border px-3 py-3 text-sm">Confirmation calls</Link>
        {showAiManagement && <button type="button" onClick={() => { setMobileFocused(false); setToolsOpen(false) }} className="rounded-lg border px-3 py-3 text-sm">AI tools & overview</button>}
      </nav>}
      {healthOpen ? <div className="grid max-h-[35dvh] shrink-0 gap-2 overflow-y-auto rounded-lg border bg-card p-3 text-xs sm:grid-cols-2">
        {health?.pages.map((page) => <div key={page.id}><p className="font-medium">{page.name}</p><p className="mt-1 text-muted-foreground">{page.conversationCount} conversations in history</p><p className="text-muted-foreground">Last received event: {page.lastWebhookAt ? new Date(page.lastWebhookAt).toLocaleString() : 'Not recorded'}</p>{page.lastWebhookError || page.lastSyncError ? <p className="mt-1 text-amber-600 dark:text-amber-400">{page.lastWebhookError || page.lastSyncError}</p> : null}</div>)}
        {health?.messenger?.lastError ? <p className="text-amber-600 dark:text-amber-400 sm:col-span-2">Facebook updates delayed: {health.messenger.lastError}</p> : null}
        <p className="text-muted-foreground sm:col-span-2">This shows received activity, not a live connection test.</p>
        <CoverageCheck />
      </div> : null}
      {degraded.length > 0 ? (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
          <p className="flex-1 text-xs leading-relaxed text-pretty">
            {degraded
              .map((c) =>
                c.missing.length
                  ? `${c.label} needs the ${c.missing.join(' and ')} permission`
                  : `${c.label}: ${c.reason ?? 'unavailable'}`,
              )
              .join('. ')}
            . Some actions may be unavailable. Previously loaded conversations remain visible.
          </p>
        </div>
      ) : null}

      <div className={setupOpen ? 'hidden' : 'flex min-h-0 flex-1 overflow-hidden'}><LeadsChannel holdThread={showAiManagement ? holdThread : null} active={!setupOpen} viewer={viewer} deliveryConversation={deliveryConversation} /></div>
      <div className={setupOpen ? 'flex min-h-0 flex-1 overflow-hidden' : 'hidden'}>
        {setupOpen ? <WhatsAppChannel origin={origin} initialWaId={null} /> : null}
      </div>

      {/* Status and setup share one footer line so the columns above get the height. */}
      <div className={`${toolsOpen || setupOpen ? 'flex' : 'hidden lg:flex'} shrink-0 flex-wrap items-center justify-between gap-2 px-2 text-xs text-muted-foreground lg:px-0`}>
        <div className="flex min-w-0 items-center gap-1">
          <span className="hidden truncate sm:inline">{healthError ? 'Page activity check unavailable' : health ? `${health.pages.length} Pages in inbox history` : 'Checking Page activity…'}</span>
          <Button variant="ghost" size="sm" className="h-8 text-xs sm:h-7" onClick={() => setHealthOpen((value) => !value)} aria-expanded={healthOpen}>{healthOpen ? 'Hide Page activity' : 'Page activity'}</Button>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSetupOpen((v) => !v)}
          className="h-8 gap-1.5 text-xs text-muted-foreground sm:h-7"
        >
          {setupOpen ? (
            <>
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back to leads
            </>
          ) : (
            <>
              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
              WhatsApp setup
            </>
          )}
        </Button>
      </div>
    </div>
  )
}
