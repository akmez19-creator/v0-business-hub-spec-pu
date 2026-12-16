'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, ChevronRight, ArrowLeft, Search, X } from 'lucide-react'
import { adminModules as modules, getAdminNavigationDestinations } from './admin-navigation-model'
import styles from './admin-module-home.module.css'

const pages = getAdminNavigationDestinations().filter(page => page.href !== '/dashboard')

export function AdminModuleHome({ name }: { name: string }) {
  const toolsRef = useRef<HTMLHeadingElement>(null)
  const launcherRef = useRef<HTMLButtonElement | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const active = modules.find(module => module.id === selected)
  useEffect(() => {
    if (selected) toolsRef.current?.focus()
  }, [selected])
  const search = query.trim().toLocaleLowerCase()
  const results = pages.filter(page => search
    ? `${page.label} ${page.section} ${page.purpose}`.toLocaleLowerCase().includes(search)
    : active?.id === page.group)

  function closeTools() {
    setSelected(null)
    setQuery('')
    requestAnimationFrame(() => launcherRef.current?.focus({ preventScroll: true }))
  }

  return <div className={styles.home} data-detail={Boolean(active || search) || undefined}>
    <div className={styles.sectionHeading}><div><h1 id="admin-welcome">Your workspace</h1><p>{name.split(' ')[0]} · Admin</p></div><label className={styles.search}><Search aria-hidden="true" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Find a page…" aria-label="Search admin tools" />{query && <button onClick={() => setQuery('')} aria-label="Clear search"><X /></button>}</label></div>

    {!search && <div className={styles.modules}>{modules.map(module => {
      const count = pages.filter(page => module.id === page.group).length
      return <button key={module.id} type="button" className={styles.module} data-tone={module.color} aria-pressed={selected === module.id} aria-controls="admin-module-tools" onClick={event => { launcherRef.current = event.currentTarget; setSelected(module.id) }}>
        <span className={styles.moduleTop}><span className={styles.icon}><module.icon aria-hidden="true" /></span><span className={styles.count}>{count} tools</span></span>
        <h3>{module.label}</h3><ArrowRight className={styles.moduleArrow} aria-hidden="true" />
      </button>
    })}</div>}

    <section id="admin-module-tools" className={styles.tools} aria-label="Module tools" hidden={!active && !search}>
      <div className={styles.toolsHeader}><button onClick={closeTools} aria-label="Back to modules"><ArrowLeft /></button><h2 ref={toolsRef} tabIndex={-1}>{search ? 'Search results' : active?.label}</h2><span role="status">{results.length} tools</span></div>
      <div className={styles.toolGrid}>{results.map(page => <Link key={page.href} href={page.href} prefetch={false} className={styles.tool}><page.icon aria-hidden="true" /><span><strong>{page.label}</strong><small>{page.purpose}</small></span><ChevronRight aria-hidden="true" /></Link>)}</div>
      {!results.length && <p className={styles.empty}>No matching tools. Try “stock”, “payments” or “customers”.</p>}
    </section>


  </div>
}
