import type { SupabaseClient } from '@supabase/supabase-js'

const looksLikeEmail = (value: string | null | undefined) => Boolean(value && value.includes('@'))

/** "Hishaam@gmail.com" was stored as a name; a contractor is addressed by name everywhere. */
export function contractorDisplayName(profile: { name: string | null; email: string | null }): string {
  const raw = (!looksLikeEmail(profile.name) && profile.name?.trim()) || profile.email?.split('@')[0]?.trim() || 'Contractor'
  return raw.charAt(0).toUpperCase() + raw.slice(1)
}

export interface EnsureContractorResult {
  contractorId: string
  name: string
  created: boolean
  adopted: boolean
  selfRiderId: string | null
  retiredRiderIds: string[]
}

/**
 * A login with role "contractor" must OWN a contractors row (contractors.profile_id)
 * and profiles.contractor_id must point at it. The contractor dashboard, the
 * allocation calendar and the regions page all key on that row.
 *
 * Flipping profiles.role alone leaves a former rider with no row of his own
 * and profiles.contractor_id still naming his old employer, so he cannot be
 * allocated anything and his dashboard opens the employer's business.
 *
 * Every contractor also has a self-rider row carrying the same name (how
 * `contractorAsRider` finds him), so one is created under the new contractor.
 * Rider rows he held under other contractors are retired, never moved: their
 * delivery history belongs to the employer he rode for.
 */
export async function ensureContractorForUser(db: SupabaseClient, userId: string): Promise<EnsureContractorResult> {
  const { data: profile, error: profileErr } = await db
    .from('profiles')
    .select('id, name, email, phone, contractor_id, rider_id')
    .eq('id', userId)
    .single()
  if (profileErr || !profile) throw new Error(profileErr?.message ?? 'Profile not found')

  const name = contractorDisplayName(profile)
  let created = false
  let adopted = false

  const { data: own } = await db.from('contractors').select('id, name, is_active').eq('profile_id', userId).maybeSingle()
  let contractorId = own?.id as string | undefined
  let contractorName = (own?.name as string | undefined) ?? name

  if (contractorId && own && own.is_active === false) {
    const { error } = await db.from('contractors').update({ is_active: true, updated_at: new Date().toISOString() }).eq('id', contractorId)
    if (error) throw new Error(error.message)
  }

  if (!contractorId) {
    // A contractor row already typed by hand with this name and no login: link it rather than make a twin.
    const { data: orphan } = await db.from('contractors').select('id, name').ilike('name', name).is('profile_id', null).maybeSingle()
    if (orphan) {
      const { error } = await db
        .from('contractors')
        .update({ profile_id: userId, is_active: true, updated_at: new Date().toISOString() })
        .eq('id', orphan.id)
      if (error) throw new Error(error.message)
      contractorId = orphan.id
      contractorName = orphan.name
      adopted = true
    } else {
      const { data: inserted, error } = await db
        .from('contractors')
        .insert({ name, phone: profile.phone ?? null, email: profile.email ?? null, profile_id: userId, is_active: true })
        .select('id, name')
        .single()
      if (error || !inserted) throw new Error(error?.message ?? 'Could not create contractor')
      contractorId = inserted.id
      contractorName = inserted.name
      created = true
    }
  }

  if (!contractorId) throw new Error('Contractor row could not be resolved')
  const ownedId: string = contractorId

  const { data: riderRows } = await db
    .from('riders')
    .select('id, name, contractor_id, profile_id, is_active')
    .or(`profile_id.eq.${userId},contractor_id.eq.${ownedId}`)
  const rows = riderRows ?? []

  let selfRider = rows.find((r) => r.contractor_id === contractorId && String(r.name).toLowerCase() === contractorName.toLowerCase()) ?? null
  if (!selfRider) {
    const { data: inserted, error } = await db
      .from('riders')
      .insert({ name: contractorName, phone: profile.phone ?? null, contractor_id: contractorId, profile_id: userId, is_active: true })
      .select('id, name, contractor_id, profile_id, is_active')
      .single()
    if (error || !inserted) throw new Error(error?.message ?? 'Could not create self-rider')
    selfRider = inserted
  } else if (selfRider.is_active === false || selfRider.profile_id !== userId) {
    const { error } = await db
      .from('riders')
      .update({ is_active: true, profile_id: userId, updated_at: new Date().toISOString() })
      .eq('id', selfRider.id)
    if (error) throw new Error(error.message)
  }

  const retiredRiderIds = rows.filter((r) => r.profile_id === userId && r.contractor_id !== contractorId).map((r) => r.id as string)
  if (retiredRiderIds.length > 0) {
    const { error } = await db
      .from('riders')
      .update({ is_active: false, profile_id: null, updated_at: new Date().toISOString() })
      .in('id', retiredRiderIds)
    if (error) throw new Error(error.message)
  }

  const profilePatch: Record<string, unknown> = {
    contractor_id: contractorId,
    rider_id: selfRider.id,
    updated_at: new Date().toISOString(),
  }
  if (looksLikeEmail(profile.name)) profilePatch.name = contractorName
  const { error: profileUpdateErr } = await db.from('profiles').update(profilePatch).eq('id', userId)
  if (profileUpdateErr) throw new Error(profileUpdateErr.message)

  return { contractorId: ownedId, name: contractorName, created, adopted, selfRiderId: selfRider.id, retiredRiderIds }
}
