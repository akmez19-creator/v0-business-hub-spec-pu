import { ensureAiAgentUser } from '@/lib/inbox-ai-agent/identity'
import { agentBaseUrl, mintAgentSession } from '@/lib/inbox-ai-agent/session'
import { fetchQueues, type AgentHttp } from '@/lib/inbox-ai-agent/client'
import { queueThreads } from '@/lib/inbox-ai-agent/candidates'
import { providerHolds, decidedInboundIds } from '@/lib/inbox-ai-agent/store'
import { retryableHolds, holdKey } from '@/lib/inbox-ai-agent/provider-retry'
async function main() {
  const identity = await ensureAiAgentUser()
  const session = await mintAgentSession(identity.email)
  const http: AgentHttp = { baseUrl: agentBaseUrl(), cookieHeader: session.cookieHeader }
  const { payloads, errors } = await fetchQueues(http)
  if (errors.length) console.log('queue errors', errors)
  const now = Date.now()
  const cands = queueThreads(payloads, now)
  const keys = cands.map((c) => c.key)
  const [holds, decided] = await Promise.all([providerHolds(keys), decidedInboundIds(keys)])
  const retry = retryableHolds(holds, now)
  const byChannel: Record<string, number> = {}
  for (const h of retry) { const c = cands.find((x) => x.key === h.threadKey)!; byChannel[`${c.business.code}/${c.thread.channel}`] = (byChannel[`${c.business.code}/${c.thread.channel}`] ?? 0) + 1 }
  console.log({ waitingThreads: cands.length, decidedPairs: decided.size, providerHoldsOnWaitingThreads: holds.length, retryableNow: retry.length, byChannel })
  const oldest = retry.slice(0, 5).map((h) => ({ id: h.id, decidedAt: h.decidedAt, name: cands.find((x) => x.key === h.threadKey)?.thread.name }))
  console.log(oldest)
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
