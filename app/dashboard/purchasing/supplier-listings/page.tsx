import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { STATUS_LABEL, type ListingRow, type ListingStatus } from '@/lib/supplier-portal/listing-schema'
import { ListingReviewCard } from '@/components/purchasing/supplier-listing-review'
import { SupplierUsers, type SupplierUserRow } from '@/components/purchasing/supplier-users'
import { cn } from '@/lib/utils'

export const metadata = {
  title: 'Supplier listings',
  description: 'Products local suppliers list for Made by Moris through the supplier portal: media, cost by quantity, styles and retail price.',
}

const TABS: ListingStatus[] = ['submitted', 'accepted', 'rejected', 'draft']

export default async function SupplierListingsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const { status: rawStatus } = await searchParams
  const status: ListingStatus = TABS.includes(rawStatus as ListingStatus) ? (rawStatus as ListingStatus) : 'submitted'

  const [{ data: listingRows }, { data: counts }, { data: supplierProfiles }, { data: suppliers }] = await Promise.all([
    db.from('supplier_listings').select('*, local_suppliers(name)').eq('status', status).order(status === 'draft' ? 'updated_at' : 'submitted_at', { ascending: false }).limit(200),
    db.from('supplier_listings').select('status, supplier_id'),
    db.from('profiles').select('id, name, email, approved, supplier_id').eq('role', 'supplier').order('created_at'),
    db.from('local_suppliers').select('id, name').order('name'),
  ])
  const tally = (s: ListingStatus) => (counts ?? []).filter((c) => c.status === s).length
  const listings = (listingRows ?? []) as (ListingRow & { local_suppliers: { name: string } | null })[]
  const supplierName = new Map((suppliers ?? []).map((s) => [s.id as string, s.name as string]))
  const users: SupplierUserRow[] = (supplierProfiles ?? []).map((p) => ({
    id: p.id as string,
    name: (p.name as string | null) ?? null,
    email: p.email as string,
    approved: !!p.approved,
    supplierId: (p.supplier_id as string | null) ?? null,
    supplierName: p.supplier_id ? supplierName.get(p.supplier_id as string) ?? null : null,
    listings: (counts ?? []).filter((c) => c.supplier_id === p.supplier_id).length,
  }))

  return (
    <main className="mx-auto max-w-6xl space-y-5 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Supplier listings</h1>
        <p className="text-sm text-muted-foreground text-pretty">
          Products that users with the Supplier role send from their portal: photos and videos, their best cost, prices by quantity, styles and retail price. Accept what you want to buy; a declined product goes back with your note.
        </p>
      </div>

      <SupplierUsers users={users} suppliers={(suppliers ?? []).map((s) => ({ id: s.id as string, name: s.name as string }))} />

      <nav aria-label="Listing status" className="flex flex-wrap gap-1.5">
        {TABS.map((s) => (
          <Link
            key={s}
            href={`?status=${s}`}
            aria-current={s === status ? 'page' : undefined}
            className={cn('rounded-full border px-3 py-1 text-sm', s === status ? 'border-primary bg-primary/15 text-primary' : 'border-border text-muted-foreground hover:bg-muted')}
          >
            {STATUS_LABEL[s]} <span className="tabular-nums">{tally(s)}</span>
          </Link>
        ))}
      </nav>

      {listings.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          {status === 'submitted' ? 'Nothing waiting. New products from suppliers land here.' : `No ${STATUS_LABEL[status].toLowerCase()} product.`}
        </p>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {listings.map((l) => (
            <li key={l.id}>
              <ListingReviewCard listing={l} supplierName={l.local_suppliers?.name ?? 'Supplier'} />
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
