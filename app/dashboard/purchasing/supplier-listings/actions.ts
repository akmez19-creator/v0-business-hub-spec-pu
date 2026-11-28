'use server'

import { randomInt } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { createUser, resetUserPassword } from '@/lib/admin-actions'

async function requireManager(): Promise<string | null> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data } = await createAdminClient().from('profiles').select('role').eq('id', user.id).single()
  return data && ['admin', 'manager'].includes(data.role) ? user.id : null
}

const PAGE = '/dashboard/purchasing/supplier-listings'

export async function reviewListing(id: string, decision: 'accepted' | 'rejected', note: string): Promise<{ ok: boolean; error?: string }> {
  const userId = await requireManager()
  if (!userId) return { ok: false, error: 'Only admin or manager can review.' }
  const clean = note.trim().slice(0, 500)
  if (decision === 'rejected' && !clean) return { ok: false, error: 'Tell the supplier why (they see this note).' }
  const { error } = await createAdminClient()
    .from('supplier_listings')
    .update({ status: decision, review_note: clean || null, reviewed_by: userId, reviewed_at: new Date().toISOString() })
    .eq('id', id)
    .in('status', ['submitted', 'accepted', 'rejected'])
  if (error) return { ok: false, error: error.message }
  revalidatePath(PAGE)
  revalidatePath('/supplier')
  return { ok: true }
}

/** Readable but not guessable, e.g. "Akmez-4827-kqzt". */
function newPassword(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz'
  const word = Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join('')
  return `Akmez-${randomInt(1000, 10000)}-${word}`
}

async function supplierIdFor(db: ReturnType<typeof createAdminClient>, supplierId?: string, newSupplierName?: string): Promise<string | null> {
  if (supplierId) return supplierId
  const name = (newSupplierName ?? '').trim().slice(0, 160)
  if (!name) return null
  const { data: existing } = await db.from('local_suppliers').select('id').ilike('name', name).maybeSingle()
  if (existing) return existing.id as string
  const { data } = await db.from('local_suppliers').insert({ name }).select('id').single()
  return (data?.id as string | undefined) ?? null
}

/** A normal user with role 'supplier' (same path as User Management), linked to the supplier it lists for. */
export async function createSupplierUser(form: { name: string; email: string; supplierId?: string; newSupplierName?: string }): Promise<{ ok: true; email: string; password: string } | { ok: false; error: string }> {
  if (!(await requireManager())) return { ok: false, error: 'Only admin or manager.' }
  const email = form.email.trim().toLowerCase()
  const name = form.name.trim().slice(0, 120)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Enter a valid email (it is the login).' }
  if (!name) return { ok: false, error: 'Enter the person\'s or shop\'s name.' }
  const db = createAdminClient()
  const supplierId = await supplierIdFor(db, form.supplierId, form.newSupplierName || name)
  if (!supplierId) return { ok: false, error: 'Choose the supplier or type its name.' }

  const password = newPassword()
  const created = await createUser({ email, password, name, role: 'supplier', approved: true })
  if ('error' in created && created.error) return { ok: false, error: created.error }
  if (!created.userId) return { ok: false, error: 'User was not created.' }
  await db.from('profiles').update({ supplier_id: supplierId }).eq('id', created.userId)
  revalidatePath(PAGE)
  revalidatePath('/dashboard/admin/users')
  return { ok: true, email, password }
}

export async function linkSupplierUser(userId: string, supplierId: string | null): Promise<{ ok: boolean; error?: string }> {
  if (!(await requireManager())) return { ok: false, error: 'Only admin or manager.' }
  const { error } = await createAdminClient().from('profiles').update({ supplier_id: supplierId }).eq('id', userId).eq('role', 'supplier')
  if (error) return { ok: false, error: error.message }
  revalidatePath(PAGE)
  return { ok: true }
}

export async function newSupplierPassword(userId: string): Promise<{ ok: true; password: string } | { ok: false; error: string }> {
  if (!(await requireManager())) return { ok: false, error: 'Only admin or manager.' }
  const { data } = await createAdminClient().from('profiles').select('role').eq('id', userId).maybeSingle()
  if (data?.role !== 'supplier') return { ok: false, error: 'Not a supplier user.' }
  const password = newPassword()
  const res = await resetUserPassword(userId, password)
  if ('error' in res && res.error) return { ok: false, error: res.error }
  return { ok: true, password }
}
