import type { CustomerLanguage } from './customer-language'

const words = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const productKey = (name: string) => words(name).replace(/\s+set of \d+$/, '')
const namesPhrase = (text: string, phrase: string) => ` ${words(text)} `.includes(` ${words(phrase)} `)

const FIXED_COLOUR = /^Fixed colou?r\s*\|\s*([^|]+?)\s*\|\s*([^|]+)$/i
const LEGACY_FIXED_COLOUR = /^(Sun Protection Sleeve\s*-\s*Set of 3) are sold in sets of 3\s*,\s*available color available is sportswear color ([\p{L} -]+?) unisex only\.?$/iu

export const PRODUCT_EXCEPTION_RULE = 'Follow saved business instructions over default sales and tone rules. An explicit product-specific exception overrides catalogue defaults and earlier replies about that product. A fixed colour is the only colour sold for the whole item or set: never offer a choice or a mixed set. If the customer requests an unavailable combination or only says OK after a conflicting list, state the fixed colour and ask if it suits them. Do not confirm an order or change a colour on that turn. Never record a colour choice the customer did not make.'

export function readColourExceptions(instruction: string) {
  const legacy = new Map<string, string>()
  const explicit = new Map<string, string>()
  const context = instruction.split(/\r?\n/).flatMap((line) => {
    const rule = line.trim().replace(/^[-*]\s+/, '')
    const formatted = rule.match(FIXED_COLOUR)
    const match = formatted ?? rule.match(LEGACY_FIXED_COLOUR)
    if (!match) return [line]
    const key = productKey(match[1])
    const value = match[2].trim()
    if (!key || !value || !/^[\p{L}\p{M}\d][\p{L}\p{M}\d -]{0,59}$/u.test(value)) return [line]
    const rules = formatted ? explicit : legacy
    rules.set(key, value)
    return formatted ? [] : [`${match[1]} is unisex sportswear and is sold in sets of 3.`]
  }).join('\n').trim()
  const colours = new Map([...legacy, ...explicit])
  return { context, fixedColourFor: (name: string) => colours.get(productKey(name)) ?? null }
}

const COLOUR_WORDS = 'black|blue|white|grey|gray|beige|cream|purple|red|green|brown|pink|orange|yellow|navy|khaki|lavender|noirs?|noires?|bleus?|bleues?|blancs?|blanches?|gris|grises?|mauve|violets?|violettes?|rouges?|verts?|roses?|blan|nwar|ble|gri|ver|roz|zonn'
const COLOUR_TOPIC = /\b(colou?rs?|couleurs?|kouler|kuler)\b/
const MIX = /\b(?:one of each|1 of each|one each|1 each|(?:un|une|enn) de chaque|enn sak|chaque couleur|sak kouler|(?:different|devenrent|deferment|mixed|assorted) colou?rs?|couleurs? (?:different\w*|varie\w*)|(?:diferan|differan|melanze) kouler|(?:kouler|kuler) (?:diferan|differan|melanze))\b/
const COLOUR_CHOICE = /\b(?:which|what|choose|pick|select|prefer|quelle?s?|choisir|preferez|ki|all|several|multiple|various|toutes? les|plusieurs)\b.{0,25}\b(?:colou?rs?|couleurs?|kouler|kuler)\b/
const ACCEPTANCE_ASK = /\b(?:does that work for you|est ce que cela vous convient|eski sa kouler la bon pou ou)\b/
const YES = /^(?:ok(?:ay|ey)?|yes|yeah|yep|oui|wi|d accord|dak(?:o|or)|fine|alright|sa bon)(?: (?:please|thanks|thank you|merci|mersi|svp))?$/
const ACK = /^(?:(?:ok(?:ay|ey)?|yes|yeah|yep|oui|wi|d accord|dak(o|or)|bon|fine|alright|thank you|thanks|thx|merci|mersi|noted|parfait|please|svp)\s*)+$/
const COLOUR_NOTE = /^(?:(?:prefer(?:red)?|requested|chosen)\s+)?(?:colou?rs?|couleurs?|koul[eè]rs?)(?:\s+(?:choice|preference))?\s*:/i

export function splitColourNotes(notes: string | null | undefined) {
  const other: string[] = []
  const colours: string[] = []
  for (const part of (notes ?? '').split(/\s*\|\s*|\r?\n/).map((part) => part.trim()).filter(Boolean)) {
    if (!COLOUR_NOTE.test(part)) {
      other.push(part)
      continue
    }
    const tailAt = part.search(/[.!?]\s+/)
    colours.push(tailAt < 0 ? part : part.slice(0, tailAt))
    if (tailAt >= 0) other.push(part.slice(tailAt + 1).trim())
  }
  return { other, colours }
}

function fixedAliases(colour: string) {
  return words(colour) === 'light purple' ? [colour, 'mauve clair', 'violet clair', 'lilas clair', 'mauve kler'] : [colour]
}

function withoutFixedColour(text: string, colour: string): string {
  let rest = ` ${words(text)} `
  for (const alias of fixedAliases(colour)) rest = rest.replaceAll(` ${words(alias)} `, '  ')
  return rest
}

export function namesOtherColour(text: string, fixed: string, catalogueColours: readonly string[] = []): boolean {
  const rest = withoutFixedColour(text, fixed)
  return new RegExp(`\\b(?:${COLOUR_WORDS})\\b`).test(rest)
    || catalogueColours.some((colour) => words(colour) !== words(fixed) && namesPhrase(rest, colour))
}

export function removeLocalityMentions(text: string, localities: readonly string[]): string {
  return localities.filter((name) => name.includes(' ')).sort((a, b) => b.length - a.length).reduce((rest, name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return rest.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), ' ')
  }, text)
}

export function acknowledgesColourList(customer: string, previousReply: string, catalogueColours: readonly string[]) {
  const previous = words(previousReply)
  return ACK.test(words(customer)) && (
    COLOUR_CHOICE.test(previous) || MIX.test(previous) || catalogueColours.filter((colour) => namesPhrase(previousReply, colour)).length > 1
  )
}

export function fixedColourDecision(input: {
  customer: string
  previousReply: string
  fixed: string
  catalogueColours: readonly string[]
  reply: string
  notes?: string | null
  language: CustomerLanguage | null
  setSize: number | null
}) {
  const { customer, previousReply, fixed, catalogueColours, reply, language, setSize } = input
  const text = words(customer)
  const namesFixed = (value: string) => fixedAliases(fixed).some((name) => namesPhrase(value, name))
  const contradicts = (value: string) => namesOtherColour(value, fixed, catalogueColours) || MIX.test(words(value))
  const question = /[?]/.test(customer) || /\b(?:which|what|do you (?:have|sell)|have you|don t have|is it|are there|quelle?s?|avez vous|disponible|pena|ki kouler|ena)\b/.test(text)
  const rejects = /\b(?:not|no|never|except|without|pas|sauf|sans|pa|apart)\b/.test(text)
  const askedToAccept = namesFixed(previousReply) && !contradicts(previousReply) && ACCEPTANCE_ASK.test(words(previousReply))
  const accepted = namesFixed(customer) && !contradicts(customer) && !question && !rejects
    || askedToAccept && YES.test(text)
  const clarify = contradicts(customer) || namesFixed(customer) && rejects
    || acknowledgesColourList(customer, previousReply, catalogueColours)
    || ACK.test(text) && contradicts(previousReply)
  const inform = !clarify && (COLOUR_TOPIC.test(text) || namesFixed(customer) && question) && !accepted
  const hold = clarify || inform || askedToAccept && !accepted
  const unsafeReply = contradicts(reply) || COLOUR_CHOICE.test(words(reply))
  const replacement = clarify || askedToAccept && !accepted ? fixedColourReply(fixed, language, 'ask', setSize)
    : inform ? fixedColourReply(fixed, language, 'inform', setSize)
      : unsafeReply ? fixedColourReply(fixed, language, accepted ? 'chosen' : 'inform', setSize) : null
  const { other } = splitColourNotes(input.notes)
  const notes = [...other, ...(accepted && !hold ? [`Colour: ${fixed}`] : [])].join(' | ')
  return { accepted, hold, replacement, notes }
}

export function fixedColourReply(colour: string, language: CustomerLanguage | null, mode: 'inform' | 'ask' | 'chosen' = 'inform', setSize: number | null = null): string {
  const lightPurple = words(colour) === 'light purple'
  const pack = setSize && setSize > 1 ? setSize : null
  if (language === 'French') {
    const name = lightPurple ? 'mauve clair' : colour
    if (mode === 'chosen') return `C’est noté pour le ${name}.`
    const availability = pack ? `Les ${pack} pièces du lot sont toutes en ${name}.` : `Ce produit existe uniquement en ${name}.`
    return `${availability}${mode === 'ask' ? ' Est-ce que cela vous convient ?' : ''}`
  }
  if (language === 'Mauritian Kreol') {
    const name = lightPurple ? 'mauve kler' : colour
    if (mode === 'chosen') return `Nou finn not ${name}.`
    const availability = pack ? `Tou le ${pack} pies dan set-la zis an ${name}.` : `Sa prodwi-la disponib zis an ${name}.`
    return `${availability}${mode === 'ask' ? ' Eski sa kouler-la bon pou ou?' : ''}`
  }
  if (mode === 'chosen') return `Noted: ${colour}.`
  const availability = pack ? `All ${pack} pieces in the set come in ${colour} only.` : `This item only comes in ${colour}.`
  return `${availability}${mode === 'ask' ? ' Does that work for you?' : ''}`
}
