import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { loadConsoleData, parseConsoleFilters } from '@/lib/inbox-ai-agent/console-data'
import { AiAgentConsole } from '@/components/dashboard/ai-agent/console'

const ALLOWED = ['admin', 'manager']

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'AI Agent | AKMEZ Business Hub',
  description: 'The AI answering customers under its own account: every decision it took, what it held for the team, and the switches that govern it.',
}

export default async function AiAgentPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ALLOWED.includes(profile.role)) redirect('/dashboard')

  const params = await searchParams
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (typeof value === 'string') query.set(key, value)
  const filters = parseConsoleFilters(query)
  const initial = await loadConsoleData(filters).catch((error: unknown) => {
    console.error('[ai-agent] console data unavailable:', error instanceof Error ? error.message : error)
    return null
  })

  return (
    <div className="mx-auto w-full max-w-[1400px]">
      <AiAgentConsole initial={initial} initialFilters={filters} />
    </div>
  )
}
