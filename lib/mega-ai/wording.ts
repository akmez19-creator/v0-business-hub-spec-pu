export type Area = 'sales' | 'rider'
export type Wording = Record<Area, readonly string[]>

// Keep the reviewed lists as literal arrays, one per line.
export const approved: Wording = {
  sales: [],
  rider: [],
}

const letters = /^[a-zàâäæçéèêëîïôöœùûüÿ]+$/

// Preserve words, accents and negation. Never drop an unsupported part of
// a message to make the remainder look like an approved phrase.
export function normalizeWording(text: string): string {
  if (typeof text !== 'string' || text.length > 160 ||
      /[^a-zàâäæçéèêëîïôöœùûüÿ\u0300\u0301\u0302\u0308\u0327 1-9'’\u00a0\u202f.!?-]/i.test(text)) return ''
  const value = text.normalize('NFC').toLowerCase().replace(/’/g, "'")
    .replace(/[ \u00a0\u202f]+/g, ' ').trim().replace(/[.!?]{1,3}$/, '').trimEnd()
  if (!value || value.length > 100) return ''
  const words = value.split(' ')
  let digits = 0
  for (const word of words) {
    if (/^[1-9]$/.test(word)) {
      if (++digits > 1) return ''
    } else if (!word.split(/['-]/).every(part => letters.test(part))) return ''
  }
  return words.length > digits ? value : ''
}

export function additionalWording(area: Area, text: string, rules: Wording = approved): boolean {
  if (area !== 'sales' && area !== 'rider') return false
  const phrase = normalizeWording(text)
  return !!phrase && Array.isArray(rules?.[area]) && rules[area].includes(phrase)
}
