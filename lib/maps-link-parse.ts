/** Coordinates written in the text of a Google Maps link (no network). Safe in client and server code. */
export function coordsFromMapsText(url: string): { lat: number; lng: number } | null {
  const patterns: RegExp[] = [
    /[?&](?:q|ll|query|destination|center)=(-?\d+\.?\d*)(?:,|%2C)\s*(-?\d+\.?\d*)/i,
    /@(-?\d+\.?\d*),(-?\d+\.?\d*)/,
    /!3d(-?\d+\.?\d*)!4d(-?\d+\.?\d*)/,
    /\/(-?\d+\.\d+),(-?\d+\.\d+)(?:[/?#,]|$)/,
  ]
  for (const re of patterns) {
    const m = re.exec(url)
    if (!m) continue
    const lat = parseFloat(m[1]), lng = parseFloat(m[2])
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng }
  }
  return null
}
