import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SWRConfig } from 'swr'
import AdIntelligenceDashboard from '../../../components/ad-intelligence/dashboard'
import { parseFilters } from '../../../lib/ad-intelligence/filters'
import { fixtureDashboard, fixtureResponse } from './fixtures'
import '../../../app/globals.css'

const initialParams = new URLSearchParams(window.location.search)
const mode = initialParams.get('fixture') ?? 'populated'
const filters = parseFilters(initialParams)

// The fixture cannot call a provider, read a session, or mutate the application's database.
window.fetch = async input => {
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin)
  if (url.origin !== window.location.origin) throw new Error('External requests are disabled in browser fixtures.')
  return fixtureResponse(url, mode)
}

function BrowserFixture() {
  const [ready, setReady] = useState(false)
  useEffect(() => { setReady(true) }, [])
  return <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
    <div data-fixture-ready={ready} className="min-h-screen bg-background text-foreground" style={{ fontFamily: 'Arial, sans-serif' }}>
      <aside className="border-b p-3 text-center text-xs text-muted-foreground">Isolated component check · synthetic fixtures · no database, authentication or provider access</aside>
      <main className="mx-auto max-w-[1664px] p-4 sm:p-6">
        <AdIntelligenceDashboard initialData={fixtureDashboard(filters, mode === 'empty')} initialFilters={filters} canRefresh />
      </main>
    </div>
  </SWRConfig>
}

createRoot(document.getElementById('root')!).render(<BrowserFixture />)
