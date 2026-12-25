import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { RecruitmentPanel } from '@/components/recruitment/panel'

export const dynamic='force-dynamic'
export const metadata={ title:'Recruitment | Made by Moris' }

export default async function RecruitmentPage() {
  if (await phoneContext()) redirect('/dashboard')
  const auth=await createClient()
  const {data:{user}}=await auth.auth.getUser()
  if (!user || user.app_metadata?.support_view) redirect('/auth/login')
  const {data}=await createAdminClient().from('profiles').select('role,approved').eq('id',user.id).single()
  if (!data?.approved || !['admin','storekeeper'].includes(data.role)) redirect('/dashboard')
  return <RecruitmentPanel />
}
