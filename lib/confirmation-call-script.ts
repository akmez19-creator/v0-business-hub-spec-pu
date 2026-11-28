import { isBroadCallLocality } from '@/lib/confirmation-location'

export const CALL_LANGUAGES = [
  { value: 'mfe', label: 'Kreol Morisien' },
  { value: 'fr', label: 'Français' },
  { value: 'en', label: 'English' },
] as const
export type CallLanguage = (typeof CALL_LANGUAGES)[number]['value']

type ScriptOrder = {
  customer: string; phone: string; product: string; qty: number; amount: number
  page: string; day: string; locality: string; window: string | null
  hasPin: boolean; hotline: string | null; salesType: string
  offer: { qty: number; extra: number; total: number } | null
}

const REFUSAL_COPY = {
  mfe: {
    refusalTitle: 'Si kliyan-la dir li pa interese',
    clarifyLabel: 'Zis si pa kler: ofer-la ouswa komann-la?',
    clarifyRefusal: 'Zis pou mo bien konpran: ou pa anvi azout enn lot prodwi, ouswa ou nepli anvi gard komann-la?',
    offerDeclinedLabel: 'Li pa anvi ofer anplis-la',
    offerDeclined: 'Wi, pena okenn problem! Nou gard ou komann kouma li ete. Mersi, nou kontign avek ou livrezon kouma prevwar.',
    objectionLabel: 'Konpran rezon-la avan les lavant-la ale',
    objectionQuestion: 'Mo konpran, pena problem. Mo ti pou kontan gete si nou kapav ed ou. Eski ena enn ti keksoz ki pe fer ou ezite avek komann-la?',
    objections: [
      { label: 'Pri / bidze', reply: 'Se montan total-la ki pe poz problem? Si ou anvi, mo kapav verifye si ena enn opsion ki rant dan ou bidze. Mo pou donn ou pri exak avan nou sanz kitsoz.' },
      { label: 'Zour / ler livrezon', reply: 'Se sa zour-la ouswa sa ler-la ki pa aranz ou? Ki zour ouswa lespas ler ti pou pli bon? Mo kapav verifye avek nou lekip avan konfirm li avek ou.' },
      { label: 'Dout lor prodwi / kalite', reply: 'Ki kitsoz presizeman ou ti anvi kone lor prodwi-la? Dir mwa kouma ou anvi servi li; mo kapav verifye bann detay pou nou gete si li adapte pou ou.' },
      { label: 'Li anvi reflesi / li okipe', reply: 'Wi, mo konpran. Eski ena enn detay ki mo kapav eklersi pou ou? Si ou anvi enn ti letan, ki ler ou ti pou kontan nou rapel ou?' },
    ],
    recoveryLabel: 'Apre ki ou finn reponn so kestyon',
    recoveryClose: 'Eski sa reponn ou kestyon? Ou anvi nou gard ou komann, ouswa ou prefer nou verifye sanzman ki nou finn koze-la avan?',
    orderDeclinedLabel: 'Si li konfirme ki li nepli anvi, apre sa repons-la',
    orderDeclined: 'Dakor, pena problem, mo konpran. Mo finn not ki ou nepli anvi komann-la, mo pou fer nou lekip kone. Mersi ki ou finn dir nou. Si ou bizin nou enn lot fwa, nou la. Pas enn bon lazourne!',
    refusalNote: 'Ekout so rezon, reponn kestyon-la, apre demann si li anvi gard komann-la. Pa invent enn rabè, enn garanti ouswa enn ler livrezon. Anrezistre ek verifye okenn sanzman avan ou dir li konfirme. Si so non final, pa insiste ek pa demann enn rezon obligatwar. Enn refi pou ofer anplis-la pa enn anilasion. Si kliyan-la nepli anvi komann-la, anrezistre « Client cancels »; si enn livrer deza ena li, averti dispatch. Pa dir li finn anile avan sistem-la konfirm sa.',
  },
  fr: {
    refusalTitle: 'Si le client n’est pas intéressé',
    clarifyLabel: 'Seulement si nécessaire : l’offre ou la commande ?',
    clarifyRefusal: 'Juste pour bien comprendre : vous ne souhaitez pas ajouter de produit, ou vous ne souhaitez plus recevoir votre commande ?',
    offerDeclinedLabel: 'Il refuse seulement l’offre supplémentaire',
    offerDeclined: 'Bien sûr, aucun souci ! Nous gardons votre commande telle quelle et la livraison reste prévue comme convenu.',
    objectionLabel: 'Comprendre le frein et essayer de conserver la vente',
    objectionQuestion: 'Je comprends, aucun souci. J’aimerais voir si nous pouvons vous aider. Y a-t-il quelque chose qui vous fait hésiter concernant votre commande ?',
    objections: [
      { label: 'Prix / budget', reply: 'Est-ce le montant total qui vous pose problème ? Si vous le souhaitez, je peux vérifier s’il existe une option adaptée à votre budget. Je vous donnerai le prix exact avant toute modification.' },
      { label: 'Jour / horaire de livraison', reply: 'Est-ce le jour ou le créneau qui ne vous convient pas ? Que préféreriez-vous ? Je peux vérifier avec notre équipe avant de vous le confirmer.' },
      { label: 'Doute sur le produit / qualité', reply: 'Quel point souhaitez-vous éclaircir ? Dites-moi comment vous comptez utiliser le produit ; je vérifierai les caractéristiques pour voir s’il répond à votre besoin.' },
      { label: 'Besoin de réfléchir / manque de temps', reply: 'Bien sûr. Y a-t-il un point que je peux éclaircir ? Si vous préférez réfléchir, à quel moment souhaitez-vous que nous vous rappelions ?' },
    ],
    recoveryLabel: 'Après avoir répondu à son objection',
    recoveryClose: 'Est-ce que cela répond à votre question ? Souhaitez-vous conserver votre commande, ou préférez-vous que nous vérifiions d’abord la modification évoquée ?',
    orderDeclinedLabel: 'S’il confirme son refus après cette réponse',
    orderDeclined: 'D’accord, je comprends, aucun souci. Je note votre demande et je la transmets à notre équipe. Merci de nous avoir prévenus. Nous restons à votre disposition si besoin. Bonne journée !',
    refusalNote: 'Écoutez le frein, répondez puis proposez de conserver la commande. N’inventez ni remise, ni garantie, ni créneau. Enregistrez et vérifiez toute modification avant de la confirmer. Si son refus est définitif, n’insistez pas et n’exigez pas de motif. Refuser un supplément n’annule pas la commande. Pour un refus de la commande, enregistrez « Client cancels » ; si elle est déjà confiée au livreur, prévenez dispatch. Ne dites pas qu’elle est annulée avant confirmation du système.',
  },
  en: {
    refusalTitle: 'If the client is not interested',
    clarifyLabel: 'Only if unclear: the extra offer or the order?',
    clarifyRefusal: 'Just so I understand: would you prefer not to add anything, or do you no longer want your order?',
    offerDeclinedLabel: 'Declines only the extra offer',
    offerDeclined: 'Of course, no problem! We’ll keep your original order unchanged and continue with delivery as planned.',
    objectionLabel: 'Understand the concern and try to recover the sale',
    objectionQuestion: 'I understand, no problem. I’d like to see whether we can help. Is there anything making you unsure about your order?',
    objections: [
      { label: 'Price / budget', reply: 'Is the total amount the concern? If you like, I can check whether there is an option within your budget. I’ll confirm the exact price before changing anything.' },
      { label: 'Delivery day / time', reply: 'Is it the delivery day or time window that does not suit you? What would work better? I can check with our team before confirming it.' },
      { label: 'Product / quality doubts', reply: 'What would you like to clarify about the product? Tell me how you want to use it, and I can check the details to see whether it suits your needs.' },
      { label: 'Needs time / busy', reply: 'Of course. Is there anything I can clarify? If you would like some time to think, when would you like us to call back?' },
    ],
    recoveryLabel: 'After addressing the concern',
    recoveryClose: 'Does that answer your question? Would you like to keep your order, or should we first check the change we discussed?',
    orderDeclinedLabel: 'If they still confirm they do not want the order',
    orderDeclined: 'No problem, I understand. I’ve noted your request and will pass it to our team. Thank you for letting us know. We’re here if you need us another time. Have a lovely day!',
    refusalNote: 'Listen to the concern, answer it, then ask whether they want to keep the order. Do not invent discounts, guarantees or delivery windows. Save and verify any change before confirming it. If their refusal is final, do not push or require a reason. Declining an extra offer does not cancel the original order. For an order cancellation, record “Client cancels”; if already assigned to a rider, notify dispatch. Do not say it is cancelled until the system confirms it.',
  },
} as const

const DAYS = ['Dimans', 'Lindi', 'Mardi', 'Merkredi', 'Zedi', 'Vandredi', 'Samdi']
const MONTHS = ['zanvie', 'fevriye', 'mars', 'avril', 'me', 'zin', 'zilye', 'out', 'septam', 'oktob', 'novam', 'desam']

export function callDay(date: string, language: CallLanguage): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  if (!Number.isFinite(parsed.getTime())) return language === 'mfe' ? 'zour ki nou finn dakor' : language === 'fr' ? 'le jour convenu' : 'the agreed day'
  if (language === 'mfe') return `${DAYS[parsed.getUTCDay()]} ${parsed.getUTCDate()} ${MONTHS[parsed.getUTCMonth()]}`
  return parsed.toLocaleDateString(language === 'fr' ? 'fr-FR' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
}

/** Windows arrive as the existing display label, e.g. "9am - 12pm"; keep the saved hours, not a guessed schedule. */
export function callWindow(window: string, language: CallLanguage): string {
  if (language === 'en') return window
  return window.replace(/(\d{1,2})(?::(\d{2}))?(am|pm)/gi, (_, h: string, m: string | undefined, period: string) => {
    const hour = Number(h) % 12 + (period.toLowerCase() === 'pm' ? 12 : 0)
    return `${hour}h${m && m !== '00' ? m : ''}`
  }).replace(/\s*[-–]\s*/, language === 'fr' ? ' et ' : ' ek ')
}

const KEY_PHRASES: Record<CallLanguage, readonly string[]> = {
  mfe: ['landrwa presizeman', 'nom lari-la', 'nimero lakaz', 'repèr', 'Mersi pou ou komann', 'nom ek sirnom', 'pin lokalizasion', 'pin ou lokalizasion', 'WhatsApp', 'kapav ed ou', 'pe fer ou ezite', 'nou gard ou komann kouma li ete', 'montan total', 'pri exak', 'verifye avek nou lekip', 'adapte pou ou', 'rapel ou', 'gard ou komann', 'pena problem'],
  fr: ['quartier', 'nom de la rue', 'numéro de maison', 'repère', 'nom et prénom', 'position exacte', 'WhatsApp', 'vous aider', 'vous fait hésiter', 'commande telle quelle', 'montant total', 'prix exact', 'vérifier avec notre équipe', 'répond à votre besoin', 'rappelions', 'conserver votre commande', 'aucun souci'],
  en: ['exact neighbourhood', 'street name', 'house number', 'landmark', 'first and last name', 'location pin', 'WhatsApp', 'we can help', 'unsure about your order', 'original order unchanged', 'total amount', 'exact price', 'check with our team', 'suits your needs', 'call back', 'keep your order', 'no problem'],
}

export function callScriptHighlights(order: ScriptOrder, agent: string, language: CallLanguage): string[] {
  const money = (amount: number) => `Rs ${amount.toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB')}`
  return [
    ...KEY_PHRASES[language], agent, order.page, order.customer, order.phone,
    `${order.qty} × ${order.product}`, money(order.amount), order.locality,
    callDay(order.day, language), order.window ? callWindow(order.window, language) : '', order.hotline ?? '',
    ...(order.offer ? [money(order.offer.extra), money(order.offer.total)] : []),
  ].filter((value) => value.trim().length > 1)
}

/** Literal matching keeps customer/catalogue text out of markup; splitting never changes the spoken wording. */
export function scriptEmphasis(text: string, phrases: readonly string[]): { text: string; strong: boolean }[] {
  const escaped = [...new Set(phrases.map((phrase) => phrase.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map((phrase) => phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!escaped.length) return [{ text, strong: false }]
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join('|')})(?![\\p{L}\\p{N}])`, 'giu')
  const parts: { text: string; strong: boolean }[] = []
  let cursor = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > cursor) parts.push({ text: text.slice(cursor, match.index), strong: false })
    parts.push({ text: match[0], strong: true })
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), strong: false })
  return parts
}

export function confirmationScript(order: ScriptOrder, agent: string, language: CallLanguage) {
  const needsArea = !order.locality || isBroadCallLocality(order.locality)
  const money = (n: number) => `Rs ${n.toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB')}`
  const day = callDay(order.day, language)
  const window = order.window ? callWindow(order.window, language) : null
  const identity = [order.customer, order.phone].filter(Boolean).join(' / ')
  const item = `${order.qty} × ${order.product}`
  const offer = order.salesType === 'sale' ? order.offer : null

  if (language === 'mfe') return {
    ...REFUSAL_COPY.mfe,
    titles: ['Paz, komann ek pri', 'Ler livrezon ek ladres', 'Propoz enn ofer', 'WhatsApp pou bann sanzman'],
    intro: `Bonzour${order.customer ? ` ${order.customer}` : ''}, mo ${agent} depi paz ${order.page || '[konfirm nom paz-la]'}. Mersi pou ou komann! Mo pe zis apel pou verifye de-trwa detay avek ou, pou ki livrezon-la pas bien. Ou finn pran ${item}, pou enn total ${money(order.amount)}${order.phone ? `, avek nimero ${order.phone}` : ''}. Nou bon koumsa?`,
    receipt: 'Parfe, mersi! Ki nom ek sirnom ou ti pou kontan nou met lor ou resi?',
    receiptLabel: 'Nom ek sirnom lor resi',
    locationQuestion: `${needsArea ? `Ou dan ki kartie ouswa landrwa presizeman${order.locality ? ` dan ${order.locality}` : ''}? ` : `Livrezon-la pou fer dan ${order.locality}, wi? `}Ki nom lari-la, nimero lakaz ouswa enn repèr pre kot ou?`,
    locationPending: 'Konfirm lokalite ek ladres exak-la avan donn enn lespas ler pou livrezon.',
    delivery: window
      ? `Pou ou livrezon, nou pe prevwar ${day}, dan ${order.locality}, ant ${window}. Livrer-la pou apel ou avan li vini. Eski sa lespas ler-la aranz ou?`
      : `Pou ou livrezon, nou pe prevwar ${day}, dan ${order.locality}. Pou ler-la, nou pankor kapav donn ou enn lespas presi, me livrer-la pou apel ou avan li vini.`,
    noWindow: 'Storekeeper-la bizin anrezistre lespas ler-la avan ou kapav donn li kliyan-la. Pa promet enn ler.',
    pin: order.hasPin ? 'Mersi, nou deza ena ou pin lokalizasion. Nou livre la mem, wi?' : 'Pou ki livrer-la trouv ou pli fasil, ou kapav avoy nou enn pin ou lokalizasion lor WhatsApp, silvouple?',
    pinLabel: 'Finn demann pin lokalizasion',
    offer: offer ? `Avan nou fini, zis pou fer ou kone: si ou anvi pran ${offer.qty} olye ${order.qty}, total-la pou ${money(offer.total)}, savedir ${money(offer.extra)} anplis. Eski ou anvi azout li? Sinon, nou gard ou komann kouma li ete, pena problem.` : 'Si ou anvi azout enn lot keksoz, ou kapav dir mwa; mo ava verifye pri ek disponiblite pou ou. Sinon, nou gard ou komann kouma li ete, pena problem.',
    offerLabel: 'Finn propoz enn ofer',
    offerNote: 'Ki kliyan-la finn reponn? Konfirm pri ek sanzman komann-la avan promet.',
    hotline: order.hotline ? `Si ou bizin sanz enn detay ouswa ou ena enn kestyon, avoy nou enn ti mesaz lor WhatsApp ${order.hotline}. Nou la pou ed ou, ek nou pou konfirm okenn sanzman avek ou. Mersi ankor pou ou komann, pas enn bon lazourne!` : 'Si ou ena enn kestyon ouswa enn detay pou sanze, avoy nou enn ti mesaz lor paz kot ou finn pas komann-la. Nou la pou ed ou. Mersi ankor, pas enn bon lazourne!',
    hotlineLabel: 'Finn donn kontak pou bann sanzman',
    typeWarning: order.salesType !== 'sale' ? 'Sa komann-la marke kouma enn esanz / trade-in. Verifye ki prodwi pe retourne ek ki montan pou peye; pa sipoze li enn nouvo lavant.' : null,
  }
  if (language === 'fr') return {
    ...REFUSAL_COPY.fr,
    titles: ['Page, commande et prix', 'Créneau et adresse exacte', 'Proposer une offre', 'WhatsApp pour les modifications'],
    intro: `Bonjour, je suis ${agent}, de la page ${order.page || '[confirmer le nom de la page]'}. Nous avons une commande au nom ou au numéro ${identity || '[confirmer le nom ou le numéro]'}, pour ${item}, au total de ${money(order.amount)}. Est-ce exact ?`,
    receipt: 'Si oui : pourriez-vous me donner votre nom et prénom pour le reçu ?',
    receiptLabel: 'Nom et prénom sur le reçu',
    locationQuestion: `${needsArea ? `Dans quel quartier ou quelle localité faut-il livrer${order.locality ? ` à ${order.locality}` : ''} ? ` : `La livraison est bien à ${order.locality} ? `}Quel est le nom de la rue, le numéro de maison ou un repère proche ?`,
    locationPending: 'Confirmez la localité et l’adresse exacte avant de communiquer un créneau.',
    delivery: window ? `La livraison est prévue ${day}, à ${order.locality}, entre ${window}. Il s’agit d’un créneau de 3 heures, pas d’une heure exacte.` : `La livraison est prévue ${day}, à ${order.locality}. Le créneau n’est pas encore validé pour votre localité. Le livreur vous appellera avant son passage.`,
    noWindow: 'Le magasinier doit enregistrer le créneau avant que vous puissiez le communiquer. Ne promettez pas une heure.',
    pin: order.hasPin ? 'Nous avons déjà votre position. Est-ce bien à cet endroit que nous devons livrer ?' : 'Pourriez-vous nous envoyer votre position exacte sur WhatsApp pour aider le livreur à vous trouver ?',
    pinLabel: 'Position demandée',
    offer: offer ? `Souhaitez-vous prendre ${offer.qty} au lieu de ${order.qty}, pour un total de ${money(offer.total)}, soit ${money(offer.extra)} de plus ? Nous devons d’abord confirmer la modification de la commande.` : 'Souhaitez-vous découvrir nos offres disponibles ?',
    offerLabel: 'Offre proposée',
    offerNote: 'Réponse du client ? Confirmez le prix et la modification avant de promettre.',
    hotline: order.hotline ? `Pour un changement d’adresse, de jour ou de produit, écrivez-nous sur WhatsApp au ${order.hotline}. Notre équipe vous confirmera la modification.` : 'Pour une modification, contactez-nous sur la page où vous avez commandé. Notre équipe vous la confirmera.',
    hotlineLabel: 'Contact pour les modifications communiqué',
    typeWarning: order.salesType !== 'sale' ? 'Commande marquée échange / reprise : vérifiez le produit à récupérer et le montant à payer. Ne la traitez pas automatiquement comme une nouvelle vente.' : null,
  }
  return {
    ...REFUSAL_COPY.en,
    titles: ['Page, order and price', 'Delivery window and exact place', 'Make an offer', 'WhatsApp for changes'],
    intro: `Good day, this is ${agent} calling from ${order.page || '[confirm the page name]'}. We have an order under the name or number ${identity || '[confirm name or number]'} for ${item}, totalling ${money(order.amount)}. Is that correct?`,
    receipt: 'If yes: may I have your first and last name for the receipt?',
    receiptLabel: 'Full name on the receipt',
    locationQuestion: `${needsArea ? (order.locality ? `Which part of ${order.locality} should we deliver to? ` : 'Which locality should we deliver to? ') : `Is ${order.locality} the correct locality for delivery? `}What is the street name, house number or a nearby landmark?`,
    locationPending: 'Confirm the locality and exact address before quoting a delivery window.',
    delivery: window ? `Delivery is planned for ${day}, in ${order.locality}, between ${window}. This is a 3-hour window, not an exact arrival time.` : `Delivery is planned for ${day}, in ${order.locality}. The time window has not been approved yet. The rider will call before coming.`,
    noWindow: 'The storekeeper must save the time window before you quote it. Do not promise an hour.',
    pin: order.hasPin ? 'We already have your location pin. Is that still the correct delivery address?' : 'Could you send your exact location pin on WhatsApp so the rider can find you?',
    pinLabel: 'Location pin requested',
    offer: offer ? `Would you like ${offer.qty} instead of ${order.qty} for ${money(offer.total)}, just ${money(offer.extra)} more? We need to confirm the order change first.` : 'Would you like to hear about our available offers?',
    offerLabel: 'Offer made',
    offerNote: 'What did the client say? Confirm the price and order change before promising.',
    hotline: order.hotline ? `For a change of address, day or item, WhatsApp us on ${order.hotline}. Our team will confirm the change with you.` : 'For changes, contact the page you ordered from. Our team will confirm the change with you.',
    hotlineLabel: 'Contact for changes given',
    typeWarning: order.salesType !== 'sale' ? 'Marked as exchange / trade-in: check the item coming back and the amount due. Do not assume this is a new sale.' : null,
  }
}
