import { generateText, Output } from 'ai'
import { z } from 'zod'
import { openaiDirect } from './ai/openai-direct'
import { MAURITIUS_REGIONS } from './mauritius-regions'
import { sameStopSet, stopKey } from './route-order'

const points = new Map(Object.entries(MAURITIUS_REGIONS).map(([name, point]) => [stopKey(name), { name, ...point }]))

export function routeBrief(stops: string[], rows: { locality: string | null }[], windows: Map<string, string>) {
  return {
    start: MAURITIUS_REGIONS['La Marie'],
    regions: stops.map((key, id) => ({
      id, ...points.get(key), orders: rows.filter(row => stopKey(row.locality) === key).length,
      windowStart: windows.get(key)?.slice(0, 5) ?? null,
    })),
  }
}

export function checkedSequence(stops: string[], ids: number[]) {
  const result = ids.map(id => Number.isInteger(id) ? stops[id] : undefined)
  if (!sameStopSet(stops, result)) throw new Error('Incomplete itinerary')
  return result
}

export async function suggestRoute(stops: string[], brief: ReturnType<typeof routeBrief>) {
  const { output } = await generateText({
    model: openaiDirect('gpt-4.1-mini'),
    output: Output.object({ schema: z.object({ sequence: z.array(z.number()) }) }),
    system: 'Plan a one-way delivery run from La Marie, Mauritius. Return every region id exactly once in visit order, first delivery first. Prioritize earlier three-hour delivery windows, allow time for larger order counts, group nearby points, and minimize backtracking. Input order is the standard route. Keep regions without coordinates near their standard neighbours. No live traffic or exact customer locations are available.',
    prompt: JSON.stringify(brief),
    maxRetries: 0, maxOutputTokens: 500, abortSignal: AbortSignal.timeout(16000),
  })
  return checkedSequence(stops, output.sequence)
}
