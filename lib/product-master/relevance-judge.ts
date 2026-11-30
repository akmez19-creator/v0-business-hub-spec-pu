/**
 * Reads each search result's title or caption and says whether the video is
 * about the product.
 *
 * Word rules kept leaking (30 Nov, a clothesline): a hobbit travel reel passed
 * on #dryingrope, a documentary "laundry day in a Kyrgyz household" passed on
 * #laundryrope #laundry #drying, and an industrial mesh-belt "drying line"
 * machine passed on the phrase "drying line" itself. Telling those from a real
 * product clip takes reading the sentence, so the same model the photo pass
 * uses reads them. One short text-only call per search.
 *
 * Returns the ids to KEEP, or null when the model could not be asked - the
 * caller then keeps what its own word rules kept.
 */
import { generateText } from 'ai'
import { createGoogleGenerativeAI } from '@ai-sdk/google'

export type JudgeItem = { id: string; text: string }

const SYSTEM =
  'You screen video search results for a shop that needs footage of ONE product to make an advert. ' +
  'You are given the product and a numbered list; each line is the title or caption of one video. ' +
  'Keep a video only when its text shows the video is about THIS KIND OF PRODUCT: shown, used, ' +
  'demonstrated, reviewed, compared or sold. A caption that simply names the product counts. ' +
  'Reject: a different object that merely shares a word or phrase with the product (an industrial ' +
  '"drying line" machine is not a clothes drying line); travel, documentary, daily-life or scenery videos ' +
  'where the product is incidental; lessons, exam problems, games, software, music, memes; captions made ' +
  'only of hashtags that do not show the product is the subject. When the text does not let you tell, reject. ' +
  'Reply with STRICT JSON only, no markdown fence: {"keep":[the numbers to keep]}'

export async function judgeRelevance(
  product: { label?: string | null; names: string[] },
  items: JudgeItem[],
  timeoutMs = 15_000,
): Promise<Set<string> | null> {
  if (!items.length) return new Set()
  const batch = items.slice(0, 60)
  const names = [...new Set([product.label ?? '', ...product.names].map((n) => n.trim()).filter(Boolean))].slice(0, 10)
  if (!names.length) return null
  const prompt =
    `Product: ${names[0]}\nAlso sold as: ${names.slice(1).join(', ') || '-'}\n\nVideos:\n` +
    batch.map((item, i) => `${i + 1}. ${item.text.replace(/\s+/g, ' ').slice(0, 500) || '(no text)'}`).join('\n')

  const ask = async (): Promise<string> => {
    const abortSignal = AbortSignal.timeout(timeoutMs)
    try {
      const { text } = await generateText({ model: 'google/gemini-3-flash', system: SYSTEM, prompt, abortSignal })
      return text
    } catch (gatewayError) {
      const googleKey = process.env.GOOGLE_AI_API_KEY
      if (!googleKey || abortSignal.aborted) throw gatewayError
      const google = createGoogleGenerativeAI({ apiKey: googleKey })
      const { text } = await generateText({ model: google('gemini-2.5-flash'), system: SYSTEM, prompt, abortSignal })
      return text
    }
  }

  try {
    const raw = (await ask()).replace(/```json|```/g, '')
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start === -1 || end === -1) return null
    const parsed = JSON.parse(raw.slice(start, end + 1)) as { keep?: unknown }
    if (!Array.isArray(parsed.keep)) return null
    const keep = new Set<string>()
    for (const n of parsed.keep) {
      const item = batch[Number(n) - 1]
      if (item) keep.add(item.id)
    }
    // Anything beyond the batch was not read: it stays under the caller's own rules.
    for (const item of items.slice(batch.length)) keep.add(item.id)
    return keep
  } catch (e) {
    console.log('[v0] relevance judge unavailable:', e instanceof Error ? e.message : e)
    return null
  }
}
