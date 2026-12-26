'use client'

import Link from 'next/link'
import { ArrowLeft, ArrowUpRight, ChevronRight, Search, Star, Tv } from 'lucide-react'
import { adminModules, adminTvDestinations, getAdminNavigationDestinations } from './admin-navigation-model'
import styles from './admin-module-home.module.css'
import { AdminHomeLink } from './admin-home-link'

const defaultDestinations = getAdminNavigationDestinations()
const everydayPages = ['/dashboard/inbox', '/dashboard/deliveries', '/dashboard/deliveries/inventory', '/dashboard/deliveries/collections']

type BrowserProps = {
  destinations?: typeof defaultDestinations
  moduleId?: string | null
  query?: string
  pins?: string[]
  onTogglePin?: (href: string) => void
  onNavigate?: () => void
}

/** The same module cards and page list power both the dashboard and mobile menu. */
export function AdminModuleBrowser({ destinations = defaultDestinations, moduleId, query = '', pins = [], onTogglePin, onNavigate }: BrowserProps) {
  const pages = destinations.filter(page => page.href !== '/dashboard')
  const active = adminModules.find(module => module.id === moduleId)
  const search = query.trim().toLocaleLowerCase()
  const results = pages.filter(page => search
    ? `${page.label} ${page.section} ${page.purpose}`.toLocaleLowerCase().includes(search)
    : page.group === active?.id)

  if (active || search) return <div className={styles.browser}>
    <div className={styles.listHeading}><span>{search ? 'Matching pages' : 'Pages in this module'}</span><span role="status">{results.length}</span></div>
    <div className={styles.toolGrid}>{results.map(page => <div key={page.href} className={styles.toolRow}>
      <Link href={page.href} prefetch={false} className={styles.tool} onClick={onNavigate}>
        <span className={styles.toolIcon}><page.icon aria-hidden="true" /></span>
        <span><strong>{page.label}</strong><small>{search ? page.section : page.purpose}</small></span>
        <ChevronRight aria-hidden="true" />
      </Link>
      {onTogglePin && <button type="button" className={styles.pin} aria-label={`${pins.includes(page.href) ? 'Unpin' : 'Pin'} ${page.label}`} aria-pressed={pins.includes(page.href)} onClick={() => onTogglePin(page.href)}><Star aria-hidden="true" /></button>}
    </div>)}</div>
    {!results.length && <div className={styles.empty}><Search aria-hidden="true" /><strong>No matching pages</strong><span>Try “riders”, “stock” or “payments”.</span></div>}
  </div>

  return <div className={styles.modules}>{adminModules.map(module => {
    const count = pages.filter(page => page.group === module.id).length
    return <AdminHomeLink key={module.id} moduleId={module.id} onClick={onNavigate} className={styles.module}>
      <span className={styles.moduleTop}><span className={styles.icon}><module.icon aria-hidden="true" /></span><ArrowUpRight aria-hidden="true" /></span>
      <strong>{module.label}</strong><span className={styles.moduleDescription}>{module.description}</span><small>{count} pages</small>
    </AdminHomeLink>
  })}</div>
}

export function AdminModuleHome({ destinations = defaultDestinations, name, moduleId, pins = everydayPages, onTogglePin }: BrowserProps & { name: string }) {
  const pages = destinations.filter(page => page.href !== '/dashboard')
  const active = adminModules.find(module => module.id === moduleId)
  const shortcuts = pins.map(href => pages.find(page => page.href === href)).filter(page => page !== undefined).slice(0, 8)

  return <div className={styles.home}>
    {active ? <header className={styles.heading}>
      <AdminHomeLink className={styles.back}><ArrowLeft aria-hidden="true" />All modules</AdminHomeLink>
      <h1>{active.label}</h1><p>{active.description}</p>
    </header> : <>
      <header className={styles.heading}><span className={styles.eyebrow}>YOUR BUSINESS, CONNECTED</span><h1>Welcome back, {name.split(' ')[0]}<span>.</span></h1><p>Everything you need. One place to work.</p></header>
      {shortcuts.length > 0 && <section className={styles.shortcuts} aria-label="Your shortcuts">
        <div className={styles.sectionHeading}><h2>Quick access</h2><span>Your everyday pages</span></div>
        <div className={styles.quickGrid}>{shortcuts.map(page => <Link key={page.href} href={page.href} prefetch={false}><page.icon aria-hidden="true" /><span>{page.label}</span><ChevronRight aria-hidden="true" /></Link>)}</div>
      </section>}
      <div className={styles.sectionHeading}><h2>Business modules</h2><span>Explore your workspace</span></div>
    </>}
    <AdminModuleBrowser destinations={destinations} moduleId={moduleId} pins={pins} onTogglePin={onTogglePin} />
    {!active && <section className={styles.displays} aria-label="TV displays">
      <div><span className={styles.displaySymbol}><Tv aria-hidden="true" /></span><div><h2>The bigger picture</h2><p>Open your sales or delivery display.</p></div></div>
      <div className={styles.displayActions}>
        {adminTvDestinations.map(page => <Link key={page.href} href={page.href} prefetch={false}>
          <page.icon aria-hidden="true" />{page.label}<ArrowUpRight aria-hidden="true" />
        </Link>)}
      </div>
    </section>}
  </div>
}
