import { redirect } from 'next/navigation'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { createClient } from '@/lib/supabase/server'
import { loadSnapshot } from '@/lib/mega-ai/load'
import { MegaConsole } from './console'

export const dynamic='force-dynamic'
export const runtime='nodejs'
export const metadata={title:'Mega AI | Made by Moris'}

export default async function MegaPage() {
  if (await phoneContext()) redirect('/dashboard')
  const auth=await createClient()
  const {data:{user},error}=await auth.auth.getUser()
  if (error || !user) redirect('/auth/login')
  if (user.app_metadata?.support_view) redirect('/dashboard')
  const {data}=await auth.from('profiles').select('role,approved').eq('id',user.id).single()
  if (!data?.approved || data.role!=='admin') redirect('/dashboard')
  const snapshot=await loadSnapshot(user.id).catch(()=>{
    console.error('[mega-ai] Read-only summary unavailable')
    return null
  })
  if (!snapshot) return <div role="alert" className="mx-auto mt-10 max-w-lg rounded-2xl border bg-card p-6">
    <h1 className="font-semibold">Mega AI couldn’t verify the current figures</h1>
    <p className="mt-2 text-sm text-muted-foreground">The Sales and Recruitment workers run independently of this page.</p>
    <a href="/dashboard/mega-ai" className="mt-4 inline-block underline">Try again</a>
  </div>
  return <MegaConsole key={snapshot.at} snapshot={snapshot}/>
}
