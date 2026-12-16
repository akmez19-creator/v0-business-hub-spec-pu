'use server'

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/server'
import { getSupplierSession } from '@/lib/supplier-portal/auth'
import { listingSchema, missingForSubmit, type ListingInput } from '@/lib/supplier-portal/listing-schema'

export type SaveResult = { ok: true; id: string; status: string } | { ok: false; error: string; fields?: Record<string, string> }

/** Create or update one of the signed-in supplier's listings; `submit` sends it to Made by Moris. */
export async function saveListing(id: string | null, input: ListingInput, submit: boolean): Promise<SaveResult> {
  const session = await getSupplierSession()
  if (session.state !== 'ok') return { ok: false, error: 'Your session ended. Sign in again.' }

  const parsed = listingSchema.safeParse(input)
  if (!parsed.success) {
    const fields: Record<string, string> = {}
    for (const issue of parsed.error.issues) fields[issue.path.join('.')] ??= issue.message
    return { ok: false, error: 'Some fields need a look.', fields }
  }
  const v = parsed.data
  if (submit) {
    const missing = missingForSubmit(v)
    if (missing.length) return { ok: false, error: `Before sending, add ${missing.join(', ')}.` }
  }

  const db = createAdminClient()
  let current: { status: string } | null = null
  if (id) {
    const { data } = await db.from('supplier_listings').select('status').eq('id', id).eq('supplier_id', session.supplierId).maybeSingle()
    if (!data) return { ok: false, error: 'Listing not found.' }
    current = data
  }
  // An accepted listing that is changed goes back for review, so Made by Moris sees the new prices.
  const status = submit ? 'submitted' : current?.status === 'accepted' || current?.status === 'submitted' ? 'submitted' : current?.status === 'rejected' ? 'rejected' : 'draft'

  const row = {
    title: v.title,
    description: v.description || null,
    category: v.category || null,
    cost_price: v.costPrice,
    retail_price: v.retailPrice,
    moq: v.moq,
    stock_qty: v.stockQty,
    tiers: [...v.tiers].sort((a, b) => a.minQty - b.minQty),
    styles: v.styles.map((s) => ({ name: s.name, qty: s.qty ?? null, photoUrl: s.photoUrl ?? null })),
    media: v.media,
    status,
    updated_at: new Date().toISOString(),
    ...(submit ? { submitted_at: new Date().toISOString(), review_note: null, reviewed_at: null, reviewed_by: null } : {}),
  }

  if (id) {
    const { error } = await db.from('supplier_listings').update(row).eq('id', id).eq('supplier_id', session.supplierId)
    if (error) return { ok: false, error: 'Could not save. Try again.' }
  } else {
    const { data, error } = await db.from('supplier_listings').insert({ ...row, supplier_id: session.supplierId }).select('id').single()
    if (error || !data) return { ok: false, error: 'Could not save. Try again.' }
    id = data.id as string
  }
  revalidatePath('/supplier')
  revalidatePath('/dashboard/purchasing/supplier-listings')
  return { ok: true, id: id as string, status }
}

export async function deleteListing(id: string): Promise<{ ok: boolean; error?: string }> {
  const session = await getSupplierSession()
  if (session.state !== 'ok') return { ok: false, error: 'Your session ended. Sign in again.' }
  const db = createAdminClient()
  const { error } = await db.from('supplier_listings').delete().eq('id', id).eq('supplier_id', session.supplierId).in('status', ['draft', 'rejected'])
  if (error) return { ok: false, error: 'Could not delete.' }
  revalidatePath('/supplier')
  return { ok: true }
}
