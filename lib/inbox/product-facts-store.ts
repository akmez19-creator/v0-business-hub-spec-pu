import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'
import { generateText, Output } from 'ai'
import { z } from 'zod'
import { withStandbyModel } from '@/lib/ai/standby'
import { researchProvider } from '@/lib/purchase-orders/1688-provider'
import { clip, wellFormed } from '@/lib/text/well-formed'
import { adFactSentences, listingFactLines, offerIdFromLink, toldFacts, type ProductFacts, type SpecSuggestion, type ToldRow } from './product-facts'

export class ProductFactsError extends Error {
  constructor(message: string, public status: number) {
    super(message)
  }
}

type FactRow = { source: string; fact: string }

/** Newest purchase order first: the link we bought from most recently is the listing to trust. */
export function linkedOfferId(rows: Array<{ link: string | null }>): string | null {
  for (const row of rows) {
    const id = offerIdFromLink(row.link)
    if (id) return id
  }
  return null
}

async function purchaseLinks(admin: SupabaseClient, productId: string) {
  const { data } = await admin.from('purchase_orders').select('link, created_at').eq('product_id', productId).not('link', 'is', null).order('created_at', { ascending: false }).limit(20)
  return (data ?? []) as Array<{ link: string | null }>
}

/**
 * Everything on file about one product, for the prompt. The told-facts RPC
 * may be missing until the migration is applied: that degrades to "nothing
 * told", never to a failed draft.
 */
export async function loadProductFacts(admin: SupabaseClient, product: { id: string; name: string }): Promise<ProductFacts> {
  const [factRows, told, links, row, ads] = await Promise.all([
    admin.from('product_facts').select('source, fact').eq('product_id', product.id).order('created_at'),
    admin.rpc('inbox_product_told_facts', { p_product_id: product.id, p_days: 180, p_limit: 60 }),
    purchaseLinks(admin, product.id),
    admin.from('products').select('description').eq('id', product.id).maybeSingle(),
    adCaptions(admin, product.id),
  ])
  if (factRows.error) console.warn('[product-facts] product_facts read failed', factRows.error.message)
  if (told.error) console.warn('[product-facts] told-facts lookup failed', told.error.message)
  const rows = (factRows.data ?? []) as FactRow[]
  const description = String((row.data as { description?: string | null } | null)?.description ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  const listing = rows.filter((r) => r.source === 'listing').map((r) => r.fact)
  const past = toldFacts((told.data ?? []) as ToldRow[])
  return {
    productId: product.id,
    productName: product.name,
    catalogue: [...description, ...rows.filter((r) => r.source === 'agent').map((r) => r.fact)],
    listing,
    told: past.told,
    unverified: past.unverified,
    ads: adFactSentences(ads),
    canLookup: listing.length === 0 && Boolean(linkedOfferId(links)),
  }
}

/** The text of our own ads for this product, newest first, distinct. */
async function adCaptions(admin: SupabaseClient, productId: string, limit = 5): Promise<string[]> {
  const { data, error } = await admin.from('page_post_ads').select('post_message, post_fetched_at').eq('product_id', productId).not('post_message', 'is', null).order('post_fetched_at', { ascending: false, nullsFirst: false }).limit(25)
  if (error) {
    console.warn('[product-facts] ad text read failed', error.message)
    return []
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const row of (data ?? []) as Array<{ post_message: string | null }>) {
    const text = clip(row.post_message ?? '', 900).trim()
    const key = text.slice(0, 120).toLowerCase()
    if (!text || seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= limit) break
  }
  return out
}

const suggestionSchema = z.object({
  suggestions: z.array(
    z.object({
      topic: z.enum(['size', 'capacity', 'material', 'power', 'weight', 'battery', 'other']),
      fact: z.string(),
      basis: z.enum(['photo', 'ad text', 'name', 'listing']),
      quote: z.string().nullable(),
      stated: z.boolean(),
    }),
  ),
})

/**
 * What the product's OWN material says about it: its catalogue name, our ad
 * text, the supplier listing already on file and the product photo (for most
 * products the supplier's own picture). The owner's ask (11 Oct): "the AI
 * should suggest the raw material - it can search the product itself". The
 * open web stays out (a look-alike is not our item). The photo may suggest a
 * MATERIAL or what is in the box, never a number: a dimension read off a
 * picture is the invented-size bug again. Nothing here reaches a customer
 * until an agent saves it.
 */
export async function suggestProductFacts(admin: SupabaseClient, productId: string): Promise<{ suggestions: SpecSuggestion[]; sources: string[] }> {
  const [productRow, captions, factRows] = await Promise.all([
    admin.from('products').select('name, description, image_url').eq('id', productId).maybeSingle(),
    adCaptions(admin, productId, 3),
    admin.from('product_facts').select('source, fact').eq('product_id', productId).order('created_at'),
  ])
  const product = productRow.data as { name: string; description: string | null; image_url: string | null } | null
  if (!product) throw new ProductFactsError('Product not found', 404)
  const listing = ((factRows.data ?? []) as FactRow[]).filter((r) => r.source === 'listing').map((r) => r.fact)
  const imageUrl = product.image_url && /^https?:\/\//i.test(product.image_url) ? product.image_url : null
  const sources = [
    'catalogue name',
    ...(product.description ? ['catalogue description'] : []),
    ...(captions.length ? [`${captions.length} of our ad texts`] : []),
    ...(listing.length ? ['supplier listing'] : []),
    ...(imageUrl ? ['product photo'] : []),
  ]

  const text = [
    `PRODUCT NAME: ${product.name}`,
    product.description ? `CATALOGUE DESCRIPTION:\n${clip(product.description, 800)}` : '',
    captions.length ? `OUR AD TEXT (${captions.length}):\n${captions.map((c, i) => `[ad ${i + 1}]\n${c}`).join('\n\n')}` : '',
    listing.length ? `SUPPLIER LISTING ATTRIBUTES:\n${listing.join('\n')}` : '',
    imageUrl ? 'PRODUCT PHOTO: attached.' : 'No product photo.',
  ]
    .filter(Boolean)
    .join('\n\n')

  const system = [
    'You help a Mauritian online shop put specifications on file for ONE of its own products so customer questions can be answered. You see only the shop\'s own material about this exact item: its catalogue name, its ad text, the supplier listing it bought from, and the product photo.',
    'Propose up to 6 one-line facts the team can save, each written as the team would tell a customer, in English, plain and short ("Material: carbon steel with a non-stick coating", "Set of 3 pairs", "Size: 40 x 60 cm").',
    'A NUMBER (size, dimensions, capacity, watts, volts, mAh, weight, piece count) may ONLY be taken from the text: the ad text, the catalogue description, the listing or the name. Quote the exact words it comes from in `quote` and set `stated` true. Never estimate a dimension, weight, capacity or power from the photo - if no text states it, do not propose it.',
    'From the photo you may propose what can be seen: the material it appears to be made of (silicone, stainless steel, carbon steel, plastic, glass, wood, fabric ...), the type of item, what is included, a coating or finish. Mark these basis "photo", stated false, quote null, and word them as a likelihood ("appears to be ...").',
    'Do not repeat marketing adjectives (premium, high quality, durable) as facts. Do not propose price, delivery or offers. If nothing can be said beyond the name, return an empty list.',
  ].join('\n')

  const content: Array<{ type: 'text'; text: string } | { type: 'image'; image: URL }> = [{ type: 'text', text: wellFormed(text) }]
  if (imageUrl) content.push({ type: 'image', image: new URL(imageUrl) })

  const result = await withStandbyModel((model) =>
    generateText({
      model,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(40_000),
      system: wellFormed(system),
      messages: [{ role: 'user', content }],
      experimental_output: Output.object({ schema: suggestionSchema }),
    }),
  )
  const raw = result.value.experimental_output.suggestions
  const suggestions = raw
    .map((s) => ({ ...s, fact: s.fact.replace(/\s+/g, ' ').trim(), quote: s.quote?.trim() || null }))
    // The photo never yields a number, whatever the model wrote.
    .filter((s) => s.fact.length >= 3 && s.fact.length <= 200 && !(s.basis === 'photo' && /\d/.test(s.fact)))
    .map((s) => (s.basis === 'photo' ? { ...s, stated: false } : s))
    .slice(0, 6)
  console.info('[product-facts] suggestions', { productId, tier: result.tier, proposed: raw.length, kept: suggestions.length, photo: Boolean(imageUrl) })
  return { suggestions, sources }
}

/**
 * Fetch the supplier listing's attributes for a product and keep them. ONE
 * paid TMAPI call per product, ever: a second request returns the saved rows.
 */
export async function fetchListingFacts(admin: SupabaseClient, productId: string, userId: string): Promise<{ facts: string[]; cached: boolean }> {
  const existing = await admin.from('product_facts').select('fact').eq('product_id', productId).eq('source', 'listing').order('created_at')
  if (existing.data?.length) return { facts: (existing.data as { fact: string }[]).map((r) => r.fact), cached: true }
  const offerId = linkedOfferId(await purchaseLinks(admin, productId))
  if (!offerId) throw new ProductFactsError('No 1688 listing is linked to this product: none of its purchase orders carries a 1688 link.', 404)
  const listing = await researchProvider(admin).listing(offerId)
  const facts = listingFactLines(listing)
  if (!facts.length) throw new ProductFactsError('The supplier listing has no usable attributes (no size, material or capacity).', 422)
  const { error } = await admin.from('product_facts').insert(facts.map((fact) => ({ product_id: productId, source: 'listing', fact, ref: offerId, created_by: userId })))
  if (error) throw new ProductFactsError(`The listing was read but could not be saved: ${error.message}`, 500)
  return { facts, cached: false }
}

/**
 * A fact an agent typed in the composer ("Pastry mat 40 x 60 cm") or accepted
 * from the suggestions; `ref` keeps where an accepted one came from
 * ("suggested:photo"). Either way a person chose to put it on file.
 */
export async function saveAgentFact(admin: SupabaseClient, productId: string, fact: string, userId: string, ref: string | null = null): Promise<string> {
  const clean = fact.replace(/\s+/g, ' ').trim()
  if (clean.length < 3 || clean.length > 300) throw new ProductFactsError('Write the fact as a short line, e.g. "Pastry mat 40 x 60 cm".', 400)
  const { error } = await admin.from('product_facts').insert({ product_id: productId, source: 'agent', fact: clean, created_by: userId, ref })
  if (error) throw new ProductFactsError(`Could not save the fact: ${error.message}`, 500)
  return clean
}
