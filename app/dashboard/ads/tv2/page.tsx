import { redirect } from 'next/navigation'
import { canViewSalesTv } from '@/lib/ads/tv2-server'
import AdsManager from '@/components/ads/ads-manager'

export const metadata = { title: 'Sales TV 2.0 · Made by Moris' }

export default async function SalesTvPage() {
  if (!await canViewSalesTv()) redirect('/dashboard')
  return <AdsManager tablet />
}
