import { fold } from '@/lib/inbox/confirmation-gate'

export const VENUE = /\b(?:school|college|hospital|clinic|church|temple|mosque|kovil|mall|market|station|supermarket|pharmacy|hotel|stadium|restaurant|shop|store|ecole|eglise|magasin|boutique|pharmacie|hopital|super u)\b/
export const wordsOf = (text: string) => fold(text).replace(/[^a-z0-9]+/g, ' ').trim()

/** A caution can invalidate a pin, never certify a location. Also used by
 * the customer reply form, which can contain a note alongside a location. */
export function pinCaution(text: string): 'rejected' | 'landmark' | null {
  const words = wordsOf(text)
  if (/\b(?:wrong link|old link|ignore this link|ignore that link|mauvais lien)\b/.test(words)) return 'rejected'
  if (VENUE.test(words) && /^(?:near|opposite|beside|behind|next to|pres de|pre kot|vis a vis)\b/.test(words)) return 'landmark'
  if (/\b(?:wrong|incorrect|old|other|another|bad|mauvaise?) (?:pin|location|place|address|spot|position|point|lieu|endroit|adresse)\b/.test(words) ||
      /\b(?:pin|location|address|point|position|lieu|endroit|adresse)(?: is| was| s| est| la)? (?:wrong|incorrect|bad|inaccurate|pa bon|pas bon|mauvaise?|faux)\b/.test(words) ||
      /\b(?:not|isn t|isnt|don t|dont|do not|pas|pa) (?:at |a |the |my |our |me |le |la |mon |ma |mo |nou |enn |sa |bon |bonne |correct |exact |real |actual |right )*(?:here|there|this|that|where|home|house|place|location|pin|address|spot|delivery|deliver|live|stay|work|exact\w*|correct|right|bon|bonne|position|adresse|maison|lakaz|kaz|la bas|laba|isi|reste|res|kot|livr\w*)\b/.test(words) ||
      /\b(?:ignore|discard|forget|don t use|do not use|dont use|pa servi|ignorez) (?:this |the |that |last |previous |sa |le |la |cette )*(?:pin|location|address|point|position|adresse)\b/.test(words)) return 'rejected'
  if (/\b(?:pin|location|point|it|this|that) (?:is |s |la |est |just |only |very )*(?:near|nearby|close to|beside|next to|opposite|behind|pres de|pre kot)\b/.test(words) ||
      /\b(?:landmark|repere|reper|approx\w*|for reference|rough (?:pin|location)|near (?:the |this |that )?(?:pin|location|point)|(?:i|we) (?:live|stay) (?:close|nearby|near)|(?:not far|close) from (?:it|there|the pin)|(?:just|only) (?:nearby|a guide)|voisin|neighbou?r s (?:house|place)|mo res pre|mo reste pre)\b/.test(words) ||
      (VENUE.test(words) && /\b(?:this|that|it|pin|location|position|point|sa|li) (?:is|s|shows|la|c est|est|kot|at)\b/.test(words))) return 'landmark'
  return null
}
