import { mapsPointFromText } from './maps-link-parse'
import { pinCaution, VENUE, wordsOf } from './pin-caution'

export const MAPS_URL_REGEX = /https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/(?:kgs|maps)|(?:www\.)?google\.[a-z.]+\/maps|maps\.(?:google\.[a-z.]+|apple\.com)|(?:www\.)?waze\.com|share\.google|(?:www\.)?openstreetmap\.org)[^\s)}"'\]]*/gi

type Note = {
  client_response?: string | null
  delivery_notes?: string | null
  address_pin_recheck?: boolean | null
  location_source?: string | null
  location_flagged?: boolean | null
}

// A delivery note is only a fallback for a stop without a saved pin. A
// directions URL, a named venue or a correction may be useful to the rider
// even when it cannot safely supply an exact marker.
export function exactNotePin(items: readonly Note[]) {
  let chosen: {lat:number; lng:number} | null = null
  for (const item of items) {
    if (item.address_pin_recheck || item.location_source === 'approximate' || item.location_flagged) return null
    for (const text of [item.client_response, item.delivery_notes]) {
      if (!text) continue
      const words = wordsOf(text)
      if (text.includes('[Location needs verification]') || pinCaution(text) || VENUE.test(words) ||
          /\b(?:near|opposite|beside|behind|next to|pres de|pre kot|old link|ignore this|wrong link|new link)\b/.test(words)) return null
      for (const url of text.match(MAPS_URL_REGEX) ?? []) {
        const point = mapsPointFromText(url)
        if (!point || point.approximate || (chosen && (point.lat !== chosen.lat || point.lng !== chosen.lng))) return null
        chosen = {lat:point.lat, lng:point.lng}
      }
    }
  }
  return chosen
}
