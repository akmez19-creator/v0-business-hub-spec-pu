'use client'

import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { QuickOrderProduct } from '@/lib/orders/quick-order'

export function OrderProductSelect({ id, products, value, onChange, disabled }: {
  id: string
  products: QuickOrderProduct[]
  value: string
  onChange: (id: string) => void
  disabled?: boolean
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} className="w-full"><SelectValue placeholder="Choose a product" /></SelectTrigger>
      <SelectContent position="popper" className="max-h-[320px]">
        <SelectGroup>
          {products.map((product) => <SelectItem key={product.id} value={product.id} disabled={product.sold_out === true}>{product.name}{product.sold_out ? ' · Sold out' : ''}</SelectItem>)}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
