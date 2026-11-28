'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import useSWR from 'swr'
import { RegionTypeahead } from '@/components/dashboard/region-typeahead'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { readInbox } from '@/components/inbox/inbox-session'
import { confirmationLocationError, isBroadCallLocality, type ConfirmedLocation } from '@/lib/confirmation-location'

export function ConfirmationLocation({ order, value, onChange, disabled }: {
  order: { id: string; locality: string; phone: string; hasPin: boolean }
  value: ConfirmedLocation
  onChange: (value: ConfirmedLocation) => void
  disabled: boolean
}) {
  const router = useRouter()
  const { data, error, mutate } = useSWR<{ regions?: string[] }>('/api/extension', readInbox, { revalidateOnFocus: false })
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const regions = data?.regions ?? []
  const canonical = regions.find((name) => name.toLowerCase() === value.locality.trim().toLowerCase())
  const changed = canonical?.trim().toLowerCase() !== order.locality.trim().toLowerCase()
  const broad = isBroadCallLocality(value.locality)
  const incomplete = confirmationLocationError({ ...value, checked: true })

  async function saveLocality() {
    if (!canonical || saving) return
    setSaving(true)
    setMessage(null)
    onChange({ ...value, locality: canonical, checked: false })
    try {
      const response = await fetch('/api/inbox/order-amendment', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: order.id, contact1: order.phone, region: canonical, source: 'call_location' }),
      })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || 'Could not save the locality. Nothing is confirmed.')
      setMessage(['Locality saved. Wait for the order to refresh, then check the address below.', ...(Array.isArray(result.changed) ? result.changed.filter((item: unknown) => typeof item === 'string') : [])].join(' '))
      router.refresh()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save the locality.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <fieldset disabled={disabled || saving} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-bold">Exact delivery location</legend>
      <Label htmlFor={`locality-${order.id}`}>Locality from the existing list ({regions.length || 'loading'})</Label>
      <RegionTypeahead id={`locality-${order.id}`} value={value.locality} regions={regions} onReload={() => void mutate()}
        onChange={(locality) => { setMessage(null); onChange({ ...value, locality, checked: false, routingConfirmed: false }) }} />
      {error && <p role="alert" className="text-xs text-destructive">Could not load localities. <button type="button" className="underline" onClick={() => void mutate()}>Retry</button></p>}
      {value.locality && regions.length > 0 && !canonical && <p className="text-xs text-destructive">Select a matching locality; do not guess or enter a new region.</p>}
      <Label htmlFor={`address-detail-${order.id}`}>Address / landmark</Label>
      <Input id={`address-detail-${order.id}`} maxLength={200} value={value.detail} placeholder="e.g. Lot 5, opposite the village hall" aria-describedby={`address-help-${order.id}`}
        onChange={(event) => onChange({ ...value, detail: event.target.value, checked: false })} />
      {broad && (
        <div className="flex flex-col gap-2 rounded-md bg-muted p-2 text-sm">
          <p><strong>{value.locality} covers several areas.</strong> Ask which part. If the client confirms a more specific delivery locality from the list, select it. Otherwise keep this town only if its route is correct.</p>
          <div className="flex items-start gap-2">
            <Checkbox id={`route-locality-${order.id}`} checked={value.routingConfirmed} onCheckedChange={(checked) => onChange({ ...value, routingConfirmed: checked === true, checked: false })} />
            <Label htmlFor={`route-locality-${order.id}`} className="text-xs leading-relaxed">I checked which part and confirmed this locality is the correct route.</Label>
          </div>
        </div>
      )}
      {changed && canonical && (
        <>
          <Button type="button" variant="outline" disabled={saving} onClick={saveLocality}>{saving ? 'Saving locality…' : `Save locality: ${canonical}`}</Button>
          <p className="text-xs text-muted-foreground">Save the correct locality before quoting its time window. Printed / loaded orders keep their rider; notify dispatch of the address change.</p>
        </>
      )}
      <div className="flex items-start gap-2">
        <Checkbox id={`location-checked-${order.id}`} checked={value.checked} disabled={!canonical || changed || !!incomplete}
          onCheckedChange={(checked) => onChange({ ...value, locality: canonical ?? value.locality, checked: checked === true })} />
        <Label htmlFor={`location-checked-${order.id}`} className="text-xs leading-relaxed">Client verified this exact locality and address. I can now read the saved delivery window.</Label>
      </div>
      {order.hasPin && <div className="flex items-start gap-2">
        <Checkbox id={`pin-conflict-${order.id}`} checked={value.pinConflict === true} onCheckedChange={(checked) => onChange({ ...value, pinConflict: checked === true })} />
        <Label htmlFor={`pin-conflict-${order.id}`} className="text-xs leading-relaxed">Client says the saved pin is for a different address.</Label>
      </div>}
      <p id={`address-help-${order.id}`} className="text-xs text-muted-foreground">The rider sees this address or landmark. Add a street, house, building or useful directions. A map pin is separate and optional.</p>
      {message && <p role="status" className="text-xs">{message}</p>}
    </fieldset>
  )
}
