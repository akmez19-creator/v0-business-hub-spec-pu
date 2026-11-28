import type { ReactNode } from 'react'
import { ArrowUpRight, Database, type LucideIcon } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { sanitizePublicUrl } from '@/lib/ad-intelligence/urls'
import { cn } from '@/lib/utils'

export const NUMBER = new Intl.NumberFormat('en-GB')
export const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 })
const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Indian/Mauritius' })
const TIME = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Mauritius' })

export function observedDate(value: string | null | undefined, time = false) {
  if (!value) return 'Not observed yet'
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) ? (time ? TIME : DATE).format(parsed) : 'Not reported'
}

export function External({ url, children, className }: { url: string | null | undefined; children: ReactNode; className?: string }) {
  const href = sanitizePublicUrl(url)
  if (!href) return <span className={className}>{children}</span>
  return <a href={href} target="_blank" rel="noopener noreferrer" className={cn('inline-flex min-w-0 items-center gap-1 underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring', className)}>
    {children}<ArrowUpRight className="size-3 shrink-0" aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
  </a>
}

export function EmptyPanel({ icon: Icon = Database, title, children }: { icon?: LucideIcon; title: string; children: ReactNode }) {
  return <Empty className="min-h-44 px-4 py-7">
    <EmptyHeader><EmptyMedia variant="icon"><Icon aria-hidden="true" /></EmptyMedia><EmptyTitle>{title}</EmptyTitle><EmptyDescription>{children}</EmptyDescription></EmptyHeader>
  </Empty>
}

export function Metric({ label, value, description, icon: Icon }: { label: string; value: number; description: string; icon: LucideIcon }) {
  return <Card className="min-w-0 gap-3 py-5">
    <CardHeader className="px-5"><div className="flex items-start justify-between gap-3"><CardTitle><span className="text-sm font-medium">{label}</span></CardTitle><Icon className="size-4 shrink-0 text-primary" aria-hidden="true" /></div></CardHeader>
    <CardContent className="px-5"><p className="text-3xl font-semibold tracking-tight tabular-nums">{NUMBER.format(value)}</p><CardDescription className="mt-2">{description}</CardDescription></CardContent>
  </Card>
}

export function Datum({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-words text-sm">{children}</dd></div>
}

export async function fetchIntelligence<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' })
  if (!response.ok) {
    const message = response.status === 401 ? 'Your session has expired. Sign in again to continue.'
      : response.status === 403 ? 'Your account does not have access to Ad Intelligence.'
      : response.status === 400 ? 'These filters are invalid. Check the ranges and try again.'
      : 'Saved observations could not be loaded. Please try again.'
    throw new Error(message)
  }
  return response.json() as Promise<T>
}
