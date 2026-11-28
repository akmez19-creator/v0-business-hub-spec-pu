import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { checkDeliveryPin, nameGivenWithPin, type DeliveryPinEvidence, type PinCheck } from './delivery-pin'

export async function checkWhatsAppDeliveryPin(
  supabase: SupabaseClient,
  evidence: DeliveryPinEvidence,
  activeLocalities?: readonly { name: string }[],
): Promise<PinCheck> {
  if (!evidence.pin) return checkDeliveryPin(evidence, null, null)
  if (!activeLocalities) {
    const { data, error } = await supabase.from('localities').select('name').eq('is_active', true).order('name')
    if (error) return { state: 'review', detail: 'The delivery area lookup is unavailable. Check the WhatsApp pin and delivery area before booking.' }
    activeLocalities = data
  }
  const locality = nameGivenWithPin(evidence, activeLocalities)
  if (!locality) return checkDeliveryPin(evidence, null, null)
  const { data, error } = await supabase.from('locality_coordinates').select('lat, lng').eq('locality', locality.trim().toLowerCase()).maybeSingle()
  if (error) return { state: 'review', detail: 'The map reference lookup is unavailable. Check the WhatsApp pin and delivery area before booking.' }
  return checkDeliveryPin(evidence, locality, data)
}
