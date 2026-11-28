/**
 * Which language the customer is writing in, decided by the code so the prompt
 * can say it outright. "Reply in the SAME language the customer used" left it
 * to the model, and 17 of 2,553 drafts in 14 days (11 Oct) answered an English
 * customer in French - Anoushka's "How many days for delivery kindly?" got
 * "Oui Anoushka, c'est bien Rs 399...". Function words decide, not nouns:
 * Mauritians write Kreol and French around English nouns ("Trianon si ou fer
 * delivery?" is Kreol), so "delivery" and "order" count for nobody.
 */
export type CustomerLanguage = 'English' | 'French' | 'Mauritian Kreol'

const KREOL = /\b(mo|ou|nou|zot|li|ena|pena|kapav|bizin|anvi|pou|kot|ki|fer|pe|inn|ti|pa|dan|lor|avek|koumsa|aster|zordi|dime|komie|konbien|mersi|wi|bonzour|gete|pran|enn|bann|mem|boukou|tigit|gagn|ress|kone|konn|dir|zis|tou|kan|kouma|akoz|sa|ale)\b/g
const FRENCH = /\b(je|vous|votre|vos|est|c'est|combien|merci|oui|svp|possible|le|les|une|un|des|pour|avec|quel|quelle|prix|bonjour|bonsoir|voudrais|j'aimerais|disponible|encore|aussi|chez|moi|nous|sommes|pouvez|pourriez|quand|demain|aujourd'hui|livraison|commande|cette|cet|bien|pas|ne|et|ça|cela|mais|très|toujours|déjà|deja|reçu|recu|svp|stp)\b/g
const ENGLISH = /\b(the|is|are|please|want|how|much|can|you|i|my|price|thanks|thank|hi|hello|yes|no|it|this|buy|need|when|where|available|still|would|like|do|does|have|get|send|tomorrow|today|pls|plz|ok|okay|and|for|with|me|am|will|if|not|what|which|one|received|kindly|possible|sorry)\b/g

function hits(text: string, re: RegExp): number {
  return new Set(text.toLowerCase().match(re) ?? []).size
}

/**
 * The language of the customer's latest messages, or null when nothing in them
 * says ("Amaury 57589907"). Kreol wins ties against French and English because
 * its function words appear in no other language; French needs more French
 * than English words; English is the default once anything is recognised.
 */
export function customerLanguage(texts: readonly string[]): CustomerLanguage | null {
  const text = texts.filter(Boolean).join('\n')
  if (!text.trim()) return null
  const kreol = hits(text, KREOL)
  const french = hits(text, FRENCH)
  const english = hits(text, ENGLISH)
  if (kreol >= 2 && kreol >= french && kreol >= english) return 'Mauritian Kreol'
  if (french >= 2 && french > english) return 'French'
  if (english >= 2 && english > french) return 'English'
  return null
}
