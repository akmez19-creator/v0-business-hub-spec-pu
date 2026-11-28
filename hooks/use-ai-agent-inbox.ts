'use client'

import { useCallback, useEffect, useMemo } from 'react'
import useSWR from 'swr'
import { HOLD_LABELS, businessOfThread, type HoldReason, type InboxAiView, type ThreadSignals } from '@/lib/inbox-ai-agent/contract'
import { followupChip, type FollowupChip } from '@/lib/inbox-autopilot/followup-chip'
import type { LeadMessage } from '@/lib/inbox/lead-actions'

/** Under the 2-minute presence window the runtime honours, with room for a slow request. */
const HEARTBEAT_MS = 45_000

/**
 * While a person holds a lead's composer in a visible tab, the AI Agent keeps
 * its hands off it. Posted on selection and every 45s; a hidden tab stops
 * beating, so a lead left open overnight does not stay reserved. The caller
 * passes null while the AI is answering the lead (AI first): looking is not
 * holding, and a look must not stop the AI.
 */
export function useAiAgentHeartbeat(threadKey: string | null) {
  useEffect(() => {
    if (!threadKey) return
    let cancelled = false
    const beat = () => {
      if (cancelled || document.visibilityState !== 'visible') return
      void fetch('/api/inbox/ai-agent', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'presence', threadKey }),
        keepalive: true,
      }).catch(() => {})
    }
    beat()
    const id = window.setInterval(beat, HEARTBEAT_MS)
    document.addEventListener('visibilitychange', beat)
    return () => {
      cancelled = true
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', beat)
    }
  }, [threadKey])
}

export type AiHeldSignal = { reason: HoldReason | null; label: string; detail: string | null; at: string }
export type AiSendSignal = ThreadSignals['sent'][string][number]

type SignalsResponse = Partial<InboxAiView> & { error?: string }

const EMPTY_HELD: ThreadSignals['held'] = {}
const EMPTY_SENT: ThreadSignals['sent'] = {}

const fetcher = async (url: string): Promise<SignalsResponse> => {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) return {}
  return (await res.json()) as SignalsResponse
}

/**
 * The AI's recent verdicts for the inbox - a hold on a thread (the queue chip
 * while the customer is still waiting), its sends (the bubble label and the
 * line above the composer) - plus where it is live and when it last ran, which
 * the AI-first rule (lib/inbox-ai-agent/ai-first.ts) reads. Polls only while
 * the inbox is in front; `view` and `heldFor` keep their identity between
 * polls so the queue memos do not churn.
 */
export function useAiAgentSignals(active: boolean) {
  const { data } = useSWR<SignalsResponse>(active ? '/api/inbox/ai-agent/threads' : null, fetcher, {
    refreshInterval: active ? 15_000 : 0,
    revalidateOnFocus: active,
    dedupingInterval: 5_000,
  })
  const held = data?.held ?? EMPTY_HELD
  const sent = data?.sent ?? EMPTY_SENT
  const sentIds = useMemo(() => {
    const ids = new Set<string>()
    for (const list of Object.values(sent)) for (const s of list) if (s.providerMessageId) ids.add(s.providerMessageId)
    return ids
  }, [sent])

  /** The hold that concerns the customer's CURRENT message - gone as soon as the thread moves on. */
  const heldFor = useCallback((threadKey: string, updatedAt: string | null): AiHeldSignal | null => {
    const h = held[threadKey]
    if (!h) return null
    const at = Date.parse(h.at)
    const moved = updatedAt ? Date.parse(updatedAt) : Number.NaN
    if (Number.isFinite(at) && Number.isFinite(moved) && Math.floor(at / 1000) < Math.floor(moved / 1000)) return null
    return { reason: h.reason, label: h.reason ? HOLD_LABELS[h.reason] : 'held', detail: h.detail, at: h.at }
  }, [held])

  const followups = data?.followups
  /** The "Re-attack" chip for a quiet customer's row; null when the ladder is off for the business. */
  const reattackFor = useCallback((thread: { key: string; channel: string; pageId: string | null; phoneNumberId?: string | null; updatedAt: string | null }, now: number): FollowupChip | null => {
    if (!followups || (thread.channel !== 'messenger' && thread.channel !== 'whatsapp')) return null
    const business = businessOfThread({ channel: thread.channel, pageId: thread.pageId, phoneNumberId: thread.phoneNumberId ?? null })
    if (!business) return null
    return followupChip({ signal: followups.threads[thread.key] ?? null, ladderOn: followups.on[business.code] === true, updatedAt: thread.updatedAt, now })
  }, [followups])

  return {
    active: data?.active === true,
    /** The whole payload, same reference until the next poll changes it. */
    view: data ?? null,
    heldFor,
    sentIds,
    sentOn: (threadKey: string): AiSendSignal[] => sent[threadKey] ?? [],
    reattackFor,
    /** Follow-ups sent today per business code, for the queue header. */
    reattacksToday: followups?.sentToday ?? null,
    reattackOn: followups ? Object.values(followups.on).some(Boolean) : false,
  }
}

/** Did the AI send this bubble? By provider id first, else the same text within two minutes of a recorded send. */
export function isAiMessage(message: Pick<LeadMessage, 'id' | 'text' | 'createdAt' | 'fromBusiness'>, sentIds: Set<string>, sends: AiSendSignal[]): boolean {
  if (!message.fromBusiness) return false
  if (sentIds.has(message.id)) return true
  if (!message.createdAt || !message.text.trim()) return false
  const at = Date.parse(message.createdAt)
  return sends.some((s) => s.text && s.text.trim() === message.text.trim() && Math.abs(Date.parse(s.at) - at) < 2 * 60_000)
}
