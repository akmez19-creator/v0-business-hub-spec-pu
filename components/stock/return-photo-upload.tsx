'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, Camera, Check, ImagePlus, Loader2, Trash2 } from 'lucide-react'
import { compressImage } from '@/lib/image-compress'
import { cn } from '@/lib/utils'

type Pending = { key: string; preview: string; status: 'uploading' | 'saved' | 'error'; id?: string; error?: string }

/**
 * Attach the rider's return photo to his day. Two doors on purpose: the camera for the storekeeper counting the
 * boxes now, and the gallery for the picture the rider SENT on WhatsApp (a capture-only input hides the gallery
 * on phones - see stock-count-photo.md).
 *
 * FAST LOGGING (owner, 12 Nov: "taking lots of time to upload, if I refresh it is there"). The full camera file went
 * up, and the spinner then waited for the whole Returns page to re-render. Now: the picture appears at once from the
 * phone's own copy, it is shrunk before it is sent, several can be picked or shot in a row without waiting, and the
 * page refresh runs in the background.
 */
export function ReturnPhotoUpload({ riderId, riderName, day, earlierDays = [], existingIds = [] }: { riderId: string; riderName: string; day: string; /** Earlier worked days this picture may also cover (two days handed back together). */ earlierDays?: string[]; /** Photos the page already shows - a just-uploaded one is dropped from the local strip once it is among them. */ existingIds?: string[] }) {
  const [coversFrom, setCoversFrom] = useState(day)
  const router = useRouter()
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState('')
  const [items, setItems] = useState<Pending[]>([])
  const [, startRefresh] = useTransition()
  const patch = (key: string, next: Partial<Pending>) => setItems((list) => list.map((it) => (it.key === key ? { ...it, ...next } : it)))

  const existing = existingIds.join(',')
  useEffect(() => {
    const shown = new Set(existing ? existing.split(',') : [])
    setItems((list) => {
      const keep = list.filter((it) => !(it.status === 'saved' && it.id && shown.has(it.id)))
      for (const it of list) if (!keep.includes(it)) URL.revokeObjectURL(it.preview)
      return keep.length === list.length ? list : keep
    })
  }, [existing])

  const uploadOne = async (file: File, noteNow: string, coversNow: string) => {
    const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    setItems((list) => [...list, { key, preview: URL.createObjectURL(file), status: 'uploading' }])
    try {
      const small = await compressImage(file)
      const form = new FormData()
      form.set('file', small); form.set('riderId', riderId); form.set('day', day); form.set('note', noteNow); form.set('coversFrom', coversNow)
      const res = await fetch('/api/stock/return-photo', { method: 'POST', body: form })
      const json = (await res.json().catch(() => ({}))) as { error?: string; id?: string }
      if (!res.ok) { patch(key, { status: 'error', error: json.error ?? (res.status === 413 ? 'Photo too large' : `Upload failed (${res.status})`) }); return }
      patch(key, { status: 'saved', id: json.id })
      startRefresh(() => router.refresh())
    } catch {
      patch(key, { status: 'error', error: 'No connection - try again' })
    }
  }
  const upload = (files: FileList | null) => {
    if (!files?.length) return
    const noteNow = note, coversNow = coversFrom
    setNote('')
    for (const file of Array.from(files)) void uploadOne(file, noteNow, coversNow)
  }
  const dismiss = (key: string) => setItems((list) => list.filter((it) => { if (it.key === key) URL.revokeObjectURL(it.preview); return it.key !== key }))
  const uploading = items.filter((it) => it.status === 'uploading').length

  return (
    <div className="space-y-1.5">
      {items.length > 0 && (
        <ul className="flex gap-1.5 overflow-x-auto pb-1" aria-label="Photos being added">
          {items.map((it) => (
            <li key={it.key} className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-border">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={it.preview} alt={`${riderName} returns - ${it.status === 'uploading' ? 'uploading' : it.status === 'saved' ? 'saved' : 'not saved'}`} className={cn('h-full w-full object-cover', it.status === 'uploading' && 'opacity-60')} />
              <span className={cn('absolute bottom-0.5 right-0.5 rounded-full p-0.5 text-white', it.status === 'saved' ? 'bg-emerald-600' : it.status === 'error' ? 'bg-destructive' : 'bg-black/60')}>
                {it.status === 'uploading' ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : it.status === 'saved' ? <Check className="h-3 w-3" aria-hidden="true" /> : <AlertTriangle className="h-3 w-3" aria-hidden="true" />}
              </span>
              {it.status === 'error' && <button type="button" onClick={() => dismiss(it.key)} className="absolute inset-0 flex items-end bg-black/50 p-1 text-left text-[9px] leading-tight text-white" title={it.error}>{it.error} - tap to remove</button>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => { upload(e.target.files); e.target.value = '' }} aria-label={`Photograph ${riderName}'s returns`} />
        <input ref={galleryRef} type="file" accept="image/*" multiple className="sr-only" onChange={(e) => { upload(e.target.files); e.target.value = '' }} aria-label={`Choose ${riderName}'s return photos`} />
        {earlierDays.length > 0 && (
          <select value={coversFrom} onChange={(e) => setCoversFrom(e.target.value)} className="h-8 rounded-lg border border-border bg-background px-2 text-xs" aria-label="Days this photo covers">
            <option value={day}>This day only</option>
            {earlierDays.slice(0, 4).map((d) => <option key={d} value={d}>Also from {new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}</option>)}
          </select>
        )}
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="note (optional)" className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-xs" aria-label="Photo note" />
        <button type="button" onClick={() => cameraRef.current?.click()} className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2 text-xs"><Camera className="w-3.5 h-3.5" aria-hidden="true" />Camera</button>
        <button type="button" onClick={() => galleryRef.current?.click()} className="inline-flex h-8 items-center gap-1 rounded-lg bg-sky-600 px-2 text-xs font-medium text-white"><ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />Add photos</button>
        {uploading > 0 && <span role="status" className="text-[11px] text-muted-foreground">sending {uploading}…</span>}
      </div>
    </div>
  )
}

export function ReturnPhotoDelete({ id }: { id: string }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  return (
    <button type="button" disabled={busy} onClick={() => { if (!window.confirm('Remove this photo?')) return; start(async () => { await fetch('/api/stock/return-photo', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }); router.refresh() }) }} className="absolute right-1 top-1 rounded-md bg-black/60 p-1 text-white" aria-label="Remove photo">
      <Trash2 className="w-3 h-3" aria-hidden="true" />
    </button>
  )
}
