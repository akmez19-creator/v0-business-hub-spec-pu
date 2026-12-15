'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Boxes, ChevronRight, ArrowLeft, Search, Settings2, ShoppingBag, Truck, Users, Wallet, X } from 'lucide-react'
import { getNavigationDestinations, type NavigationGroup } from './navigation-model'
import styles from './admin-module-home.module.css'

const modules = [
  { id: 'sales', title: 'Sales & customers', description: 'From the first conversation to the next order.', icon: ShoppingBag, groups: ['customers', 'intelligence', 'home'], color: 'blue', action: 'Open sales tools' },
  { id: 'delivery', title: 'Delivery operations', description: 'Organise the day. Keep every delivery moving.', icon: Truck, groups: ['operations'], color: 'green', action: 'Manage deliveries' },
  { id: 'stock', title: 'Stock & purchasing', description: 'Your products, suppliers and stock in one place.', icon: Boxes, groups: ['supply'], color: 'orange', action: 'Explore stock & purchases' },
  { id: 'finance', title: 'Finance', description: 'Follow collections, payments and payroll.', icon: Wallet, groups: ['finance'], color: 'purple', action: 'Open finance tools' },
  { id: 'team', title: 'Team', description: 'People, access and the working day.', icon: Users, groups: ['people'], color: 'pink', action: 'Manage your team' },
  { id: 'settings', title: 'Settings & tools', description: 'Configure your business and find system tools.', icon: Settings2, groups: ['system'], color: 'slate', action: 'Open settings & tools' },
] as const

const pages = getNavigationDestinations('admin').filter(page => page.href !== '/dashboard')

export function AdminModuleHome({ name }: { name: string }) {
  const toolsRef = useRef<HTMLHeadingElement>(null)
  const launcherRef = useRef<HTMLButtonElement | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const active = modules.find(module => module.id === selected)
  useEffect(() => {
    if (selected) toolsRef.current?.focus({ preventScroll: true })
  }, [selected])
  const search = query.trim().toLocaleLowerCase()
  const results = pages.filter(page => search
    ? `${page.label} ${page.section} ${page.purpose}`.toLocaleLowerCase().includes(search)
    : active?.groups.some(group => group === page.group as NavigationGroup))

  function closeTools() {
    setSelected(null)
    setQuery('')
    requestAnimationFrame(() => launcherRef.current?.focus({ preventScroll: true }))
  }

  return <div className={styles.home} data-detail={Boolean(active || search) || undefined}>
    <section className={styles.welcome} aria-labelledby="admin-welcome">
      <div className={styles.wordmark} aria-label="Made By Moris"><span className={styles.monogram} aria-hidden="true">m.</span><span>made by <strong>moris</strong><small>ADMIN WORKSPACE</small></span></div>
      <div className={styles.greeting}><h1 id="admin-welcome">Hello, {name.split(' ')[0]}.</h1><p>What would you like to do?</p></div>
    </section>

    <div className={styles.sectionHeading}><div><h2>Your workspace</h2></div><label className={styles.search}><Search aria-hidden="true" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Find a page or tool…" aria-label="Search admin tools" />{query && <button onClick={() => setQuery('')} aria-label="Clear search"><X /></button>}</label></div>

    {!search && <div className={styles.modules}>{modules.map(module => {
      const count = pages.filter(page => module.groups.some(group => group === page.group as NavigationGroup)).length
      return <button key={module.id} type="button" className={styles.module} data-tone={module.color} aria-pressed={selected === module.id} aria-controls="admin-module-tools" onClick={event => { launcherRef.current = event.currentTarget; setSelected(module.id) }}>
        <span className={styles.moduleTop}><span className={styles.icon}><module.icon aria-hidden="true" /></span><span className={styles.count}>{count} tools</span></span>
        <h3>{module.title}</h3><p>{module.description}</p><span className={styles.action}>{module.action}<ArrowRight aria-hidden="true" /></span>
      </button>
    })}</div>}

    <section id="admin-module-tools" className={styles.tools} aria-label="Module tools" hidden={!active && !search}>
      <div className={styles.toolsHeader}><button onClick={closeTools} aria-label="Back to modules"><ArrowLeft /></button><h2 ref={toolsRef} tabIndex={-1}>{search ? 'Search results' : active?.title}</h2><span role="status">{results.length} tools</span></div>
      <div className={styles.toolGrid}>{results.map(page => <Link key={page.href} href={page.href} prefetch={false} className={styles.tool}><page.icon aria-hidden="true" /><span><strong>{page.label}</strong><small>{page.purpose}</small></span><ChevronRight aria-hidden="true" /></Link>)}</div>
      {!results.length && <p className={styles.empty}>No matching tools. Try “stock”, “payments” or “customers”.</p>}
    </section>

    <nav className={styles.tvLinks} aria-label="Live business displays"><Link href="/dashboard/ads?view=tv" prefetch={false}>Sales TV <ArrowRight aria-hidden="true" /></Link><Link href="/dashboard/deliveries/tv" prefetch={false}>Operations TV <ArrowRight aria-hidden="true" /></Link></nav>
  </div>
}
