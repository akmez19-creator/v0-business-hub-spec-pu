'use server'

import { fetchAll } from '@/lib/supabase/fetch-all'
import { revalidatePath } from 'next/cache'
import { requireBuyer } from '@/lib/local-purchasing/auth'
import { createInventoryProductRecord } from '@/lib/products/pricing-server'
import { PRODUCT_PRICING_COLUMNS, type NewInventoryProductInput } from '@/lib/products/pricing'
import type { Product } from '@/lib/types'

export async function createInventoryProductAction(input: NewInventoryProductInput): Promise<Product> {
  const { supabase, db } = await requireBuyer()
  const result = await createInventoryProductRecord(supabase, { ...input, unitCostNet: null })
  if (!result.created && !result.replayed) {
    throw new Error('This product already exists in Inventory. Its prices and variants were not changed. Close Add Product and edit the existing product instead.')
  }
  const { data, error } = await db.from('products')
    .select(`${PRODUCT_PRICING_COLUMNS},sku,description,is_active,created_at,remarks,sold_out,last_counted_at,shelf_code,zone,cost_price,cost_price_at`)
    .eq('id', result.productId).single()
  if (error || !data) throw new Error('The product was saved, but could not be read back. Retry without changing the form; it will not create another product.')
  revalidatePath('/dashboard/deliveries/inventory')
  revalidatePath('/dashboard/purchasing/local', 'layout')
  return data as Product
}

// Read only. Load original supplier labels on demand so a catalogue link can
// be checked without treating the purchase order as a new warehouse receipt.
export async function inventoryPurchases(productId: string) {
  const { db } = await requireBuyer()
  const [imports, local] = await Promise.all([
    fetchAll<{ id: string; product_name: string | null; supplier_name: string | null; order_date: string | null; status: string | null; qty: number | null }>(
      (a,b) => db.from('purchase_orders').select('id,product_name,supplier_name,order_date,status,qty')
        .eq('product_id', productId).order('order_date', {ascending: false, nullsFirst: false}).order('id').range(a,b)),
    fetchAll<{ id: string; qty: number; unit: string | null; supplier_label: string | null; local_purchases: LocalDoc | LocalDoc[] }>(
      (a,b) => db.from('local_purchase_lines').select('id,qty,unit,supplier_label,local_purchases!inner(supplier_label,purchase_date,status)')
        .eq('product_id', productId).eq('local_purchases.status','recorded').order('id').range(a,b)),
  ])
  return [
    ...imports.map(p => ({ id: p.id, kind: 'Import', name: p.product_name, supplier: p.supplier_name,
      date: p.order_date, status: p.status, quantity: p.qty, unit: null })),
    ...local.map(l => {
      const doc = Array.isArray(l.local_purchases) ? l.local_purchases[0] : l.local_purchases
      return { id: l.id, kind: 'Local', name: l.supplier_label, supplier: doc?.supplier_label,
        date: doc?.purchase_date, status: 'Recorded', quantity: l.qty, unit: l.unit }
    }),
  ].sort((a,b) => (b.date || '').localeCompare(a.date || ''))
}

type LocalDoc = { supplier_label: string | null; purchase_date: string | null }
