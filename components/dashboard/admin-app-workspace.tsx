'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { ArrowUpRight, ChevronDown, ChevronRight, Grid2X2, Home, LogOut, Search, Smartphone, Star, User, X } from 'lucide-react'
import type { Profile } from '@/lib/types'
import { createClient } from '@/lib/supabase/client'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { SwitchAccountMenuItem } from './switch-account'
import { adminModules, adminShortcutHrefs, adminTvDestinations, findAdminDestination, getAdminNavigationDestinations } from './admin-navigation-model'
import { AdminModuleBrowser, AdminModuleHome } from './admin-module-home'
import styles from './admin-app-workspace.module.css'
import { AdminHomeLink } from './admin-home-link'
import { AdminAccountPanel } from './admin-account-panel'

const defaultPins = ['/dashboard/inbox', '/dashboard/deliveries', '/dashboard/deliveries/inventory', '/dashboard/deliveries/collections']

export function AdminAppWorkspace({ profile, children, showMcb = false, showAiManagement = false }: { profile: Profile; children: ReactNode; showMcb?: boolean; showAiManagement?: boolean }) {
  const allowAi = showAiManagement && profile.role === 'admin' && profile.approved === true
  const pages = useMemo(() => getAdminNavigationDestinations(showMcb, allowAi), [showMcb, allowAi])
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const router = useRouter()
  const isHome = pathname === '/dashboard'
  const moduleId = isHome ? searchParams.get('module') : null
  const current = findAdminDestination(pathname, searchParams.toString(), pages)
  const isTv = adminTvDestinations.some(page => page.href === current?.href)
  const activeModule = adminModules.find(module => module.id === (isHome ? moduleId : current?.group))
  const currentTitle = isHome ? activeModule?.label ?? 'Home' : pathname === '/dashboard/profile' ? 'Profile settings' : current?.label ?? 'Workspace'
  const [menu, setMenu] = useState<'modules' | 'search' | 'shortcuts' | null>(null)
  const [query, setQuery] = useState('')
  const [accountPanel, setAccountPanel] = useState(false)
  const accountPanelButton = useRef<HTMLButtonElement>(null)
  const [notice, setNotice] = useState('')
  const [signingOut, setSigningOut] = useState(false)
  const [preferences, setPreferences] = useState<{ key: string; pins: string[] } | null>(null)
  const storageKey = `akmez.workspace.v1.${profile.id}.admin`
  const pins = preferences?.key === storageKey ? preferences.pins : defaultPins
  const mainRef = useRef<HTMLElement>(null)
  const activePageRef = useRef<HTMLAnchorElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const launcherRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    let next = defaultPins
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
      if (saved && Array.isArray(saved.pins)) next = adminShortcutHrefs(saved.pins, pages)
    } catch { /* Preferences are optional. */ }
    setPreferences({ key: storageKey, pins: next })
  }, [storageKey, pages])

  useEffect(() => {
    setMenu(null)
    setQuery('')
    mainRef.current?.scrollTo({ top: 0, behavior: 'instant' })
  }, [pathname, moduleId])

  useEffect(() => {
    activePageRef.current?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' })
  }, [current?.href])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'k') return
      const anotherDialog = Array.from(document.querySelectorAll('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], dialog[open]')).some(element => element !== dialogRef.current)
      if (anotherDialog || document.querySelector('body > .fixed.inset-0[class~="z-[9999]"]')) return
      event.preventDefault()
      if (menu) searchRef.current?.focus()
      else {
        launcherRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        setQuery(''); setMenu('search')
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [menu])

  function openMenu(mode: 'modules' | 'search' | 'shortcuts', launcher: HTMLElement) {
    launcherRef.current = launcher
    setQuery(''); setNotice(''); setMenu(mode)
  }

  function togglePin(href: string) {
    if (!pages.some(page => page.href === href)) return
    if (!pins.includes(href) && pins.length >= 8) { setNotice('Unpin a page to make room for another shortcut.'); return }
    const next = pins.includes(href) ? pins.filter(item => item !== href) : [...pins, href]
    setPreferences({ key: storageKey, pins: next })
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
      localStorage.setItem(storageKey, JSON.stringify({ ...saved, pins: next }))
      setNotice(pins.includes(href) ? 'Shortcut removed.' : 'Shortcut saved.')
    } catch { setNotice('Shortcut updated for this visit. Browser storage is unavailable.') }
  }

  async function signOut() {
    setSigningOut(true)
    try {
      const { error } = await createClient().auth.signOut()
      if (error) throw error
      router.push('/auth/login'); router.refresh()
    } catch { setSigningOut(false); setNotice('Could not sign out. Please try again.') }
  }

  return <div className={styles.app} data-account-panel={accountPanel || undefined} data-dashboard-shell data-admin-experience data-admin-home={isHome || undefined}>
    <a href="#akmez-workspace-content" className={styles.skip}>Skip to page content</a>
    <aside className={styles.sidebar} aria-label="Admin navigation">
      <AdminHomeLink className={styles.brand} aria-label="Made By Moris home"><img width="39" height="39" alt="" src="/brand/mark.svg" className="size-[34px] shrink-0 lg:size-[39px]" /><span><strong>made by moris</strong><small>BUSINESS WORKSPACE</small></span></AdminHomeLink>
      <div className={styles.workspaceTag}><span>M</span><div><strong>My business</strong><small>Administrator</small></div><span className={styles.adminTag}>ADMIN</span></div>
      <nav className={styles.navigation} aria-label="Business modules">
        <AdminHomeLink aria-current={isHome && !activeModule ? 'page' : undefined}><Home aria-hidden="true" /><span>Home</span></AdminHomeLink>
        <span className={styles.navLabel}>WORKSPACE</span>
        {adminModules.map(module => <AdminHomeLink key={module.id} moduleId={module.id} aria-current={activeModule?.id === module.id ? 'page' : undefined}><module.icon aria-hidden="true" /><span>{module.label}</span>{activeModule?.id === module.id && <span className={styles.activeDot} />}</AdminHomeLink>)}
        <span className={styles.navLabel}>TV DISPLAYS</span>
        {adminTvDestinations.map(page => <Link key={page.href} href={page.href} prefetch={false} aria-current={current?.href === page.href ? 'page' : undefined}><page.icon aria-hidden="true" /><span>{page.label}</span><ArrowUpRight aria-hidden="true" /></Link>)}
      </nav>
      <button className={styles.sidebarShortcut} onClick={event => openMenu('shortcuts', event.currentTarget)}><Star aria-hidden="true" /><span>Your shortcuts</span><ChevronRight aria-hidden="true" /></button>
      <div className={styles.sidebarFooter}><span className={styles.footerMark}>m.</span><span>A little clearer.<br /><strong>A lot more connected.</strong></span></div>
    </aside>

    <header className={styles.topbar}>
      <AdminHomeLink className={styles.mobileBrand} aria-label="Made By Moris home"><img width="39" height="39" alt="" src="/brand/mark.svg" className="size-[34px] shrink-0 lg:size-[39px]" /><strong>made by moris</strong></AdminHomeLink>
      <div className={styles.breadcrumb}><span>{activeModule && !isHome ? activeModule.label : 'Workspace'}</span><ChevronRight aria-hidden="true" /><strong>{currentTitle}</strong></div>
      <button className={styles.searchButton} onClick={event => openMenu('search', event.currentTarget)} aria-label="Search all workspace pages"><Search aria-hidden="true" /><span>Search anything…</span><kbd>⌘ K</kbd></button>
      <div className={styles.accountActions}>
        <button ref={accountPanelButton} className={styles.accountsButton} aria-label="Accounts" aria-expanded={accountPanel} onClick={() => setAccountPanel(value => !value)}><Smartphone aria-hidden="true" /><span>Accounts</span></button>
        <DropdownMenu><DropdownMenuTrigger asChild><button className={styles.account} aria-label="Open account menu"><span className={styles.avatar}>{(profile.name || profile.email).charAt(0).toUpperCase()}</span><span><strong>{profile.name || 'My account'}</strong><small>Administrator</small></span><ChevronDown aria-hidden="true" /></button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className={styles.accountMenu}>
            <DropdownMenuLabel>{profile.name || 'Your account'}</DropdownMenuLabel><DropdownMenuSeparator />
            <DropdownMenuItem asChild><Link href="/dashboard/profile" prefetch={false}><User aria-hidden="true" />Profile settings</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><a href="/brand/Made-by-Moris.zip" download>Download logo pack</a></DropdownMenuItem>
            <DropdownMenuItem onClick={() => { launcherRef.current = null; setQuery(''); setMenu('shortcuts') }}><Star aria-hidden="true" />Your shortcuts</DropdownMenuItem>
            <SwitchAccountMenuItem scope={profile.id} /><DropdownMenuSeparator />
            <DropdownMenuItem disabled={signingOut} onClick={signOut}><LogOut aria-hidden="true" />{signingOut ? 'Signing out…' : 'Sign out'}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>

    <main ref={mainRef} id="akmez-workspace-content" tabIndex={-1} className={styles.main} data-dashboard-workspace>
      <div className={styles.content} data-dashboard-content data-home={isHome || undefined} data-tv={isTv || undefined}>
        {!isHome && activeModule && <nav className={styles.pageTabs} aria-label="Pages in this module">{pages.filter(page => page.group === activeModule.id).map(page => <Link key={page.href} href={page.href} prefetch={false} ref={current?.href === page.href ? activePageRef : undefined} aria-current={current?.href === page.href ? 'page' : undefined}>{page.label}</Link>)}</nav>}
        {isHome ? <AdminModuleHome destinations={pages} name={profile.name || 'there'} moduleId={moduleId} pins={pins} onTogglePin={togglePin} /> : children}
      </div>
    </main>

    <nav className={styles.bottomNav} aria-label="Mobile navigation">
      <AdminHomeLink aria-current={isHome && !activeModule ? 'page' : undefined}><Home aria-hidden="true" /><span>Home</span></AdminHomeLink>
      <button onClick={event => openMenu('modules', event.currentTarget)} aria-haspopup="dialog" aria-expanded={menu === 'modules'} data-active={Boolean(activeModule) || undefined}><Grid2X2 aria-hidden="true" /><span>Modules</span></button>
      {adminTvDestinations.map(page => (
        <Link key={page.href} href={page.href} prefetch={false} aria-current={current?.href === page.href ? 'page' : undefined}>
          <page.icon aria-hidden="true" /><span>{page.label}</span>
        </Link>
      ))}
    </nav>
    {accountPanel && <AdminAccountPanel onClose={() => { setAccountPanel(false); accountPanelButton.current?.focus() }} />}
    <p className={styles.srOnly} role="status">{notice}</p>

    <Dialog open={menu !== null} onOpenChange={value => { if (!value) setMenu(null) }}>
      <DialogContent ref={dialogRef} className={styles.menuDialog} showCloseButton={false} onOpenAutoFocus={event => { if (menu === 'search') { event.preventDefault(); searchRef.current?.focus() } }} onCloseAutoFocus={event => { event.preventDefault(); if (launcherRef.current?.isConnected) launcherRef.current.focus(); else mainRef.current?.focus({ preventScroll: true }) }}>
        <div className={styles.dialogHeading}><div><DialogTitle>{menu === 'shortcuts' ? 'Your shortcuts' : menu === 'search' ? 'Find your next page' : 'Business modules'}</DialogTitle><DialogDescription>{menu === 'shortcuts' ? 'Your pinned pages, ready to open.' : 'The same workspace, wherever you are.'}</DialogDescription></div><button onClick={() => setMenu(null)} aria-label="Close workspace menu"><X aria-hidden="true" /></button></div>
        <label className={styles.dialogSearch}><Search aria-hidden="true" /><input ref={searchRef} value={query} onChange={event => setQuery(event.target.value)} placeholder="Search pages, tools, modules…" aria-label="Search workspace pages" />{query && <button aria-label="Clear menu search" onClick={() => { setQuery(''); searchRef.current?.focus() }}><X aria-hidden="true" /></button>}</label>
        <div className={styles.dialogContent}>
          {menu === 'shortcuts' && !query.trim() ? <div className={styles.shortcutList}>{pins.length ? pins.map(href => { const page = pages.find(item => item.href === href); return page ? <div key={href}><Link href={href} prefetch={false} onClick={() => setMenu(null)}><page.icon aria-hidden="true" /><span>{page.label}</span><ChevronRight aria-hidden="true" /></Link><button aria-label={`Unpin ${page.label}`} onClick={() => togglePin(href)}><Star aria-hidden="true" /></button></div> : null }) : <p>Search for a page and select its star to add a shortcut.</p>}</div> : <AdminModuleBrowser destinations={pages} query={query} pins={pins} onTogglePin={togglePin} onNavigate={() => setMenu(null)} />}
        </div>
        <div className={styles.dialogFooter}><span>{notice || 'Your business. A simpler way around.'}</span><kbd>esc</kbd></div>
      </DialogContent>
    </Dialog>
  </div>
}
