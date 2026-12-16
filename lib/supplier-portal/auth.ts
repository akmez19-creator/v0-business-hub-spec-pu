import { headers } from 'next/headers'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { createAdminClient, createClient } from '@/lib/supabase/server'

/**
 * SUPPLIER PORTAL (19 Nov). A supplier is a normal user with role 'supplier' (User Management or the
 * Supplier Listings page), signing in at the usual login. profiles.supplier_id says which local supplier
 * the person lists for; it is created from the person's name on first visit if an admin did not link one.
 *
 * Safety: role 'supplier' is shut out of every table by the RESTRICTIVE `supplier_lockout` policies
 * (public.is_supplier_user()), own profile row excepted, so a supplier's browser session can read nothing
 * of Made by Moris even through the Supabase API. The portal reads only that supplier's listings with the admin client.
 */

export type SupplierSession =
  | { state: 'ok'; userId: string; supplierId: string; supplierName: string; name: string }
  | { state: 'anonymous' }
  | { state: 'not_supplier' }
  | { state: 'pending' }

export async function getSupplierSession(): Promise<SupplierSession> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { state: 'anonymous' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('id, name, email, role, approved, supplier_id').eq('id', user.id).maybeSingle()
  if (!profile || profile.role !== 'supplier') return { state: 'not_supplier' }
  if (!profile.approved) return { state: 'pending' }

  let supplierId = profile.supplier_id as string | null
  let supplierName: string | null = null
  if (supplierId) {
    const { data } = await db.from('local_suppliers').select('name').eq('id', supplierId).maybeSingle()
    supplierName = data?.name ?? null
    if (!data) supplierId = null
  }
  if (!supplierId && await phoneContext()) return { state: 'pending' }
  if (!supplierId) {
    const name = (profile.name as string | null)?.trim() || (profile.email as string).split('@')[0]
    const { data: existing } = await db.from('local_suppliers').select('id, name').ilike('name', name).maybeSingle()
    if (existing) {
      supplierId = existing.id as string
      supplierName = existing.name as string
    } else {
      const { data: created } = await db.from('local_suppliers').insert({ name }).select('id, name').single()
      if (!created) return { state: 'pending' }
      supplierId = created.id as string
      supplierName = created.name as string
    }
    await db.from('profiles').update({ supplier_id: supplierId }).eq('id', user.id)
  }
  return { state: 'ok', userId: user.id, supplierId, supplierName: supplierName ?? 'Supplier', name: (profile.name as string | null) ?? '' }
}

/** Where to send someone who is not a signed-in, approved supplier. */
export function supplierRedirect(s: Exclude<SupplierSession, { state: 'ok' }>): string {
  if (s.state === 'anonymous') return '/auth/login?next=%2Fsupplier'
  if (s.state === 'pending') return '/dashboard'
  return '/dashboard'
}

/** Cross-site guard for the upload route: the request must come from this site. */
export async function assertSameOrigin(): Promise<boolean> {
  const h = await headers()
  const origin = h.get('origin')
  const host = h.get('x-forwarded-host') ?? h.get('host')
  if (!origin || !host) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}
