import 'server-only'
import { after } from 'next/server'
import { AI_AGENT_BUSINESSES, type BusinessCode } from './contract'

/**
 * Same shape as createAutopilotWake: the webhook adds the owner (Page or
 * business number) of each committed inbound message, and after the batch is
 * acknowledged one pass runs for those businesses, so the AI's reply goes out
 * in seconds instead of at the next cron minute. Production only; the pass
 * re-reads mode, presence, caps and the transcript before anything is sent.
 */
export function createAiAgentWake() {
  const businesses = new Set<BusinessCode>()
  let scheduled = false
  return {
    add(channel: 'messenger' | 'whatsapp', owner: string) {
      for (const b of AI_AGENT_BUSINESSES) {
        if ((channel === 'messenger' ? b.pageId : b.phoneNumberId) === owner) businesses.add(b.code)
      }
    },
    schedule() {
      if (scheduled || businesses.size === 0 || process.env.VERCEL_ENV !== 'production') return
      scheduled = true
      const codes = [...businesses]
      try {
        after(async () => {
          try {
            const { runAiAgentPass } = await import('./runtime')
            await runAiAgentPass('webhook', { businesses: codes, budgetMs: 120_000, limit: 10 })
          } catch (error) {
            console.error('[ai-agent] deferred pass failed', error instanceof Error ? error.message : error)
          }
        })
      } catch {
        console.error('[ai-agent] deferred pass unavailable')
      }
    },
  }
}
