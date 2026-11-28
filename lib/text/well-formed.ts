/**
 * JavaScript strings are UTF-16: an emoji is two code units (a surrogate pair),
 * so `text.slice(0, n)` can end in the first half of one. `JSON.stringify`
 * escapes that half as `\ud83d`, and OpenAI / the AI Gateway reject the whole
 * request body with "Invalid body: failed to parse JSON value"; Postgres
 * refuses to store it too. The Floating Boat ad caption cut at 600 did exactly
 * this on every draft of every thread from that ad (11 Oct 2026).
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** The text without any unpaired surrogate - safe to serialise and to store. */
export function wellFormed(text: string): string {
  return text.replace(LONE_SURROGATE, '')
}

/** `text.slice(0, max)` that never leaves half an emoji at the cut. */
export function clip(text: string, max: number): string {
  return wellFormed(text.length > max ? text.slice(0, max) : text)
}
