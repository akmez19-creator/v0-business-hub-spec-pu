import { verifiedAddress, type DeliveryAddressFields } from '@/lib/delivery-address'

export function AddressDetail({ detail, pinRecheck }: { detail?: string | null; pinRecheck?: boolean | null }) {
  if (!detail && !pinRecheck) return null
  return <span className="block min-w-0 whitespace-normal break-words text-xs text-muted-foreground">
    {detail && <span className="block"><span className="font-medium text-foreground">Address:</span> {detail}</span>}
    {pinRecheck && <span className="block font-medium">Pin needs rechecking</span>}
  </span>
}

export function DeliveryAddress({ order }: { order: DeliveryAddressFields & { locality?: string | null } }) {
  return <AddressDetail detail={verifiedAddress(order)?.detail} pinRecheck={order.address_pin_recheck} />
}
