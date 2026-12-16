import { z } from 'zod'

/** Shared by the supplier form (client) and the save action (server). */

export const LISTING_STATUS = ['draft', 'submitted', 'accepted', 'rejected'] as const
export type ListingStatus = (typeof LISTING_STATUS)[number]

export const STATUS_LABEL: Record<ListingStatus, string> = {
  draft: 'Draft',
  submitted: 'Sent to Made by Moris',
  accepted: 'Accepted',
  rejected: 'Not taken',
}

/** Only files uploaded through the portal (our Vercel Blob store) may be attached. */
const blobUrl = z
  .string()
  .url()
  .refine((u) => {
    try {
      const { protocol, hostname } = new URL(u)
      return protocol === 'https:' && hostname.endsWith('.blob.vercel-storage.com')
    } catch {
      return false
    }
  }, 'Upload the file here')

const money = z.coerce.number().min(0, 'Cannot be negative').max(10_000_000).transform((n) => Math.round(n * 100) / 100)

export const mediaSchema = z.object({
  url: blobUrl,
  kind: z.enum(['image', 'video']),
  name: z.string().max(200).optional().default(''),
})

export const tierSchema = z.object({
  minQty: z.coerce.number().int('Whole number').min(2, 'From 2 pieces').max(1_000_000),
  unitPrice: money,
})

export const styleSchema = z.object({
  name: z.string().trim().min(1, 'Name the style').max(80),
  qty: z.coerce.number().int().min(0).max(1_000_000).nullable().optional(),
  photoUrl: blobUrl.nullable().optional(),
})

export const listingSchema = z
  .object({
    title: z.string().trim().min(2, 'Give the product a name').max(160),
    description: z.string().trim().max(4000).optional().default(''),
    category: z.string().trim().max(80).optional().default(''),
    costPrice: money.nullable(),
    retailPrice: money.nullable(),
    moq: z.coerce.number().int().min(1).max(1_000_000).nullable(),
    stockQty: z.coerce.number().int().min(0).max(10_000_000).nullable(),
    tiers: z.array(tierSchema).max(10, 'Up to 10 quantity prices'),
    styles: z.array(styleSchema).max(40, 'Up to 40 styles'),
    media: z.array(mediaSchema).max(20, 'Up to 20 photos and videos'),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<number>()
    v.tiers.forEach((t, i) => {
      if (seen.has(t.minQty)) ctx.addIssue({ code: 'custom', path: ['tiers', i, 'minQty'], message: 'Same quantity twice' })
      seen.add(t.minQty)
    })
    const prices = checkPrices(v)
    if (prices.retail) ctx.addIssue({ code: 'custom', path: ['retailPrice'], message: prices.retail })
    for (const [i, message] of Object.entries(prices.tiers)) ctx.addIssue({ code: 'custom', path: ['tiers', Number(i), 'unitPrice'], message })
  })

/**
 * THE SUPPLIER'S OWN PRICE LOGIC (owner, 20 Nov: prices that "do not make sense" were accepted - his price Rs 650
 * with a retail of Rs 490, and Rs 100 from 50 pieces). His retail is what HE sells it for in his own shop (Made by Moris
 * sets its own price), so it cannot be below what he asks Made by Moris to pay; and a price for more pieces must be
 * lower than the price for fewer, starting from his price. Pure: shared by the form (live) and the server.
 */
export function checkPrices(v: { costPrice: number | null; retailPrice: number | null; tiers: { minQty: number; unitPrice: number }[] }): {
  retail?: string
  tiers: Record<number, string>
  warnings: Record<number, string>
} {
  const out: { retail?: string; tiers: Record<number, string>; warnings: Record<number, string> } = { tiers: {}, warnings: {} }
  const money = (n: number) => `Rs ${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
  if (v.costPrice != null && v.retailPrice != null && v.retailPrice < v.costPrice) {
    out.retail = `Your shop price cannot be below your price (${money(v.costPrice)})`
  }
  let previous = v.costPrice
  let previousLabel = 'your price'
  const ordered = v.tiers.map((t, i) => ({ ...t, i })).filter((t) => t.minQty > 0 || t.unitPrice > 0).sort((a, b) => a.minQty - b.minQty)
  for (const t of ordered) {
    if (!(t.unitPrice > 0)) {
      out.tiers[t.i] = 'Enter the price for this quantity'
      continue
    }
    if (previous != null && t.unitPrice >= previous) {
      out.tiers[t.i] = `Must be lower than ${previousLabel} (${money(previous)})`
      continue
    }
    if (v.costPrice && t.unitPrice < v.costPrice * 0.5) {
      out.warnings[t.i] = `${Math.round((1 - t.unitPrice / v.costPrice) * 100)}% below your price. Check the number.`
    }
    previous = t.unitPrice
    previousLabel = `the price from ${t.minQty} pcs`
  }
  return out
}

export type ListingInput = z.input<typeof listingSchema>
export type ListingData = z.output<typeof listingSchema>
export type Media = z.output<typeof mediaSchema>
export type Tier = z.output<typeof tierSchema>
export type Style = z.output<typeof styleSchema>

/** What a listing needs before it can be sent to Made by Moris (a draft can be saved with less). */
export function missingForSubmit(v: ListingData): string[] {
  const missing: string[] = []
  if (!v.media.some((m) => m.kind === 'image')) missing.push('at least one photo')
  if (v.costPrice == null) missing.push('your price')
  if (v.moq == null) missing.push('from how many pieces that price applies')
  if (v.stockQty == null || v.stockQty <= 0) missing.push('how many are in stock')
  return missing
}

export type ListingRow = {
  id: string
  supplier_id: string
  title: string
  description: string | null
  category: string | null
  cost_price: number | string | null
  retail_price: number | string | null
  moq: number | null
  stock_qty: number | null
  tiers: Tier[]
  styles: Style[]
  media: Media[]
  status: ListingStatus
  review_note: string | null
  reviewed_at: string | null
  submitted_at: string | null
  created_at: string
  updated_at: string
}

/**
 * The price the supplier offers: per piece, from a quantity (cost_price + moq). A listing sent before the form was
 * simplified has it as its last quantity line (e.g. 50 pcs at Rs 100) and a different single price; that line wins.
 */
export function bulkOffer(l: Pick<ListingRow, 'cost_price' | 'moq' | 'tiers'>): { price: number | null; fromQty: number | null } {
  if (!l.moq && l.tiers?.length) {
    const last = [...l.tiers].sort((a, b) => b.minQty - a.minQty)[0]
    return { price: Number(last.unitPrice), fromQty: last.minQty }
  }
  return { price: l.cost_price == null || l.cost_price === '' ? null : Number(l.cost_price), fromQty: l.moq ?? null }
}

export const num = (v: number | string | null | undefined) => (v == null || v === '' ? null : Number(v))
export const rs = (v: number | string | null | undefined) => {
  const n = num(v)
  return n == null ? '-' : `Rs ${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
}
