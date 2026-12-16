'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { KeyRound, Loader2, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { createSupplierUser, linkSupplierUser, newSupplierPassword } from '@/app/dashboard/purchasing/supplier-listings/actions'

export type SupplierUserRow = { id: string; name: string | null; email: string; approved: boolean; supplierId: string | null; supplierName: string | null; listings: number }

const input = 'h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'

export function SupplierUsers({ users, suppliers }: { users: SupplierUserRow[]; suppliers: { id: string; name: string }[] }) {
  const [pending, start] = useTransition()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [supplierId, setSupplierId] = useState('')
  const [shown, setShown] = useState<{ email: string; password: string } | null>(null)

  const create = () =>
    start(async () => {
      const res = await createSupplierUser({ name, email, supplierId: supplierId || undefined, newSupplierName: supplierId ? undefined : name })
      if (!res.ok) return void toast.error(res.error)
      setShown({ email: res.email, password: res.password })
      setOpen(false)
      setName('')
      setEmail('')
      setSupplierId('')
    })

  const reset = (u: SupplierUserRow) =>
    start(async () => {
      if (!window.confirm(`New password for ${u.email}? The old one stops working.`)) return
      const res = await newSupplierPassword(u.id)
      if (!res.ok) return void toast.error(res.error)
      setShown({ email: u.email, password: res.password })
    })

  const link = (u: SupplierUserRow, id: string) =>
    start(async () => {
      const res = await linkSupplierUser(u.id, id || null)
      if (!res.ok) toast.error(res.error ?? 'Could not link')
      else toast.success('Linked')
    })

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4" aria-labelledby="supplier-users">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="supplier-users" className="font-semibold">Supplier users</h2>
          <p className="text-xs text-muted-foreground">
            Users with the role <span className="font-medium text-foreground">Supplier</span>. They sign in at the normal login and land on their portal; the role can read nothing else of Made by Moris. Also in <Link href="/dashboard/admin/users" className="underline underline-offset-2">User Management</Link>.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <UserPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />New supplier user
        </Button>
      </div>

      {shown && (
        <div role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm">
          <p className="font-medium">Give these to the supplier (the password is shown only now):</p>
          <p className="mt-1 font-mono">Login: {shown.email}</p>
          <p className="font-mono">Password: {shown.password}</p>
          <button type="button" className="mt-1 text-xs underline" onClick={() => setShown(null)}>Done</button>
        </div>
      )}

      {open && (
        <div className="grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-4">
          <div className="space-y-1">
            <label htmlFor="su-name" className="text-xs font-medium">Name</label>
            <input id="su-name" value={name} onChange={(e) => setName(e.target.value)} className={input} placeholder="Shop or person" />
          </div>
          <div className="space-y-1">
            <label htmlFor="su-email" className="text-xs font-medium">Email (login)</label>
            <input id="su-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={input} placeholder="shop@example.com" autoCapitalize="none" />
          </div>
          <div className="space-y-1">
            <label htmlFor="su-supplier" className="text-xs font-medium">Lists for</label>
            <select id="su-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={input}>
              <option value="">New supplier named as above</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="flex items-end">
            <Button type="button" className="w-full" disabled={pending || !email || !name} onClick={create}>
              {pending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />}Create user
            </Button>
          </div>
        </div>
      )}

      {users.length > 0 ? (
        <ul className="divide-y divide-border text-sm">
          {users.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className="font-medium">{u.name || u.email} <span className="font-normal text-xs text-muted-foreground">· {u.email}</span></p>
                <p className="text-xs text-muted-foreground">{u.approved ? 'Approved' : 'Awaiting approval'} · {u.listings} product{u.listings === 1 ? '' : 's'}</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <label className="sr-only" htmlFor={`link-${u.id}`}>Supplier for {u.email}</label>
                <select id={`link-${u.id}`} value={u.supplierId ?? ''} onChange={(e) => link(u, e.target.value)} disabled={pending} className="h-9 rounded-lg border border-input bg-background px-2 text-xs">
                  <option value="">Not linked yet</option>
                  {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => reset(u)}>
                  <KeyRound className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />New password
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No supplier user yet.</p>
      )}
    </section>
  )
}
