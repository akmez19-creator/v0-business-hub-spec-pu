/** Display-only public web URLs. Never use this as an SSRF allowlist for server fetches. */
export function sanitizePublicUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 8_192) return null
  try {
    const url = new URL(value.trim())
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      !host.includes('.') || host.includes(':') || /^\d+(?:\.\d+){3}$/.test(host) ||
      /(^|\.)(localhost|local|internal|invalid|test|example|home|lan|corp)$/.test(host) ||
      (url.port && !['80', '443'].includes(url.port))) return null
    url.hostname = host
    url.hash = ''
    return url.toString()
  } catch { return null }
}

export function mediaUrl(value: unknown): string | null {
  const safe = sanitizePublicUrl(value)
  return safe?.startsWith('https://') ? safe : null
}

export function adLibraryUrl(adId: string) {
  return /^\d{1,64}$/.test(adId) ? `https://www.facebook.com/ads/library/?id=${adId}` : null
}
