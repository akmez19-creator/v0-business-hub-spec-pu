/**
 * Repair a login whose role is "contractor" but which owns no contractor record.
 *
 *   pnpm exec tsx scripts/fix-contractor-login.ts --email=hishaam@gmail.com          (dry run)
 *   pnpm exec tsx scripts/fix-contractor-login.ts --email=hishaam@gmail.com --apply
 *
 * Uses the same ensureContractorForUser() the admin role dropdown now runs, so the
 * repair and the live path cannot drift.
 */
import { createClient } from '@supabase/supabase-js'
import { contractorDisplayName, ensureContractorForUser } from '../lib/contractors/ensure-contractor'

const arg = (flag: string) => process.argv.find((a) => a.startsWith(`--${flag}=`))?.split('=')[1]
const email = arg('email')?.toLowerCase()
const apply = process.argv.includes('--apply')
if (!email) {
  console.error('usage: --email=<login email> [--apply]')
  process.exit(1)
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('Need NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}
const db = createClient(url, key, { auth: { persistSession: false } })

async function snapshot(userId: string) {
  const [{ data: profile }, { data: own }, { data: pointed }, { data: riders }] = await Promise.all([
    db.from('profiles').select('id, email, name, role, contractor_id, rider_id').eq('id', userId).single(),
    db.from('contractors').select('id, name, is_active').eq('profile_id', userId).maybeSingle(),
    db.from('profiles').select('contractor_id').eq('id', userId).single().then(async (r) =>
      r.data?.contractor_id
        ? db.from('contractors').select('id, name, profile_id').eq('id', r.data.contractor_id).maybeSingle()
        : { data: null },
    ),
    db.from('riders').select('id, name, contractor_id, is_active, contractors(name)').eq('profile_id', userId),
  ])
  return { profile, own, pointed, riders: riders ?? [] }
}

async function main() {
  const { data: profile, error } = await db.from('profiles').select('id, name, email, role').ilike('email', email!).maybeSingle()
  if (error) throw error
  if (!profile) {
    console.error(`No profile with email ${email}`)
    process.exit(1)
  }

  const before = await snapshot(profile.id)
  console.log('\nBEFORE')
  console.log('  profile      :', before.profile)
  console.log('  owns row     :', before.own ?? 'NONE')
  console.log('  points at    :', before.pointed ?? 'nothing', before.pointed && before.pointed.profile_id !== profile.id ? '  <- NOT HIS' : '')
  console.log('  rider rows   :', before.riders.map((r: any) => `${r.name} under ${r.contractors?.name ?? '-'} (${r.is_active ? 'active' : 'inactive'})`))
  console.log('  would be named:', contractorDisplayName(profile))

  if (!apply) {
    console.log('\nDry run. Re-run with --apply to create/link the contractor record.')
    return
  }

  const result = await ensureContractorForUser(db, profile.id)
  console.log('\nAPPLIED', result)

  const after = await snapshot(profile.id)
  console.log('\nAFTER')
  console.log('  profile      :', after.profile)
  console.log('  owns row     :', after.own)
  console.log('  points at    :', after.pointed)
  const { data: team } = await db.from('riders').select('name, is_active, profile_id').eq('contractor_id', result.contractorId)
  console.log('  his riders   :', team)

  const ok = after.own?.id === result.contractorId && after.profile?.contractor_id === result.contractorId
  console.log(ok ? '\nOK: login owns its contractor row and profile points at it.' : '\nMISMATCH after apply - inspect above.')
  if (!ok) process.exit(1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
