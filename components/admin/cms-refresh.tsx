'use client'

import { useEffect, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { RefreshCw } from 'lucide-react'

// Refresh at expiry or midnight, including a tab restored after sleeping.
// Avoid removing a row while someone has a dialog or an input open.
export function CmsRefresh({ nextAt }: { nextAt: number | null }) {
  const router = useRouter()
  const [busy, startTransition] = useTransition()
  useEffect(() => {
    if (nextAt === null) return
    let timer: ReturnType<typeof setTimeout>
    const check = () => {
      clearTimeout(timer)
      if (document.hidden) return
      const remaining = nextAt - Date.now()
      if (remaining > 0) timer = setTimeout(check, remaining + 500)
      else if (document.querySelector('[role="dialog"],[role="menu"],input:focus,textarea:focus')) timer = setTimeout(check, 10000)
      else router.refresh()
    }
    check()
    document.addEventListener('visibilitychange', check)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [nextAt, router])
  return <button type="button" onClick={() => startTransition(() => router.refresh())} disabled={busy}
    className="inline-flex min-h-11 items-center gap-2 rounded-xl border bg-card px-3 text-sm font-medium hover:bg-muted">
    <RefreshCw aria-hidden="true" className={busy ? 'size-4 animate-spin' : 'size-4'} />
    Refresh
  </button>
}
