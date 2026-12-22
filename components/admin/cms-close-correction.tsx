'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { finishCmsCorrection } from '@/lib/cms-actions'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

export function CmsCloseCorrection({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const router = useRouter()

  async function close() {
    setBusy(true)
    try {
      const result = await finishCmsCorrection(id, note)
      if (result.error) setError(result.error)
      else { setOpen(false); router.refresh() }
    } catch { setError('Could not confirm the save. Refresh and check the request.') }
    finally { setBusy(false) }
  }
  return open ? (
    <div className="space-y-2">
      <label className="block">What was checked or corrected?
        <Textarea required maxLength={400} value={note} onChange={e => setNote(e.target.value)} />
      </label>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
        <Button disabled={busy || !note.trim()} onClick={close}>Record outcome and close</Button>
      </div>
    </div>
  ) : <div><Button variant="outline" size="sm" onClick={() => setOpen(true)}>Record outcome</Button></div>
}
