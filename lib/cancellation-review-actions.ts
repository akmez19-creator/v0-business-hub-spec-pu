'use server'

import { unstable_cache } from 'next/cache'
import { APICallError, generateText, Output } from 'ai'
import { z } from 'zod'
import { openaiDirect } from '@/lib/ai/openai-direct'
import { cancellationBrief, reviewDay, type CancellationSummary } from '@/lib/cancellation-review'
import { cancellationReviewAccess, loadCancellationReview } from '@/lib/cancellation-review-server'

const model = 'openai/gpt-4o'
const generateReview = unstable_cache(async (day: string, figures: CancellationSummary) => {
  const options = {
    output: Output.object({ schema: z.object({ focusIndex: z.number().int().min(0).max(figures.reasons.length - 1) }) }),
    maxOutputTokens: 100,
    maxRetries: 0,
    system: `Choose the most actionable recorded cancellation category for this delivery round, by index. Prefer a repeated, actionable recorded reason affecting open orders. Choose missing evidence if it is the most material issue, but never invent or infer a reason. Open orders are not yet cancelled. Stock check flags are separate from handover signals. Only select an index from the supplied categories.`,
    prompt: JSON.stringify({ deliveryDate: day, ...figures, reasons: figures.reasons.map((reason, index) => ({ ...reason, index })) }),
  }
  try {
    return (await generateText({ ...options, model, abortSignal: AbortSignal.timeout(12_000) })).output
  } catch (error) {
    const billingUnavailable = (APICallError.isInstance(error) && error.statusCode === 402)
      || (error instanceof Error && /positive credit balance (?:is )?required|insufficient (gateway )?credit/i.test(error.message))
    if (!billingUnavailable || !process.env.OPENAI_API_KEY) throw error
    return (await generateText({ ...options, model: openaiDirect(model), abortSignal: AbortSignal.timeout(15_000) })).output
  }
}, ['operations-cancellations-review-v2'], { revalidate: 900 })

export async function generateCancellationReview(value: string) {
  const access = await cancellationReviewAccess()
  if (access.status !== 200) return { error: 'Cancellation review unavailable.' } as const
  const day = reviewDay(value)
  if (!day) return { error: 'Choose a valid delivery date.' } as const
  try {
    const { summary } = await loadCancellationReview(access.db, day)
    if (!summary.total) return { error: 'No cancellation records for this delivery date.' } as const
    const result = await generateReview(day, summary)
    return { ...cancellationBrief(summary, result.focusIndex), basedOn: summary } as const
  } catch {
    return { error: 'AI overview is unavailable right now. The recorded reasons and order evidence are still available below.' } as const
  }
}
