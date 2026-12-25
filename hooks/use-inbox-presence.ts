'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/client'

/**
 * Who else has which lead open right now, and WHO OWNS IT.
 *
 * Two agents answering the same customer at once is the failure this prevents:
 * the customer gets two replies, or two orders. Measured 23 Sep - 170 duplicate
 * deliveries, the recent ones created 2-14 SECONDS apart by different agents.
 * A warning was not enough, because both agents saw it and both carried on, so
 * the lead is now CLAIMED: the first person on it can type, everyone else is
 * read-only until they deliberately take over.
 *
 * Built on Supabase Realtime Presence - nothing is written to a table; a tab
 * that closes or loses its connection drops out of the roster on its own, which
 * is what releases the claim. That failure mode is the safe one: a crashed tab
 * frees the lead rather than locking it forever.
 */
export type InboxViewer = { id: string; name: string; canReviewMessenger?: boolean }
export type PresenceEntry = {
  userId: string
  name: string
  threadKey: string | null
  /** When this agent opened the lead - the first one here holds it. */
  since: number
  /** Set when they took the lead off someone else; the latest takeover wins. */
  claimedAt?: number | null
  /** True while they are actually typing a reply, not merely reading. */
  composing?: boolean
}

const CHANNEL = 'inbox-presence'
/** Typing goes stale on its own, so a tab that stops mid-word does not look busy forever. */
const COMPOSING_IDLE_MS = 8000

/**
 * Who owns a lead, given everyone standing on it.
 *
 * First here wins, so the claim needs no server and no round trip - every tab
 * reaches the same verdict from the same roster. A deliberate takeover beats
 * arrival order, and the newest takeover beats an older one. userId breaks an
 * exact tie so two tabs can never disagree about who is in charge.
 */
export function holderOf(entries: PresenceEntry[]): PresenceEntry | null {
  if (!entries.length) return null
  const claimed = entries.filter((e) => typeof e.claimedAt === 'number')
  if (claimed.length) {
    return [...claimed].sort((a, b) => (b.claimedAt! - a.claimedAt!) || a.userId.localeCompare(b.userId))[0]
  }
  return [...entries].sort((a, b) => (a.since - b.since) || a.userId.localeCompare(b.userId))[0]
}

export function useInboxPresence(viewer: InboxViewer | null, threadKey: string | null) {
  const [roster, setRoster] = useState<PresenceEntry[]>([])
  const channelRef = useRef<RealtimeChannel | null>(null)
  const mine = useRef<PresenceEntry>({ userId: '', name: '', threadKey: null, since: Date.now(), claimedAt: null, composing: false })
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const publish = useCallback(() => {
    const channel = channelRef.current
    if (!channel || channel.state !== 'joined') return
    void channel.track({ ...mine.current })
  }, [])

  useEffect(() => {
    if (!viewer) return
    const client = createClient()
    const channel = client.channel(CHANNEL, { config: { presence: { key: viewer.id } } })
    channelRef.current = channel
    channel
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState<PresenceEntry>()
        const entries: PresenceEntry[] = []
        for (const key of Object.keys(state)) {
          // Several tabs of one user share a key; the newest one speaks for them.
          const newest = [...state[key]].sort((a, b) => b.since - a.since)[0]
          if (newest) entries.push(newest)
        }
        setRoster(entries)
      })
      .subscribe((status) => { if (status === 'SUBSCRIBED') publish() })
    return () => {
      channelRef.current = null
      void client.removeChannel(channel)
    }
  }, [viewer?.id, viewer?.name, publish]) // eslint-disable-line react-hooks/exhaustive-deps

  // Moving to another lead drops any claim and any typing state on the old one.
  useEffect(() => {
    if (!viewer) return
    if (mine.current.threadKey !== threadKey) {
      mine.current = { userId: viewer.id, name: viewer.name, threadKey, since: Date.now(), claimedAt: null, composing: false }
    } else {
      mine.current.userId = viewer.id
      mine.current.name = viewer.name
    }
    publish()
  }, [threadKey, viewer?.id, viewer?.name, publish]) // eslint-disable-line react-hooks/exhaustive-deps

  const here = useMemo(
    () => (threadKey ? roster.filter((e) => e.threadKey === threadKey) : []),
    [roster, threadKey],
  )
  const holder = useMemo(() => holderOf(here), [here])
  // Until the roster has come back, assume the lead is ours: a blank moment at
  // load must not lock out the agent who is already answering.
  const isHolder = !holder || !viewer ? true : holder.userId === viewer.id
  const others = useMemo(() => here.filter((e) => e.userId !== viewer?.id), [here, viewer?.id])

  /** Take the lead off whoever holds it; broadcast immediately so their tab locks. */
  const takeOver = useCallback(() => {
    mine.current = { ...mine.current, claimedAt: Date.now() }
    publish()
  }, [publish])

  /** Called as the agent types, so everyone else sees replying rather than reading. */
  const setComposing = useCallback((value: boolean) => {
    if (idleTimer.current) clearTimeout(idleTimer.current)
    if (mine.current.composing !== value) {
      mine.current = { ...mine.current, composing: value }
      publish()
    }
    if (value) {
      idleTimer.current = setTimeout(() => {
        mine.current = { ...mine.current, composing: false }
        publish()
      }, COMPOSING_IDLE_MS)
    }
  }, [publish])

  useEffect(() => () => { if (idleTimer.current) clearTimeout(idleTimer.current) }, [])

  // Everyone but me, grouped by the lead they have open.
  const byThread = useMemo(() => {
    const map = new Map<string, PresenceEntry[]>()
    for (const entry of roster) {
      if (!entry.threadKey || entry.userId === viewer?.id) continue
      const list = map.get(entry.threadKey) ?? []
      list.push(entry)
      map.set(entry.threadKey, list)
    }
    return map
  }, [roster, viewer?.id])

  const online = useMemo(() => roster.filter((e) => e.userId !== viewer?.id).length, [roster, viewer?.id])

  return { byThread, online, holder, isHolder, others, takeOver, setComposing }
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name
}
