'use client'

import { useRef, useState, useTransition } from 'react'
import useSWR from 'swr'
import { Camera, ImagePlus, Loader2, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { compressImage } from '@/lib/image-compress'
import { BoxCount } from './box-count'

type Photo = { id: string; photo_url: string; note: string | null; created_at: string }
const fetcher = (u: string) => fetch(u).then((r) => r.json() as Promise<{ photos: Photo[] }>)

/**
 * ON THE STOCK OUT TABLE (owner, 9 Nov): after a van's opening stock is taken out, the storekeeper photographs
 * what left the shelf for that contractor and day. Camera for the pile on the counter, gallery for a picture
 * already taken (never capture-only: it hides the gallery on phones). Tonight's returns are counted against it.
 */
export function IssuePhotoStrip({ contractorId, contractorName, day, canEdit = true, onCount }: { contractorId: string; contractorName: string; day: string; canEdit?: boolean; onCount?: (n: number) => void }) {
  const key = `/api/stock/issue-photo?contractorId=${contractorId}&day=${day}`
  const { data, mutate } = useSWR(key, fetcher, { revalidateOnFocus: false })
  const photos = data?.photos ?? []
  onCount?.(photos.length)
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState('')
  const [busy, start] = useTransition()
  const [error, setError] = useState('')
  const [lightbox, setLightbox] = useState<string | null>(null)
  // Shrunk on the phone before sending (a camera file is 4-8 MB), all picked photos sent together, list refreshed once.
  const upload = (files: FileList | null) => {
    if (!files?.length) return
    const picked = Array.from(files), noteNow = note
    start(async () => {
      setError('')
      const results = await Promise.all(picked.map(async (file) => {
        const form = new FormData()
        form.set('file', await compressImage(file)); form.set('contractorId', contractorId); form.set('day', day); form.set('note', noteNow)
        const res = await fetch('/api/stock/issue-photo', { method: 'POST', body: form }).catch(() => null)
        if (!res) return 'No connection - try again'
        const json = (await res.json().catch(() => ({}))) as { error?: string }
        return res.ok ? null : json.error ?? (res.status === 413 ? 'Photo too large' : `Upload failed (${res.status})`)
      }))
      const failed = results.filter(Boolean)
      if (failed.length) setError(`${failed.length} of ${picked.length} not saved: ${failed[0]}`)
      if (failed.length < picked.length) setNote('')
      await mutate()
    })
  }
  const remove = (id: string) => start(async () => {
    if (!window.confirm('Remove this photo?')) return
    await fetch('/api/stock/issue-photo', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })
    await mutate()
  })
  return (
    <div className="px-4 py-2.5 border-b border-border/50 bg-sky-500/5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-medium text-sky-500">Boxes issued to {contractorName} - one photo per box · {photos.length ? `${photos.length} photo${photos.length > 1 ? 's' : ''} = ${photos.length} box${photos.length > 1 ? 'es' : ''}` : 'no photo yet - photograph each box as it is loaded'}</p>
        {canEdit && (
          <div className="flex items-center gap-1.5">
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => { upload(e.target.files); e.target.value = '' }} aria-label={`Photograph the stock issued to ${contractorName}`} />
            <input ref={galleryRef} type="file" accept="image/*" multiple className="sr-only" onChange={(e) => { upload(e.target.files); e.target.value = '' }} aria-label={`Choose photos of the stock issued to ${contractorName}`} />
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="note" className="h-7 w-24 rounded-md border border-border bg-background px-2 text-[11px]" aria-label="Photo note" />
            <button type="button" disabled={busy} onClick={() => cameraRef.current?.click()} className={cn('inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-[11px]', busy && 'opacity-50')}><Camera className="w-3.5 h-3.5" aria-hidden="true" />Camera</button>
            <button type="button" disabled={busy} onClick={() => galleryRef.current?.click()} className={cn('inline-flex h-7 items-center gap-1 rounded-md bg-sky-600 px-2 text-[11px] font-medium text-white', busy && 'opacity-50')}>{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />}Add photo</button>
          </div>
        )}
      </div>
      {photos.length > 0 && (
        <ul className="mt-2 flex gap-2 overflow-x-auto pb-1">
          {photos.map((p) => (
            <li key={p.id} className="relative shrink-0">
              <button type="button" onClick={() => setLightbox(p.photo_url)} className="block h-16 w-16 overflow-hidden rounded-lg border border-border" aria-label="Open photo">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.photo_url} alt={`Stock issued to ${contractorName}${p.note ? ` - ${p.note}` : ''}`} className="h-full w-full object-cover" />
              </button>
              {p.note && <p className="mt-0.5 w-16 truncate text-[9px] text-muted-foreground" title={p.note}>{p.note}</p>}
              {canEdit && <button type="button" onClick={() => remove(p.id)} className="absolute right-0.5 top-0.5 rounded bg-black/60 p-0.5 text-white" aria-label="Remove photo"><Trash2 className="w-3 h-3" aria-hidden="true" /></button>}
            </li>
          ))}
        </ul>
      )}
      {/* Each photo is one box: confirm the count once the van is loaded (owner, 9 Nov). */}
      <div className="mt-2"><BoxCount contractorId={contractorId} contractorName={contractorName} day={day} side="out" suggested={photos.length} compact /></div>
      {error && <p role="alert" className="mt-1 text-[11px] text-destructive">{error}</p>}
      {lightbox && (
        <button type="button" onClick={() => setLightbox(null)} className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" aria-label="Close photo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={lightbox} alt="Stock issued" className="max-h-full max-w-full rounded-xl object-contain" />
        </button>
      )}
    </div>
  )
}
