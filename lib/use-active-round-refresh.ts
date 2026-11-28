'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

export function useActiveRoundRefresh(active: boolean) {
  const router = useRouter()
  useEffect(() => {
    if (!active) return
    const refresh = () => { if (document.visibilityState === 'visible') router.refresh() }
    const interval = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    return () => { window.clearInterval(interval); window.removeEventListener('focus', refresh) }
  }, [active, router])
}
