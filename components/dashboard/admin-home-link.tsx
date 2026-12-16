'use client'

import Link from 'next/link'
import type { AnchorHTMLAttributes } from 'react'

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { moduleId?: string | null }

/** Module selection is client-only state. Keep history and deep links without refetching dashboard data. */
export function AdminHomeLink({ moduleId, onClick, ...props }: Props) {
  const href = moduleId ? `/dashboard?module=${encodeURIComponent(moduleId)}` : '/dashboard'
  return <Link {...props} href={href} prefetch={false} onClick={event => {
    onClick?.(event)
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (props.target && props.target !== '_self') || props.download !== undefined) return
    if (window.location.pathname !== '/dashboard') return
    event.preventDefault()
    if (`${window.location.pathname}${window.location.search}` !== href) window.history.pushState(null, '', href)
  }} />
}
