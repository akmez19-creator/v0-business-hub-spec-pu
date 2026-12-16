import { loadContractorHome } from '@/lib/contractor-home'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { ContractorMobileLayout } from '@/components/contractor/mobile-layout'
import { ContractorDashboardContent } from '@/components/contractor/dashboard-content'

export default async function ContractorDashboardPage() {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const { data: profile } = await supabase
    .from('profiles')
    .select('*, contractor_id')
    .eq('id', user.id)
    .single()

  if (!profile) redirect('/dashboard')

  const home = await loadContractorHome(supabase, profile)

  if (!home) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <div className="text-center space-y-4 max-w-md">
          <div className="w-16 h-16 mx-auto rounded-full bg-amber-100 flex items-center justify-center">
            <svg className="w-8 h-8 text-amber-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <h2 className="text-xl font-semibold text-foreground">Account Not Linked</h2>
          <p className="text-muted-foreground">
            Your account has not been linked to a contractor record yet.
            Please contact an administrator to link your account.
          </p>
        </div>
      </div>
    )
  }

  return (
    <ContractorMobileLayout profile={profile} {...home.layout} totalEarnings={0}>
      <ContractorDashboardContent {...home.content} />
    </ContractorMobileLayout>
  )
}
