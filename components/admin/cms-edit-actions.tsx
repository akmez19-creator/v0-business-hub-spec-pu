'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { CheckCircle, ClipboardList, MapPin, MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { markCmsAsReviewed, previewCmsCorrection, submitCmsCorrection } from '@/lib/cms-actions'
import { cmsQuote } from '@/lib/cms/quote'
import type { Correction, CorrectionPreview } from '@/lib/cms/corrections'
import type { QuickOrderProduct } from '@/lib/orders/quick-order'
import type { CmsRowDelivery } from './cms-delivery-row'

const selectStyle = 'mt-1 block h-10 w-full min-w-0 rounded-md border bg-background px-2 text-sm'
const failed = 'Could not confirm the result. Refresh CMS Review before trying again.'

export function CmsEditActions({ delivery, riders, regions, products }: {
  delivery: CmsRowDelivery
  riders: { id: string; name: string }[]
  regions: string[]
  products: QuickOrderProduct[]
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<CorrectionPreview>()
  const [kind, setKind] = useState<Correction['kind']>('result')
  const [choice, setChoice] = useState('')
  const [search, setSearch] = useState('')
  const [qty, setQty] = useState('1')
  const [reason, setReason] = useState('')
  const reviewed = !!delivery.delivery_notes?.startsWith('[REVIEWED]')
  const item = kind === 'add' || kind === 'replace'
  const quote = item ? cmsQuote(products.find(p => p.id === choice), Number(qty)) : null

  function choose(next: Correction['kind']) {
    setKind(next)
    setChoice('')
    setSearch('')
    setQty('1')
    setError('')
  }

  async function review() {
    setBusy(true)
    setError('')
    try {
      const result = await markCmsAsReviewed({ id: delivery.id, revision: delivery.updated_at ?? null,
        notes: delivery.delivery_notes ?? null, failedAt: delivery.status_updated_at ?? null }, !reviewed)
      if (result.error) setError(result.error)
      else router.refresh()
    } catch { setError(failed) } finally { setBusy(false) }
  }

  async function start(next: 'locality' | 'result') {
    choose(next)
    setPreview(undefined)
    setReason('')
    setBusy(true)
    setOpen(true)
    try {
      const result = await previewCmsCorrection(delivery.id)
      if (result.preview) setPreview(result.preview)
      else setError(result.error ?? failed)
    } catch { setError(failed) } finally { setBusy(false) }
  }

  async function save() {
    if (!preview || busy) return
    let change: Correction
    if (kind === 'add' || kind === 'replace') {
      if (!quote || 'error' in quote) return
      change = { kind, productId: choice, qty: Number(qty), expectedAmount: quote.amount }
    } else if (kind === 'locality') change = { kind, locality: choice }
    else if (kind === 'rider') change = { kind, riderId: choice }
    else change = { kind: 'result' }
    setBusy(true)
    setError('')
    try {
      const result = await submitCmsCorrection({ id: delivery.id, version: preview.version, change, reason })
      if (result.error) { setError(result.error); return }
      setOpen(false)
      if (change.kind !== 'locality') router.push('/dashboard/admin/cms#cms-corrections')
      router.refresh()
    } catch { setError(failed) } finally { setBusy(false) }
  }

  const matches = (name: string) => name.toLowerCase().includes(search.trim().toLowerCase())
  const enabled = preview && reason.trim() && (kind === 'result' || (choice &&
    (kind !== 'locality' || preview.canMove) && (!item || (quote && 'amount' in quote))))

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-9" aria-label="CMS actions" disabled={busy}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={review}><CheckCircle />{reviewed ? 'Mark Unreviewed' : 'Mark Reviewed'}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => start('locality')}><MapPin />Correct locality</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => start('result')}><ClipboardList />Request correction</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {!open && error && <p role="alert" className="max-w-xs text-sm text-destructive">{error}</p>}
      <Dialog open={open} onOpenChange={value => { if (!busy) { setOpen(value); setError('') } }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{kind === 'locality' ? 'Correct locality' : 'Request correction'}</DialogTitle>
            <DialogDescription>{delivery.order_code} · {delivery.customer_name}</DialogDescription>
          </DialogHeader>
          {!preview && busy && <p role="status">Checking the latest result and linked items…</p>}
          {preview && <>
            <div className="space-y-1 rounded-lg border bg-muted/40 p-3 text-sm">
              <p className="font-semibold">Recorded round · {preview.locality || 'No locality'}</p>
              {preview.lines.map(line => <p key={line.id} className="break-words text-xs">{line.summary}</p>)}
            </div>
            {kind === 'locality' ? <>
              {preview.canMove ? <>
                <Input aria-label="Find locality" placeholder="Find locality" value={search} onChange={e => setSearch(e.target.value)} />
                <label className="min-w-0 text-sm">New locality
                  <select className={selectStyle} value={choice} onChange={e => setChoice(e.target.value)}>
                    <option value="">Choose locality</option>
                    {regions.filter(r => r !== preview.locality && (r === choice || matches(r))).map(r => <option key={r}>{r}</option>)}
                  </select>
                </label>
                <p className="text-sm text-muted-foreground">Updates the locality on all lines above. Check the pin and tell the rider before the next attempt. The rider and stock stay unchanged.</p>
              </> : <p role="alert">The linked lines have different results or routes. Request a correction so they can be checked together.</p>}
            </> : <>
              <label className="min-w-0 text-sm">What needs checking?
                <select className={selectStyle} value={kind} onChange={e => choose(e.target.value as Correction['kind'])}>
                  <option value="result">Result, cash or return</option>
                  {!preview.isGift && <option value="replace">Change product or quantity</option>}
                  {!preview.isGift && <option value="add">Add product</option>}
                  <option value="rider">Change rider for next attempt</option>
                </select>
              </label>
              {preview.isGift && <p className="text-sm">Start product changes from the paid order. Check the gift with it.</p>}
              {item && <>
                <Input aria-label="Find product" placeholder="Find product" value={search} onChange={e => setSearch(e.target.value)} />
                <label className="min-w-0 text-sm">Catalogue product
                  <select className={selectStyle} value={choice} onChange={e => setChoice(e.target.value)}>
                    <option value="">Choose product</option>
                    {products.filter(p => p.id === choice || matches(p.name)).map(p =>
                      <option key={p.id} value={p.id} disabled={!!p.sold_out}>{p.name}{p.sold_out ? ' · Sold out' : ''}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-sm">Quantity in units or sets
                  <Input type="number" min={1} step={1} value={qty} onChange={e => setQty(e.target.value)} />
                </label>
                {choice && quote && <p aria-live="polite" className="text-sm">{'error' in quote ? quote.error :
                  <><strong>Catalogue total · Rs {quote.amount}</strong> {quote.offer}</>}</p>}
              </>}
              {kind === 'rider' && <label className="min-w-0 text-sm">Requested rider
                <select className={selectStyle} value={choice} onChange={e => setChoice(e.target.value)}>
                  <option value="">Choose rider</option>
                  {riders.filter(r => r.id !== delivery.rider_id).map(r => <option key={r.id} value={r.id}>{r.name} · {r.id.slice(-6)}</option>)}
                </select>
              </label>}
              <p className="text-sm text-muted-foreground">This goes to Corrections in CMS Review. Check the original round and returns with the storekeeper before applying any changes. Saving this request leaves the order, stock and cash unchanged.</p>
            </>}
            {(kind !== 'locality' || preview.canMove) && <label className="space-y-1 text-sm">Reason for the change
              <Textarea required maxLength={400} value={reason} onChange={e => setReason(e.target.value)} placeholder="What changed and why?" />
            </label>}
          </>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => { setOpen(false); setError('') }}>Cancel</Button>
            {preview && kind === 'locality' && !preview.canMove ? <Button onClick={() => choose('result')}>Request correction</Button> :
              <Button disabled={busy || !enabled} onClick={save}>{kind === 'locality' ? 'Save locality' : 'Save request'}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
