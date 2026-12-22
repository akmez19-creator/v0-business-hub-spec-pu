import 'server-only'
import type { Client } from 'pg'
import { createClient } from '@/lib/supabase/server'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { connectInboxDatabase } from '@/lib/messenger/pg'

export class CmsError extends Error {}
export function cmsErrorMessage(error: unknown): string {
  if (error instanceof CmsError) return error.message
  return 'Could not confirm the save. Refresh CMS Review and check the order before retrying.'
}

// A CMS decision and its history must either both commit or both disappear.
// The connection is privileged, so resolve the real session and check the
// actor inside the transaction. Support views cannot bypass phoneFetch.
export async function withCmsTransaction<T>(work: (db: Client, actorId: string) => Promise<T>): Promise<T> {
  if (await phoneContext()) throw new CmsError('Open CMS Review in your own account to save a decision.')
  const auth = await createClient()
  const { data: { user }, error } = await auth.auth.getUser()
  if (error || !user || user.app_metadata?.support_view) throw new CmsError('Sign in with your own admin or manager account.')
  const db = await connectInboxDatabase()
  try {
    await db.query('begin isolation level serializable')
    await db.query("set local lock_timeout = '3s'")
    await db.query("set local statement_timeout = '8s'")
    const actor = await db.query(
      "select id from public.profiles where id=$1 and (role='admin' or (role='manager' and approved is true)) for share",
      [user.id],
    )
    if (!actor.rows.length) throw new CmsError('Only approved managers and admins can review these orders.')
    // Attribute the existing CMS history trigger to the same signed-in actor.
    await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user.id])
    const result = await work(db, user.id)
    await db.query('commit')
    return result
  } catch (err) {
    await db.query('rollback').catch(() => {})
    if (!(err instanceof CmsError)) {
      const code = (err as { code?: string })?.code
      if (code === '40001' || code === '40P01' || code === '55P03') throw new CmsError('Another update is in progress. Refresh and check this order again.')
      console.error('CMS transaction failed', typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'unknown')
    }
    throw err
  } finally {
    await db.end().catch(() => {})
  }
}

function encode(value: unknown) {
  return value == null || typeof value === 'string' ? value : JSON.stringify(value)
}

export async function auditCms(db: Client, actorId: string, deliveryId: string, field: string,
  before: unknown, after: unknown, reason: string): Promise<void> {
  await db.query(
    `insert into public.delivery_change_log (delivery_id,changed_by,field,old_value,new_value,reason)
     values ($1,$2,$3,$4,$5,$6)`,
    [deliveryId, actorId, field, encode(before), encode(after), reason],
  )
}
