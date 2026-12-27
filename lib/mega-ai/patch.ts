import 'server-only'
import { allowedPhrase } from './suggestions'
import { approved, normalizeWording, type Area } from './wording'

const file = 'lib/mega-ai/wording.ts'
const maxBatch = 12
const maxEntries = 100

function canonical(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && normalizeWording(value) === value
}

// Generate a review artifact only. The path, hunk and surrounding source
// are fixed. Git must find the previous lists exactly, including the list
// for the other area, or the patch cannot be applied.
export function buildPatch(area: Area, phrases: readonly string[]): string {
  if ((area !== 'sales' && area !== 'rider') || !Array.isArray(phrases) ||
      !phrases.length || phrases.length > maxBatch) throw new TypeError('Invalid wording selection.')
  for (const list of [approved.sales, approved.rider]) {
    if (!Array.isArray(list) || list.length > maxEntries || !list.every(canonical) || new Set(list).size !== list.length) {
      throw new TypeError('Invalid approved wording.')
    }
  }
  const entries = new Set(approved[area])
  for (const phrase of phrases) {
    if (!canonical(phrase) || !allowedPhrase(area, phrase)) throw new TypeError('Unrecognised wording.')
    entries.add(phrase)
  }
  if (entries.size === approved[area].length) throw new TypeError('No new wording.')
  if (entries.size > maxEntries) throw new TypeError('Wording list is full.')
  const row = (key: Area, list: readonly string[]) => '  ' + key + ': ' + JSON.stringify(list) + ','
  const lines = [
    'diff --git a/' + file + ' b/' + file,
    '--- a/' + file,
    '+++ b/' + file,
    '@@ -4,5 +4,5 @@',
    ' // Keep the reviewed lists as literal arrays, one per line.',
    ' export const approved: Wording = {',
  ]
  for (const key of ['sales', 'rider'] as const) {
    lines.push((key === area ? '-' : ' ') + row(key, approved[key]))
    if (key === area) lines.push('+' + row(key, [...entries]))
  }
  return [...lines, ' }', ''].join('\n')
}
