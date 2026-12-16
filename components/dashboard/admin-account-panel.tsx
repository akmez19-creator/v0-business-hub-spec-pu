'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, LockKeyhole, Pencil, Search, ShieldCheck, Smartphone, X } from 'lucide-react'
import { ROLE_LABELS } from '@/lib/types'
import type { PanelDirectory, PanelView, PanelWorkspace } from '@/lib/admin-account-panel/types'
import { ContractorDashboardContent } from '@/components/contractor/dashboard-content'
import { RiderDashboardContent } from '@/components/rider/dashboard-content'
import styles from './admin-account-panel.module.css'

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
  const [page, setPage] = useState(0)
  const [directory, setDirectory] = useState<PanelDirectory>({ people: [], hasMore: false })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [workspace, setWorkspace] = useState<PanelWorkspace | null>(null)
  const [workspaceError, setWorkspaceError] = useState('')
  const [section, setSection] = useState<'home' | 'account'>('home')
  const [workspaceRetry, setWorkspaceRetry] = useState(0)
  const [view, setView] = useState<PanelView | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const viewRef = useRef<PanelView | null>(null)
  const mounted = useRef(true)
  const expiryRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hasWorkspace = view && ['rider', 'contractor'].includes(view.person.role)
  const isActions = view?.mode === 'actions'

  // No local/session storage: every mount and selection starts a new read-only view.
  useEffect(() => {
    mounted.current = true
    searchRef.current?.focus()
    return () => {
      mounted.current = false
      if (expiryRef.current) clearTimeout(expiryRef.current)
      const active = viewRef.current
      if (active) void request('DELETE', { viewId: active.viewId }).catch(() => {})
    }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    const timer = setTimeout(() => {
      setLoading(true)
      void request<PanelDirectory>('GET', undefined, `?q=${encodeURIComponent(query)}&page=${page}`, abort.signal)
        .then(data => { if (!abort.signal.aborted) { setDirectory(data); setError('') } })
        .catch(err => { if (!abort.signal.aborted) { setDirectory({ people: [], hasMore: false }); setError(err.message) } })
        .finally(() => { if (!abort.signal.aborted) setLoading(false) })
    }, query ? 250 : 0)
    return () => { clearTimeout(timer); abort.abort() }
  }, [query, page])

  useEffect(() => {
    setWorkspace(null); setWorkspaceError('')
    if (!view || !['rider', 'contractor'].includes(view.person.role)) return
    const abort = new AbortController()
    void request<PanelWorkspace>('GET', undefined, `?viewId=${encodeURIComponent(view.viewId)}`, abort.signal)
      .then(data => { if (!abort.signal.aborted) setWorkspace(data) })
      .catch(err => { if (!abort.signal.aborted) setWorkspaceError(err.message) })
    return () => abort.abort()
  }, [view?.viewId, view?.person.role, workspaceRetry])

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
      searchRef.current?.focus()
    }, Math.max(0, next.expiresAt - Date.now()))
  }

  async function select(targetId: string) {
    if (busy) return
    setBusy(true); setError(''); setNotice(''); setConfirm(false); setSection('home')
    try {
      const next = await request<PanelView>('POST', { targetId })
      apply(next)
      requestAnimationFrame(() => headingRef.current?.focus())
    } catch (err) { if (mounted.current) setError((err as Error).message) }
    finally { if (mounted.current) setBusy(false) }
  }

  async function mode(nextMode: 'read' | 'actions') {
    if (!view || busy) return
    setBusy(true); setError('')
    try {
      apply(await request<PanelView>('PATCH', { operation: 'mode', mode: nextMode, targetId: view.person.id, viewId: view.viewId }))
      if (nextMode === 'actions') setSection('account')
      setNotice(nextMode === 'actions' ? 'Contact editing enabled for this account.' : 'Read-only mode restored.')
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
    setView(null); setConfirm(false); setNotice(''); setError('')
    // Keep the revocation attempt on the server; failed network requests expire after ten minutes.
    if (active) {
      setBusy(true)
      try { await request('DELETE', { viewId: active.viewId }); viewRef.current = null }
      catch { setError('Could not close the previous session. Select an account to start a new read-only session.') }
      finally { if (mounted.current) setBusy(false) }
    }
    searchRef.current?.focus()
  }

  return <aside className={styles.panel} aria-label="Account phone panel" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}>
    <header className={styles.heading}><div><Smartphone aria-hidden="true" /><strong>Accounts</strong></div><button type="button" aria-label="Close account panel" onClick={onClose}><X /></button></header>
    <div className={styles.phone}>
      <div className={styles.phoneBar}><span className={styles.brand}>m.</span><span>made by moris</span><ShieldCheck aria-hidden="true" /></div>
      {view ? <>
        <div className={styles.accountNav}><button onClick={back} disabled={busy}><ArrowLeft aria-hidden="true" />All accounts</button><span className={styles.mode} data-actions={isActions || undefined}>{isActions ? <Pencil aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}{isActions ? 'Actions enabled' : 'Read-only'}</span></div>
        {hasWorkspace && <nav className={styles.tabs} aria-label="Selected account sections"><button aria-current={section === 'home' ? 'page' : undefined} onClick={() => setSection('home')}>Workspace</button><button aria-current={section === 'account' ? 'page' : undefined} onClick={() => setSection('account')}>Account details</button></nav>}
        <div className={styles.scroll}>
          <div className={styles.person}><span className={styles.avatar}>{(view.person.name || view.person.email).charAt(0).toUpperCase()}</span><h2 tabIndex={-1} ref={headingRef}>{view.person.name || 'Unnamed account'}</h2><p>{ROLE_LABELS[view.person.role] || view.person.role}</p><span className={styles.status}>{view.person.approved ? 'Approved' : 'Pending approval'}</span></div>
          {hasWorkspace && section === 'home' ? <div className={styles.workspace}>
            {workspaceError ? <div className={styles.empty} role="alert"><p>{workspaceError}</p><button onClick={() => setWorkspaceRetry(value => value + 1)}>Retry</button></div>
              : !workspace ? <p className={styles.empty} role="status">Loading workspace…</p>
              : workspace.home ? workspace.kind === 'rider' ? <RiderDashboardContent {...workspace.home} embedded /> : <ContractorDashboardContent {...workspace.home} embedded />
              : <p className={styles.empty}>This account has no linked role record.</p>}
            <p className={styles.scope}>This home uses the same calculations as the person’s own dashboard. Delivery actions and other workspace pages are not connected yet.</p>
          </div> : <section className={styles.card}><h3>Account details</h3><form onSubmit={save}>
            <label>Name<input value={name} onChange={e => setName(e.target.value)} readOnly={!isActions} disabled={busy} required maxLength={120} autoComplete="off" /></label>
            <label>Phone<input type="tel" value={phone} onChange={e => setPhone(e.target.value)} readOnly={!isActions} disabled={busy} maxLength={40} autoComplete="off" /></label>
            <label>Email<span className={styles.value}>{view.person.email}</span></label>
            {isActions && <button className={styles.primary} disabled={busy} type="submit"><Check aria-hidden="true" />{busy ? 'Please wait…' : 'Save contact details'}</button>}
          </form></section>}
          {!hasWorkspace && <p className={styles.scope}>Account details only. This role’s workspace is not connected to this panel yet.</p>}
        </div>
        <footer className={styles.footer}>
          {confirm ? <div className={styles.confirm}><strong>Enable contact editing for {view.person.name || view.person.email}?</strong><p>Changes are made by your admin account. Switching people resets to read-only.</p><div><button disabled={busy} onClick={() => setConfirm(false)}>Cancel</button><button disabled={busy} className={styles.primary} onClick={() => mode('actions')}>{busy ? 'Enabling…' : 'Enable actions'}</button></div></div>
            : <button disabled={busy} className={isActions ? styles.returnButton : styles.primary} onClick={() => isActions ? mode('read') : setConfirm(true)}>{isActions ? <LockKeyhole aria-hidden="true" /> : <Pencil aria-hidden="true" />}{isActions ? 'Return to read-only' : 'Enable actions'}</button>}
        </footer>
      </> : <>
        <div className={styles.intro}><h2>Open an account</h2><p>Choose a person. Always starts read-only.</p></div>
        <label className={styles.search}><Search aria-hidden="true" /><input ref={searchRef} aria-label="Search accounts by name or email" placeholder="Search name or email" value={query} onChange={e => { setQuery(e.target.value); setPage(0); setLoading(true) }} /></label>
        <div className={styles.scroll} aria-busy={loading || busy}>{loading ? <p className={styles.empty}>Loading accounts…</p> : directory.people.length ? <ul className={styles.people}>{directory.people.map(person => <li key={person.id}><button disabled={busy} onClick={() => select(person.id)}><span className={styles.smallAvatar}>{(person.name || person.email).charAt(0).toUpperCase()}</span><span><strong>{person.name || person.email}</strong><small>{ROLE_LABELS[person.role] || person.role}</small><small>{person.email}</small></span><LockKeyhole aria-label="Opens read-only" /></button></li>)}</ul> : <p className={styles.empty}>No matching accounts.</p>}</div>
        <div className={styles.pagination}><button disabled={page === 0 || loading || busy} onClick={() => { setLoading(true); setPage(page - 1) }}>Previous</button><span>Page {page + 1}</span><button disabled={!directory.hasMore || loading || busy} onClick={() => { setLoading(true); setPage(page + 1) }}>Next</button></div>
      </>}
      {(error || notice) && <p className={styles.message} role={error ? 'alert' : 'status'} data-error={Boolean(error) || undefined}>{error || notice}</p>}
    </div>
  </aside>
}
