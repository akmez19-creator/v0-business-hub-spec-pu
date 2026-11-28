import Link from 'next/link'
import { LogOut } from 'lucide-react'

export function PortalHeader({ supplierName, name }: { supplierName: string; name?: string }) {
  const initials = supplierName.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()
  return (
    <header className="sticky top-0 z-30 border-b border-white/5 bg-background/80 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-3 px-4">
        <Link href="/supplier" className="flex min-w-0 items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-orange-700 text-sm font-bold text-primary-foreground shadow-lg shadow-primary/25" aria-hidden="true">{initials}</span>
          <span className="min-w-0">
            <span className="block truncate text-base font-semibold leading-tight">{supplierName}</span>
            <span className="block truncate text-xs text-muted-foreground">Supplier portal{name && name !== supplierName ? ` · ${name}` : ''}</span>
          </span>
        </Link>
        <form action="/auth/sign-out" method="POST">
          <button type="submit" className="inline-flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Sign out">
            <LogOut className="h-5 w-5" aria-hidden="true" />
          </button>
        </form>
      </div>
    </header>
  )
}
