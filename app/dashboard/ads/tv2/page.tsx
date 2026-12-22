import { redirect } from 'next/navigation'
import { canViewSalesTv } from '@/lib/ads/tv2-server'
import { SalesTv2 } from '@/components/ads/sales-tv2'

export const metadata = { title: 'Sales TV 2.0 · Made by Moris' }

export default async function SalesTvPage() {
  if (!await canViewSalesTv()) redirect('/dashboard')
  return <SalesTv2 />
}
