'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft, Bike, Boxes, BriefcaseBusiness, Building2, Check, ChevronRight, Headset,
  Laptop, LockKeyhole, Megaphone, Pencil, Search, ShieldCheck, Smartphone, Truck, X, type LucideIcon,
} from 'lucide-react'
import { ROLE_LABELS, type UserRole } from '@/lib/types'
import { findAccounts, groupAccounts, groupLabels, readDirectory } from '@/lib/admin-account-panel/directory'
import type { DirectoryPerson, PanelDirectory, PanelView } from '@/lib/admin-account-panel/types'
import { FRAME_PARAM, landingPage } from '@/lib/admin-account-panel/policy'
import { PHONE_WIDTH, PHONE_HEIGHT, phoneScale } from '@/lib/admin-account-panel/viewport'
import styles from './admin-account-panel.module.css'

const roleIcons: Record<UserRole, LucideIcon> = {
  rider: Bike, storekeeper: Boxes, contractor: Building2, supplier: Truck,
  marketing_agent: Megaphone, marketing_front_office: Headset, marketing_back_office: Laptop,
  manager: BriefcaseBusiness, admin: ShieldCheck,
}

async function request<T>(method: string, body?: unknown, query = '', signal?: AbortSignal): Promise<T> {
  const result = await fetch(`/api/admin/account-panel${query}`, {
    method, credentials: 'same-origin', cache: 'no-store', signal,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await result.json()
  if (!result.ok) throw new Error(data.error || 'Could not load the account panel.')
  return data as T
}

export function AdminAccountPanel({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [role, setRole] = useState<UserRole | null>(null)
  const [directory, setDirectory] = useState<DirectoryPerson[]>([])
  const [retry, setRetry] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)
  const groups = useMemo(() => groupAccounts(directory), [directory])
  const filtered = useMemo(() => findAccounts(directory, role, query), [directory, role, query])
  const showGroups = !role && !query.trim()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const frame = useRef<HTMLIFrameElement>(null)
  const screen = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  const [fullWidth, setFullWidth] = useState(false)
  const [framePath, setFramePath] = useState('')
  const [ready, setReady] = useState(false)
  const [section, setSection] = useState<'home' | 'account'>('home')
  const [view, setView] = useState<PanelView | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const pickerHeading = useRef<HTMLHeadingElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const viewRef = useRef<PanelView | null>(null)
  const mounted = useRef(true)
  const expiryRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isActions = view?.mode === 'actions'
  const isDirectory = !view
  const showPhone = !isDirectory && section === 'home'
  const fitScale = phoneScale(bounds.width, bounds.height, false)
  const widthScale = phoneScale(bounds.width, bounds.height, true)
  const scale = fullWidth ? widthScale : fitScale

  // Scale only the outside of the phone. Native layouts, fixed bars and media
  // queries always see the same viewport, even when admin controls expand.
  useLayoutEffect(() => {
    const area = screen.current
    if (!area || !showPhone) return
    const measure = () => setBounds({ width: area.clientWidth, height: area.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    return () => observer.disconnect()
  }, [showPhone])

  // No local/session storage: every mount and selection starts a new read-only view.
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (expiryRef.current) clearTimeout(expiryRef.current)
      const active = viewRef.current
      if (active) void request('DELETE', { viewId: active.viewId }).catch(() => {})
    }
  }, [])

  // Focus a non-editable landmark on open, back and expiry. Tapping the
  // search box is the only way the picker should request the touch keyboard.
  useLayoutEffect(() => {
    if (isDirectory) pickerHeading.current?.focus({ preventScroll: true })
  }, [isDirectory, role])

  useEffect(() => {
    if (!isDirectory) return
    const abort = new AbortController()
    setLoading(true)
    setLoadFailed(false)
    void readDirectory(page => request<PanelDirectory>('GET', undefined, '?page=' + page, abort.signal))
      .then(people => {
        if (!abort.signal.aborted) setDirectory(people)
      })
      .catch(() => {
        if (!abort.signal.aborted) { setDirectory([]); setLoadFailed(true) }
      })
      .finally(() => { if (!abort.signal.aborted) setLoading(false) })
    return () => abort.abort()
  }, [isDirectory, retry])

  function chooseRole(next: UserRole | null) {
    setRole(next)
    setQuery('')
    setError('')
    setNotice('')
  }

  useEffect(() => {
    if (!view) return
    function receive(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow ||
          event.data?.viewId !== viewRef.current?.viewId) return
      if (event.data.type === 'mbm-phone-close') { onClose(); return }
      if (event.data.type !== 'mbm-phone-denied') return
      if (event.data.status === 409) {
        if (expiryRef.current) clearTimeout(expiryRef.current)
        viewRef.current = null; setView(null); setConfirm(false); setNotice('This view ended. Choose a person to start again.')
      } else setNotice(viewRef.current?.mode === 'read' ? 'Read-only. Enable actions first to make changes.' : 'This operation is unavailable for this account.')
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [view, onClose])

  function rememberPage() {
    try {
      const url = new URL(frame.current?.contentWindow?.location.href || '')
      if (url.origin !== location.origin || !/^\/(dashboard|supplier)(\/|$)/.test(url.pathname)) return
      url.searchParams.delete(FRAME_PARAM)
      setFramePath(url.pathname + url.search)
    } catch { /* still loading */ }
  }

  function apply(next: PanelView) {
    if (!mounted.current) {
      void request('DELETE', { viewId: next.viewId }).catch(() => {})
      return
    }
    viewRef.current = next
    setView(next); setName(next.person.name || ''); setPhone(next.person.phone || '')
    setConfirm(false); setError('')
    if (expiryRef.current) clearTimeout(expiryRef.current)
    expiryRef.current = setTimeout(() => {
      viewRef.current = null; setView(null); setConfirm(false)
      setNotice('Session expired. Select the account again to continue in read-only mode.')
    }, Math.max(0, next.expiresAt - Date.now()))
  }

  async function select(targetId: string) {
    if (busy) return
    setBusy(true); setError(''); setNotice(''); setConfirm(false); setSection('home')
    try {
      const next = await request<PanelView>('POST', { targetId })
      setFramePath(landingPage(next.person.role)); setReady(false); setFullWidth(false)
      apply(next)
      requestAnimationFrame(() => headingRef.current?.focus())
    } catch (err) { if (mounted.current) setError((err as Error).message) }
    finally { if (mounted.current) setBusy(false) }
  }

  async function mode(nextMode: 'read' | 'actions') {
    if (!view || busy) return
    rememberPage(); setReady(false); setNotice(''); setBusy(true); setError('')
    try {
      apply(await request<PanelView>('PATCH', { operation: 'mode', mode: nextMode, targetId: view.person.id, viewId: view.viewId }))
    } catch (err) {
      // Fail closed locally as well: never leave editing enabled after a failed mode transition.
      setView(null); setConfirm(false); setError((err as Error).message)
    } finally { if (mounted.current) setBusy(false) }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!view || !isActions || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      apply(await request<PanelView>('PATCH', { operation: 'contact', viewId: view.viewId, targetId: view.person.id, name, phone }))
      setNotice('Contact details saved.')
    } catch (err) { if (mounted.current) setError((err as Error).message) }
    finally { if (mounted.current) setBusy(false) }
  }

  async function back() {
    if (busy) return
    const active = viewRef.current
    if (expiryRef.current) clearTimeout(expiryRef.current)
    setView(null); setConfirm(false); setNotice(''); setError(''); setLoading(true)
    // Keep the revocation attempt on the server; failed network requests expire after ten minutes.
    if (active) {
      setBusy(true)
      try { await request('DELETE', { viewId: active.viewId }); viewRef.current = null }
      catch { setError('Could not close the previous session. Select an account to start a new read-only session.') }
      finally { if (mounted.current) setBusy(false) }
    }
  }

  return <aside className={styles.panel} aria-label="Account phone panel" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}>
    <header className={styles.heading}>
      {view ? <>
        <button type="button" aria-label={role ? 'Back to ' + groupLabels[role] : 'All accounts'} disabled={busy} onClick={back}><ArrowLeft /></button>
        <div className={styles.identity}>
          <h2 ref={headingRef} tabIndex={-1}>{view.person.name || view.person.email}</h2>
          <span>{ROLE_LABELS[view.person.role] || view.person.role} · Pro Max</span>
        </div>
        {showPhone && widthScale > fitScale && <button type="button" className={styles.tool}
          title={fullWidth ? 'Fit the whole screen' : 'Use the available width'}
          onClick={() => setFullWidth(value => !value)}>{fullWidth ? 'Fit' : 'Full width'}</button>}
        <button type="button" className={styles.tool} disabled={busy} onClick={() => { rememberPage(); setReady(false); setNotice(''); setSection(section === 'home' ? 'account' : 'home') }}>
          {section === 'home' ? 'Details' : 'Open app'}</button>
      </> : <>
        {role && <button type="button" aria-label="All roles" onClick={() => chooseRole(null)}><ArrowLeft /></button>}
        <div className={styles.title}>
          {!role && <Smartphone aria-hidden="true" />}
          <h2 tabIndex={-1} ref={pickerHeading}>{role ? groupLabels[role] : 'Accounts'}</h2>
        </div>
        <span className={styles.readFirst}><LockKeyhole aria-hidden="true" />Opens read-only</span>
      </>}
      <button type="button" aria-label="Close account panel" onClick={onClose}><X /></button>
    </header>
    <div className={styles.phone} data-selected={view ? true : undefined}>
      {view ? <>
        {section === 'home' ? <div className={styles.stage}>
          <div ref={screen} className={styles.screen} aria-busy={!ready || busy}>
            <div className={styles.device} style={{ width: PHONE_WIDTH * scale, height: PHONE_HEIGHT * scale }}>
              {(!ready || busy) && <div className={styles.loading} role="status">Opening mobile app…</div>}
              {!busy && <iframe ref={frame} key={view.viewId} className={styles.frame}
                width={PHONE_WIDTH} height={PHONE_HEIGHT} style={{ transform: 'scale(' + scale + ')' }}
                sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
                referrerPolicy="same-origin" title={'Mobile app for ' + (view.person.name || view.person.email)}
                src={framePath + (framePath.includes('?') ? '&' : '?') + FRAME_PARAM + '=' + view.viewId}
                onLoad={() => { setReady(true) }} />}
            </div>
          </div>
        </div> : <div className={styles.scroll}><section className={styles.card}><h3>Account details</h3><form onSubmit={save}>
            <label>Name<input value={name} onChange={e => setName(e.target.value)} readOnly={!isActions} disabled={busy} required maxLength={120} autoComplete="off" /></label>
            <label>Phone<input type="tel" value={phone} onChange={e => setPhone(e.target.value)} readOnly={!isActions} disabled={busy} maxLength={40} autoComplete="off" /></label>
            <label>Email<span className={styles.value}>{view.person.email}</span></label>
            {isActions && <button className={styles.primary} disabled={busy} type="submit"><Check aria-hidden="true" />{busy ? 'Please wait…' : 'Save contact details'}</button>}
          </form></section></div>}
        <footer className={styles.footer}>
          {confirm ? <div className={styles.confirm}><strong>Enable actions for {view.person.name || view.person.email}?</strong>
            <p>Delivery, payment and other changes will affect live records. Switching people returns to read-only.</p>
            <div><button disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
              <button disabled={busy} className={styles.primary} onClick={() => mode('actions')}>{busy ? 'Enabling…' : 'Enable actions'}</button></div></div>
            : <div className={styles.modeRow}>
              <span className={styles.mode} data-actions={isActions || undefined}>{isActions ? <Pencil aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}{isActions ? 'Actions enabled' : 'Read-only'}</span>
              <button disabled={busy} className={isActions ? styles.returnButton : styles.primary} onClick={() => isActions ? mode('read') : setConfirm(true)}>{isActions ? 'Return to read-only' : 'Enable actions'}</button>
            </div>}
        </footer>
      </> : <>
        <div className={styles.search}>
          <Search aria-hidden="true" />
          <input aria-label="Search accounts by name or email" placeholder={role ? 'Search this role' : 'Search all accounts'}
            value={query} onChange={e => setQuery(e.target.value)} autoComplete="off" autoCapitalize="none"
            enterKeyHint="search" spellCheck={false} inputMode="search"
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
          {query && <button type="button" aria-label="Clear search" onClick={() => setQuery('')}><X /></button>}
        </div>
        <div className={styles.listHeading}>
          <strong>{showGroups ? 'Choose a role' : query.trim() ? 'Search results' : 'Choose a person'}</strong>
          {!loading && !loadFailed && <span aria-live="polite">{filtered.length} {filtered.length === 1 ? 'account' : 'accounts'}</span>}
        </div>
        <div className={styles.scroll} key={role || (showGroups ? 'roles' : 'search')} aria-busy={loading || busy}>
          {loading ? <p className={styles.empty} role="status">Loading accounts…</p>
            : loadFailed ? <div className={styles.empty} role="alert">Could not load accounts.
              <button type="button" onClick={() => setRetry(n => n + 1)}>Try again</button></div>
            : !filtered.length ? <p className={styles.empty}>{query.trim() ? 'No matching accounts.' : 'No accounts available.'}</p>
            : showGroups ? <ul className={styles.roles} aria-label="Account roles">
              {groups.map(group => {
                const Icon = roleIcons[group.role]
                return <li key={group.role}>
                  <button type="button" data-role={group.role} onClick={() => chooseRole(group.role)}>
                    <span className={styles.roleIcon}><Icon aria-hidden="true" /></span>
                    <strong>{group.label}</strong>
                    <span className={styles.count}>{group.count}</span><ChevronRight aria-hidden="true" />
                  </button>
                </li>
              })}
            </ul> : <ul className={styles.people} aria-label="People">
              {filtered.map(person => {
                const pending = !person.approved && person.role !== 'admin'
                const display = person.name || person.email || 'Unnamed account'
                return <li key={person.id}>
                  <button type="button" disabled={busy || pending} onClick={() => select(person.id)}>
                    <span className={styles.smallAvatar} aria-hidden="true">{display.charAt(0).toUpperCase()}</span>
                    <span><strong>{display}</strong>
                      {!role && <small>{ROLE_LABELS[person.role] || person.role}</small>}
                      <small>{pending ? 'Pending approval' : person.email}</small>
                    </span>
                    {pending ? <LockKeyhole aria-label="Pending approval" /> : <ChevronRight aria-hidden="true" />}
                  </button>
                </li>
              })}
            </ul>}
        </div>
      </>}
      {(error || notice) && <p className={styles.message} role={error ? 'alert' : 'status'} data-error={Boolean(error) || undefined}>{error || notice}</p>}
    </div>
  </aside>
}
