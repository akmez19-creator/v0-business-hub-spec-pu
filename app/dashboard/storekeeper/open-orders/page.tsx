import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { loadStaleOpenOrders } from '@/lib/stale-open-orders-actions'
import { OpenOrdersContent } from '@/components/storekeeper/open-orders-content'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Calls & scheduling | Made by Moris' }

export default async function OpenOrdersPage({ searchParams }: { searchParams: Promise<{ focus?: string | string[] }> }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const { data: profile } = await createAdminClient().from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const data = await loadStaleOpenOrders()
  if ('error' in data) return <p role="alert" className="p-6 text-sm text-destructive">Could not load the open orders: {data.error}</p>
  const { focus } = await searchParams
  const focusId = focus === undefined ? undefined : typeof focus === 'string' && /^[a-f0-9-]{36}$/i.test(focus) ? focus.toLowerCase() : ''
  return <OpenOrdersContent key={focusId} focusId={focusId} data={data} />
}
