'use client'

import { useState } from 'react'
import { Loader2, PhoneForwarded } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { lastCustomerNumber, localDigits } from '@/lib/inbox/number-in-text'

/**
 * The conversation is linked to an order and the customer has written a number
 * that is not the one on it (Sam Sam, 25 Nov: "57888786" after being asked for
 * a valid number, the order still on a stranger's number while the rider was
 * out). One press writes it on the order - logged, add-ons follow, call reopened.
 */
export function OrderNumberFromChat({ deliveryId, code, orderPhone, messages, onSaved }: {
  deliveryId: string
  code: string | null
  orderPhone: string | null
  messages: ReadonlyArray<{ fromBusiness: boolean; text: string }>
  onSaved: (text: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const given = lastCustomerNumber(messages)
  if (!given || given === localDigits(orderPhone) || done === given) return null
  const apply = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/inbox/order-number', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'apply', deliveryId, number: given }) })
      const json = (await res.json()) as { success?: boolean; error?: string; changed?: string[] }
      if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`)
      setDone(given)
      onSaved(`${code ?? 'Order'}: ${json.changed?.join(', ') || 'number updated'}. The rider sees it now; the confirmation call is back in the list.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/5 px-2.5 py-2 text-xs">
      <p>The customer wrote <span className="font-semibold tabular-nums">{given}</span>{orderPhone ? <>; the order has <span className="tabular-nums">{orderPhone}</span></> : null}.</p>
      <Button type="button" size="sm" variant="outline" className="h-8 justify-start" disabled={busy} onClick={() => void apply()}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <PhoneForwarded className="h-3.5 w-3.5" aria-hidden="true" />}
        Use {given} on {code ?? 'the order'}
      </Button>
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </div>
  )
}
