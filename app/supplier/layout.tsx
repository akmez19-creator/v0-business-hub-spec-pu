import type { Metadata } from 'next'
import type React from 'react'

export const metadata: Metadata = {
  title: 'Supplier portal | Made by Moris',
  description: 'List your products for Made by Moris: photos, videos, cost prices by quantity, styles and retail price.',
  robots: { index: false, follow: false },
}

export default function SupplierLayout({ children }: { children: React.ReactNode }) {
  return <div data-mobile-workspace className="min-h-dvh bg-background text-foreground">{children}</div>
}
