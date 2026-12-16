import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { AlertCircle, ShieldCheck } from 'lucide-react'
import AdIntelligenceDashboard from '@/components/ad-intelligence/dashboard'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { requireIntelligenceAccess } from '@/lib/ad-intelligence/access'
import { getConfiguration } from '@/lib/ad-intelligence/config'
import { FilterError, parseFilters } from '@/lib/ad-intelligence/filters'
import { IntelligenceAccessError } from '@/lib/ad-intelligence/guards'
import { loadDashboard } from '@/lib/ad-intelligence/store'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Mauritius Ad Intelligence | Made by Moris',
  description: 'Explore observed public Meta ads for Mauritius across sectors, with immutable history, advertiser activity and explained creative similarity.',
  robots: { index: false, follow: false },
}

export default async function AdIntelligencePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  try {
    const access = await requireIntelligenceAccess()
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(await searchParams)) {
      if (typeof value === 'string') params.set(key, value)
      else if (Array.isArray(value) && value.length) params.set(key, value[0])
    }
    const filters = parseFilters(params)
    const data = await loadDashboard(filters, getConfiguration())
    return <AdIntelligenceDashboard initialData={data} initialFilters={filters} canRefresh={access.role === 'admin'} />
  } catch (error) {
    if (error instanceof IntelligenceAccessError && error.status === 401) redirect('/auth/login?next=%2Fdashboard%2Fad-intelligence')
    const forbidden = error instanceof IntelligenceAccessError && error.status === 403
    const invalidFilters = error instanceof FilterError
    return <section className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Mauritius Ad Intelligence</h1>
      <Alert variant={forbidden ? 'default' : 'destructive'}>
        {forbidden ? <ShieldCheck aria-hidden="true" /> : <AlertCircle aria-hidden="true" />}
        <AlertTitle>{forbidden ? 'Access restricted' : invalidFilters ? 'Check your filters' : 'Saved data is temporarily unavailable'}</AlertTitle>
        <AlertDescription>{forbidden || invalidFilters ? error.message : 'The database could not be read. This is not an empty market result; no observations have been replaced or removed.'}</AlertDescription>
      </Alert>
      <Button asChild variant="outline" className="w-fit"><Link href={forbidden ? '/dashboard' : '/dashboard/ad-intelligence'}>{forbidden ? 'Back to dashboard' : 'Reload without filters'}</Link></Button>
    </section>
  }
}
