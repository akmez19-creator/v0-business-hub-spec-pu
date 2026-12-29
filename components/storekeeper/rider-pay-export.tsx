'use client'

import { useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ContractorPay } from '@/lib/rider-pay'

type Contractor = Pick<ContractorPay, 'contractorId' | 'name'>
type ExportProps = { week?: string } & (
  | { contractor: Contractor; contractors?: never }
  | { contractors: Contractor[]; contractor?: never }
)

const excelType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

export function RiderPayExport({ contractor, contractors, week }: ExportProps) {
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const current = contractor ?? contractors?.find((c) => c.contractorId === selected)
  const period = week ? `week of ${week}` : 'all weeks'
  const choices = contractors?.slice().sort((a, b) => a.name.localeCompare(b.name, 'en'))

  async function download() {
    if (busy || (selected && !current)) return
    setBusy(true)
    setError('')
    try {
      const params = new URLSearchParams()
      if (current) params.set('contractor', current.contractorId)
      if (week) params.set('week', week)
      const query = params.toString()
      const response = await fetch(`/api/storekeeper/rider-pay/export${query ? `?${query}` : ''}`, { cache: 'no-store' })
      if (response.redirected || response.status === 401) {
        setError('Please sign in again to download rider pay.')
        return
      }
      if (!response.ok) {
        const body = await response.json().catch(() => null)
        setError(typeof body?.error === 'string' && body.error ? body.error : 'Could not prepare the Excel file. Please try again.')
        return
      }
      const file = await response.blob()
      if (!file.size || file.type.split(';')[0] !== excelType) throw new Error('Invalid spreadsheet')
      const filename = response.headers.get('content-disposition')?.match(/filename="?([^";/\\]+\.xlsx)"?/i)?.[1]
      const link = document.createElement('a')
      link.href = URL.createObjectURL(file)
      link.download = filename || `rider-pay-${week ?? 'all-weeks'}.xlsx`
      document.body.appendChild(link)
      try {
        link.click()
      } finally {
        link.remove()
        setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
      }
    } catch {
      setError('Could not download the Excel file. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const button = (
    <Button type="button" variant="outline" size="sm" className="min-h-10 flex-auto" onClick={download}
      disabled={busy || (!!selected && !current)} aria-busy={busy}
      aria-label={`Download Excel for ${current?.name ?? 'all contractors'}, ${period}`}>
      {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Download aria-hidden="true" className="size-4" />}
      {busy ? 'Preparing…' : contractor ? 'Excel' : 'Download Excel'}
    </Button>
  )

  return (
    <div className={contractors ? 'space-y-2 border-t border-border pt-3' : 'min-w-0 space-y-1'}>
      {choices ? (
        <>
          <p className="text-xs font-medium">{week ? 'Payout details for this week' : 'Payout history, including paid contractors'}</p>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Contractor for Excel download" disabled={busy} value={selected}
              onChange={(event) => { setSelected(event.target.value); setError('') }}
              className="h-10 min-w-0 max-w-full flex-[1_1_10rem] rounded-md border border-border bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <option value="">All contractors</option>
              {choices.map((c, i) => (
                <option key={c.contractorId} value={c.contractorId}>
                  {c.name}{choices[i - 1]?.name === c.name || choices[i + 1]?.name === c.name ? ` · ${c.contractorId.slice(-6)}` : ''}
                </option>
              ))}
            </select>
            {button}
          </div>
        </>
      ) : button}
      {error && <p role="alert" className="max-w-xs text-xs text-red-500">{error}</p>}
    </div>
  )
}
