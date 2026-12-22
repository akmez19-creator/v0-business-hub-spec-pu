import type { SupabaseClient } from '@supabase/supabase-js'
import { loadRoundChatReview } from './round-chat-review'
import { packReview } from './pack-review'
import type { ReviewOrder } from './round-review'

type Candidate = Pick<ReviewOrder, 'id' | 'created_at' | 'contact_1' | 'qty' | 'list_product' | 'product_id' | 'products' | 'sales_type' | 'amount'> & {
  wrongNumberAt: string | null
}

// Review the count of paid packs independently of the conversation. A
// damaged or missing catalogue link cannot establish a different price.
async function checkPacks(db: SupabaseClient, orders: Candidate[], unavailable: Set<string>) {
  const questions = new Map<string, string>()
  const grouped = new Map<string, Candidate[]>()
  for (const order of orders) {
    if (!order.product_id || order.sales_type !== 'sale' || !/\bset of \d+$/i.test(order.list_product?.trim() ?? '')) continue
    const group = grouped.get(order.product_id) ?? []
    group.push(order)
    grouped.set(order.product_id, group)
  }
  const ids = [...grouped.keys()]
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100)
    try {
      const { data, error } = await db.from('products')
        .select('id,name,price,bundle_prices,is_b1g1,has_variants,promo_price').in('id', batch)
      if (error || !data) throw new Error('Catalogue unavailable')
      for (const item of data) {
        for (const order of grouped.get(item.id) ?? []) {
          const question = packReview(order, item)
          if (question) questions.set(order.id, question)
        }
      }
    } catch {
      for (const id of batch) for (const order of grouped.get(id) ?? []) unavailable.add(order.id)
    }
  }
  return questions
}

export async function loadDispatchReview(db: SupabaseClient, orders: Candidate[], unavailable = new Set<string>()) {
  const [{ flags }, questions] = await Promise.all([
    loadRoundChatReview(db, orders, unavailable),
    checkPacks(db, orders, unavailable),
  ])
  for (const id of questions.keys()) if (!flags.has(id)) flags.set(id, 'pack')
  return { flags, questions, unavailable: unavailable.size > 0 }
}
