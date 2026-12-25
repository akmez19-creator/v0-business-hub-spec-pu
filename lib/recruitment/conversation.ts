import type { Turn } from './store'

// One applicant can send several bubbles before the minute watcher runs. Never
// cross a manual resolution, a delivery attempt, a protected turn or a long gap.
export function conversation(turns: Turn[]) {
  const current = turns[0]
  let n = 1
  while (n < turns.length) {
    const t = turns[n]
    if (t.status || t.resolved || t.restricted || t.reason ||
        current.received.getTime() - t.received.getTime() > 60_000) break
    n++
  }
  const prior = turns[n]
  const previous = prior?.status === 'sent' && prior.outbound_id && !prior.restricted &&
    current.received.getTime() - prior.received.getTime() < 7 * 86400_000 ? prior : null
  return { pending:turns.slice(0,n).reverse(), previous }
}

export function dialogueMessages(turns: Turn[]) {
  const { pending, previous } = conversation(turns)
  const context = []
  if (previous) {
    // No account identifiers, staff notes, sales messages or attachments.
    const recent = turns.slice(pending.length, pending.length + 5)
    const end = recent.findIndex(t=>t.restricted || t.reason || t.resolved ||
      turns[0].received.getTime()-t.received.getTime()>7*86400_000)
    for (const t of recent.slice(0,end<0?recent.length:end).reverse()) {
      context.push({role:'applicant' as const,text:t.body,pending:false})
      if (t.status==='sent' && t.outbound_id && t.reply) context.push({role:'team' as const,text:t.reply,pending:false})
    }
  }
  return [...context,...pending.map(t=>({role:'applicant' as const,text:t.body,pending:true}))]
}
