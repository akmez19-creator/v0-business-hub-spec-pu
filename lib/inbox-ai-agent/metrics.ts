import { todayInMauritius } from '@/lib/business-date'
import type { ActionRow, AgentChannel, HoldReason } from './contract'

export type DayPoint = { day: string; sent: number; held: number; watched: number; steppedIn: number }

export type Tiles = {
  today: Window
  week: Window
  series: DayPoint[]
}

export type Window = {
  sent: number
  watched: number
  held: number
  failed: number
  /** sent / (sent + held) in Live; watched / (watched + held) while watching. */
  handledShare: number | null
  heldByReason: { reason: HoldReason; count: number }[]
  /** Agents who sent on a thread right after an AI send (before the customer came back). */
  steppedInAfterSend: number
  steppedInRate: number | null
  flagged: number
  /** Median seconds from the customer's message to the reply. */
  aiResponseSeconds: number | null
  agentResponseSeconds: number | null
  /** Watch mode: of the threads an agent answered, how often they said what the AI would have. */
  sameAsAi: Record<AgentChannel | 'all', { same: number; compared: number }>
}

function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

function windowOf(rows: ActionRow[]): Window {
  const w: Window = {
    sent: 0, watched: 0, held: 0, failed: 0, handledShare: null, heldByReason: [], steppedInAfterSend: 0, steppedInRate: null, flagged: 0,
    aiResponseSeconds: null, agentResponseSeconds: null,
    sameAsAi: { all: { same: 0, compared: 0 }, messenger: { same: 0, compared: 0 }, whatsapp: { same: 0, compared: 0 }, comment: { same: 0, compared: 0 } },
  }
  const reasons = new Map<HoldReason, number>()
  const ai: number[] = []
  const agents: number[] = []
  for (const r of rows) {
    if (r.decision === 'sent') w.sent++
    else if (r.decision === 'watched') w.watched++
    else if (r.decision === 'held') { w.held++; if (r.reason) reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1) }
    else if (r.decision === 'failed') w.failed++
    if (r.flaggedAt) w.flagged++
    if (r.decision === 'sent' && r.followup?.agentSteppedInAt) w.steppedInAfterSend++
    if (r.decision === 'sent' && r.inboundAt) {
      const s = (Date.parse(r.decidedAt ?? r.createdAt) - Date.parse(r.inboundAt)) / 1000
      if (Number.isFinite(s) && s >= 0 && s < 86_400) ai.push(Math.round(s))
    }
    if (r.decision !== 'sent' && r.inboundAt && r.followup?.agentSteppedInAt) {
      const s = (Date.parse(r.followup.agentSteppedInAt) - Date.parse(r.inboundAt)) / 1000
      if (Number.isFinite(s) && s >= 0 && s < 86_400) agents.push(Math.round(s))
    }
    if (r.decision === 'watched' && r.followup?.sameAsAi !== null && r.followup?.sameAsAi !== undefined) {
      for (const key of ['all', r.channel] as const) {
        w.sameAsAi[key].compared++
        if (r.followup.sameAsAi) w.sameAsAi[key].same++
      }
    }
  }
  const live = w.sent + w.held
  const watch = w.watched + w.held
  w.handledShare = w.sent > 0 && live ? w.sent / live : w.watched > 0 && watch ? w.watched / watch : null
  w.heldByReason = [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 3)
  w.steppedInRate = w.sent ? w.steppedInAfterSend / w.sent : null
  w.aiResponseSeconds = median(ai)
  w.agentResponseSeconds = median(agents)
  return w
}

/** Mauritius calendar day of an instant, YYYY-MM-DD. */
export function dayOf(iso: string): string {
  return todayInMauritius(new Date(iso))
}

export function computeTiles(rows: ActionRow[], now = new Date()): Tiles {
  const today = todayInMauritius(now)
  const days: string[] = []
  for (let i = 6; i >= 0; i--) days.push(todayInMauritius(new Date(now.getTime() - i * 86_400_000)))
  const byDay = new Map<string, DayPoint>(days.map((day) => [day, { day, sent: 0, held: 0, watched: 0, steppedIn: 0 }]))
  for (const r of rows) {
    const point = byDay.get(dayOf(r.createdAt))
    if (!point) continue
    if (r.decision === 'sent') point.sent++
    else if (r.decision === 'held') point.held++
    else if (r.decision === 'watched') point.watched++
    if (r.followup?.agentSteppedInAt) point.steppedIn++
  }
  return {
    today: windowOf(rows.filter((r) => dayOf(r.createdAt) === today)),
    week: windowOf(rows),
    series: days.map((day) => byDay.get(day)!),
  }
}
