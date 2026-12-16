'use client'

import Link from 'next/link'
import { useRef, useState } from 'react'
import { Smartphone, X } from 'lucide-react'
import { getNavigationDestinations, findCurrentDestination } from './navigation-model'
import styles from './dashboard-workspace.module.css'

const labels: Record<string, string> = {
  '/dashboard': 'Orders',
  '/dashboard/inbox': 'Inbox',
  '/dashboard/activity': 'Activity',
  '/dashboard/tools': 'Tools',
}
const pages = getNavigationDestinations('marketing_agent').sort((a, b) =>
  Object.keys(labels).indexOf(a.href) - Object.keys(labels).indexOf(b.href))

export function AgentNavigation({ pathname }: { pathname: string }) {
  const current = findCurrentDestination(pages, pathname)
  return <nav aria-label="Marketing" className={styles.agentNav}>
    {pages.map(page => <Link key={page.href} href={page.href} prefetch={false}
      aria-current={current?.href === page.href ? 'page' : undefined}>
      <page.icon aria-hidden="true" />{labels[page.href] ?? page.label}
    </Link>)}
  </nav>
}

export function MobileWindow() {
  const popup = useRef<Window | null>(null)
  const [blocked, setBlocked] = useState(false)

  function openMobile() {
    if (window.top !== window.self) return
    if (popup.current && !popup.current.closed) {
      popup.current.focus()
      return
    }
    // A real viewport also switches the inbox columns, dialogs and media queries.
    const child = window.open('', '_blank', 'popup,width=440,height=956,resizable=yes,scrollbars=yes')
    setBlocked(!child)
    if (!child) return
    child.opener = null
    child.location.replace(window.location.href)
    popup.current = child
  }

  return <div className={styles.mobileLaunch}>
    <button type="button" onClick={openMobile} title="Open this page in a phone-sized window">
      <Smartphone aria-hidden="true" />Mobile view
    </button>
    {blocked && <div role="alert">Allow pop-ups for this site and try again.
      <button type="button" aria-label="Dismiss" onClick={() => setBlocked(false)}><X /></button>
    </div>}
  </div>
}
