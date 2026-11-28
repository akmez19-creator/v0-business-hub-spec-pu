'use server'

import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { isAiAgent } from '@/lib/inbox-ai-agent/identity'
import { deliveryAddressDetailError } from '@/lib/confirmation-location'
import type { AddressRevision } from '@/lib/delivery-address'

const isOrderId = (id: unknown) => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)

async function dispatchAccess() {
  const client = await createClient()
  const { data: { user } } = await client.auth.getUser()
  if (!user) return null
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved').eq('id', user.id).maybeSingle()
  if (!profile || (profile.role !== 'admin' && (profile.role !== 'manager' || !profile.approved)) || await isAiAgent(user.id)) return null
  return { db, user }
}

export async function saveDispatchAddress(input: { id: string; locality: string; detail: string; revision: AddressRevision; pinConflict: boolean }) {
  const access = await dispatchAccess()
  if (!access) return { error: 'Only approved dispatch staff can verify addresses.' }
  if (!isOrderId(input.id) || typeof input.locality !== 'string' || !input.locality.trim() || input.locality.length > 160 || !input.revision) return { error: 'Refresh the order and check its locality before saving.' }
  const validation = deliveryAddressDetailError(input.locality, input.detail)
  if (validation) return { error: validation }
  const { data, error } = await access.db.rpc('save_verified_delivery_address', {
    p_id: input.id, p_actor: access.user.id, p_locality: input.locality.trim(), p_detail: input.detail.trim(),
    p_expected_at: input.revision.updatedAt, p_expected_rider: input.revision.riderId, p_expected_day: input.revision.day,
    p_pin_conflict: input.pinConflict === true,
  })
  if (error || !data?.ok) return { error: data?.error ?? 'Could not save the address. Refresh and try again.' }
  revalidatePath('/dashboard/deliveries/all')
  revalidatePath('/dashboard/inbox/confirmations')
  return { success: true as const, warning: data.committed ? 'Saved. This order is printed or loaded: tell the rider about the change.' : null }
}

export async function latestDispatchAddressChange(id: string) {
  const access = await dispatchAccess()
  if (!access || !isOrderId(id)) return { error: 'Address history is not available.' }
  const { data: change, error } = await access.db.from('delivery_change_log')
    .select('old_value, new_value, reason, created_at, changed_by').eq('delivery_id', id).eq('field', 'verified_address_detail')
    .order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (error) return { error: 'Could not load address history.' }
  if (!change) return { change: null }
  const { data: actor } = change.changed_by ? await access.db.from('profiles').select('name').eq('id', change.changed_by).maybeSingle() : { data: null }
  return { change: { before: change.old_value as string | null, after: change.new_value as string | null, reason: change.reason as string | null, at: change.created_at as string, by: actor?.name as string | undefined } }
}
