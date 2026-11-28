import { notFound, redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/server'
import { getSupplierSession, supplierRedirect } from '@/lib/supplier-portal/auth'
import type { ListingRow } from '@/lib/supplier-portal/listing-schema'
import { PortalHeader } from '@/components/supplier/portal-header'
import { ListingForm } from '@/components/supplier/listing-form'

export default async function SupplierListingPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSupplierSession()
  if (session.state !== 'ok') redirect(supplierRedirect(session))
  const { id } = await params

  let listing: ListingRow | null = null
  if (id !== 'new') {
    if (!/^[0-9a-f-]{36}$/.test(id)) notFound()
    const db = createAdminClient()
    const { data } = await db.from('supplier_listings').select('*').eq('id', id).eq('supplier_id', session.supplierId).maybeSingle()
    if (!data) notFound()
    listing = data as ListingRow
  }

  return (
    <>
      <PortalHeader supplierName={session.supplierName} name={session.name} />
      <main className="mx-auto max-w-3xl px-4 py-5">
        <ListingForm supplierId={session.supplierId} listing={listing} />
      </main>
    </>
  )
}
