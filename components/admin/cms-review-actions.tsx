'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Check, Edit3, Loader2 } from 'lucide-react'
import { reviewCmsModification } from '@/lib/admin-actions'
import type { CmsPriceModification } from './cms-price-review'

export function CmsReviewActions({ modification }: { modification: CmsPriceModification }) {
  const router = useRouter()
  const [saving, setSaving] = useState(false)
  const [adjusting, setAdjusting] = useState(false)
  const [price, setPrice] = useState(String(modification.new_price ?? ''))
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const review = modification.priceReview
  if (!review || 'blocked' in review) {
    return <p className="text-sm text-amber-700 dark:text-amber-400" role="status">
      {review?.blocked ?? 'Refresh to check the current price request.'}
    </p>
  }
  if (saved) return <p role="status" className="text-sm text-emerald-600">Decision saved</p>

  const valid = /^\d+(\.\d{1,2})?$/.test(price.trim()) && Number.isSafeInteger(Math.round(Number(price) * 100))
  const save = async (action: 'approve' | 'reject') => {
    if (saving || (adjusting && !valid)) return
    setSaving(true)
    setError('')
    try {
      const result = await reviewCmsModification({
        modificationId: modification.id,
        deliveryId: modification.target_delivery_id,
        version: review.version,
        action,
        adjustedPrice: adjusting ? Number(price) : undefined,
      })
      if (result.error) setError(result.error)
      else {
        setSaved(true)
        router.refresh()
      }
    } catch {
      setError('Could not confirm the decision. Refresh before trying again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-md bg-muted/50 p-2 text-sm">
        <p>{review.retained} remaining · Proposed total <strong>Rs {review.proposed}</strong></p>
        <p className="mt-1 text-xs text-muted-foreground">
          Rejecting the custom price sets the total to Rs {review.standardPrice} for those same items.
        </p>
      </div>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
      {adjusting ? (
        <div className="space-y-2">
          <label className="block text-sm">
            Total for remaining items (Rs)
            <Input type="number" min="0" step="0.01" value={price} disabled={saving}
              onChange={event => setPrice(event.target.value)} aria-invalid={!valid} className="mt-1" />
          </label>
          {!valid && <p className="text-xs text-destructive">Enter a non-negative amount with up to two decimals.</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setAdjusting(false)} disabled={saving}>Cancel</Button>
            <Button size="sm" onClick={() => save('approve')} disabled={saving || !valid}>
              {saving && <Loader2 aria-hidden className="size-4 animate-spin" />}Save &amp; approve
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => save('reject')} disabled={saving}>
            Use Rs {review.standardPrice}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setAdjusting(true)} disabled={saving}>
            <Edit3 aria-hidden className="size-4" />Adjust
          </Button>
          <Button size="sm" onClick={() => save('approve')} disabled={saving}>
            {saving ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Check aria-hidden className="size-4" />}Approve
          </Button>
        </div>
      )}
    </div>
  )
}
