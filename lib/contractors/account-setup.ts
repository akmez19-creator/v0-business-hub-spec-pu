import 'server-only'
import type { Client } from 'pg'
import { z } from 'zod'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { createClient } from '@/lib/supabase/server'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { contractorDisplayName } from './ensure-contractor'

const id = z.string().uuid()
const choiceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('new') }).strict(),
  z.object({ type: z.literal('existing'), contractorId: id, reactivate: z.boolean() }).strict(),
])
export type SetupChoice = z.infer<typeof choiceSchema>
class SetupError extends Error {}
const review = 'An existing record may match. Open Link Account and verify the contractor before linking.'
const conflict = 'These records are already linked elsewhere. Check the existing owner before continuing.'
const key = (column: string) => `lower(regexp_replace(${column}, '[^[:alnum:]]', '', 'g'))`
const phone = (column: string) => `right(regexp_replace(${column}, '[^0-9]', '', 'g'), 8)`

/** New users have no employer or delivery history to move. In particular, never
 * run the rider-to-contractor promotion cleanup on a newly created login. */
export async function linkContractorRecords(db: Client, actorId: string, profileId: string, choice: SetupChoice, approve: boolean) {
  const actor = await db.query("select id from public.profiles where id=$1 and role='admin' and approved is true for share", [actorId])
  if (!actor.rows.length || actorId === profileId) throw new SetupError('An approved administrator must set up this contractor.')
  const profile = (await db.query(`select id, name, email, phone, contractor_id, rider_id
    from public.profiles where id=$1 and role='contractor' for update`, [profileId])).rows[0]
  if (!profile) throw new SetupError('This login is no longer a contractor. Refresh the accounts list.')
  const name = contractorDisplayName(profile)
  if (!profile.name?.trim() && !profile.email?.trim()) throw new SetupError('Add a contractor name first.')
  const selected = choice.type === 'existing' ? choice.contractorId : null
  const owned = (await db.query(`select id, name, is_active, profile_id from public.contractors
    where profile_id=$1 or id=$2 for update`, [profileId, selected])).rows
  let company = owned[0]
  if (owned.length > 1 || (selected && (!company || company.id !== selected)) ||
      (company?.profile_id && company.profile_id !== profileId) ||
      (profile.contractor_id && profile.contractor_id !== company?.id)) throw new SetupError(conflict)

  if (!company) {
    if (profile.rider_id) throw new SetupError(conflict)
    // A similar name is a warning only. Never infer ownership from an email,
    // a phone suffix, or a wildcard match on an editable sign-up name.
    const potential = await db.query(`select 1 from public.contractors where
      ${key('name')}=${key('$1::text')} or lower(trim(email))=nullif(lower(trim($2::text)),'')
      or (length(${phone('$3::text')})=8 and ${phone('phone')}=${phone('$3::text')})
      union all select 1 from public.riders where profile_id=$4 or ${key('name')}=${key('$1::text')}
      or (length(${phone('$3::text')})=8 and ${phone('phone')}=${phone('$3::text')}) limit 1`,
      [name, profile.email, profile.phone, profileId])
    if (potential.rows.length) throw new SetupError(review)
    company = (await db.query(`insert into public.contractors(name,phone,email,profile_id,is_active)
      values($1,$2,$3,$4,true) returning id,name`, [name,profile.phone,profile.email,profileId])).rows[0]
  } else {
    if (!company.is_active && !(choice.type === 'existing' && choice.reactivate)) {
      throw new SetupError('This contractor is inactive. Review and confirm reactivation first.')
    }
    if ((await db.query(`select id from public.profiles where contractor_id=$1 and role='contractor'
      and id<>$2 limit 1 for update`, [company.id,profileId])).rows.length) throw new SetupError(conflict)
    if (!company.is_active || !company.profile_id) {
      await db.query('update public.contractors set profile_id=$1, is_active=true, updated_at=now() where id=$2', [profileId,company.id])
    }
  }
  const candidates = (await db.query(`select id,profile_id,contractor_id,is_active from public.riders
    where profile_id=$1 or id=$2 or (contractor_id=$3 and ${key('name')}=${key('$4::text')}) for update`,
    [profileId, profile.rider_id, company.id, company.name])).rows
  let self = candidates[0]
  if (candidates.length > 1 || (profile.rider_id && self?.id !== profile.rider_id) ||
      (self && (self.contractor_id !== company.id || (self.profile_id && self.profile_id !== profileId)))) {
    throw new SetupError('Check the existing rider links. No rider was reassigned.')
  }
  if (self) {
    if (!self.is_active) throw new SetupError('Review the inactive rider in Team before linking.')
    if ((await db.query('select id from public.profiles where rider_id=$1 and id<>$2 limit 1 for update',
      [self.id,profileId])).rows.length) throw new SetupError(conflict)
    if (!self.profile_id) {
      if (!selected && profile.rider_id !== self.id) throw new SetupError(review)
      await db.query('update public.riders set profile_id=$1, updated_at=now() where id=$2', [profileId,self.id])
    }
  } else {
    self = (await db.query(`insert into public.riders(name,phone,contractor_id,profile_id,is_active)
      values($1,$2,$3,$4,true) returning id`, [company.name,profile.phone,company.id,profileId])).rows[0]
  }
  await db.query(`update public.profiles set contractor_id=$2,rider_id=$3,updated_at=now(),
    approved=case when $4 then true else approved end where id=$1`, [profileId,company.id,self.id,approve])
  return { contractorId: company.id as string, riderId: self.id as string }
}

type SetupResult =
  | {success:true, contractorId:string, riderId:string, error?:never}
  | {success?:never, error:string}

export async function provisionContractor(profileId: string, choice: SetupChoice, approve = false): Promise<SetupResult> {
  if (!id.safeParse(profileId).success || !choiceSchema.safeParse(choice).success) return {error:'Check the account and contractor selection.'}
  if (await phoneContext()) return {error:'Open your own admin account to link a contractor.'}
  const auth = await createClient()
  const {data:{user},error} = await auth.auth.getUser()
  if (error || !user || user.app_metadata?.support_view) return {error:'Sign in with your own admin account.'}
  let db:Client|undefined
  try {
    db = await connectInboxDatabase()
    await db.query('begin isolation level serializable')
    await db.query("set local lock_timeout='3s'")
    await db.query("set local statement_timeout='8s'")
    const result = await linkContractorRecords(db,user.id,profileId,choice,approve)
    await db.query('commit')
    return {success:true, ...result}
  } catch (e) {
    await db?.query('rollback').catch(()=>{})
    return {error:e instanceof SetupError ? e.message : 'Could not verify contractor setup. Refresh Accounts before retrying.'}
  } finally { await db?.end().catch(()=>{}) }
}
