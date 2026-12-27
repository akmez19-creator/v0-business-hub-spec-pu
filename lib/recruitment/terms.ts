// Only called after recruitment ownership has been established. Full questions
// and punctuated topic prompts are separate so a fragment cannot supply a fact.
type Rule = [question: RegExp, topic: RegExp, reply: string]
// Keep matching historical messages, but never send a legacy referral.
const knownReplies = new Set<string>()
function wording(current: string, legacy: string) {
  knownReplies.add(current)
  knownReplies.add(legacy)
  return current
}
const en = (topic: string) => wording(`I don’t have confirmed details about ${topic} yet.`,
  `Thanks for asking about ${topic}. Our recruitment team needs to confirm this with you.`)
const fr = (topic: string) => wording(`Je n’ai pas encore d’information confirmée sur ${topic}.`,
  `Merci pour votre question sur ${topic}. Notre équipe de recrutement doit vous confirmer ce point.`)
const mu = (topic: string) => wording(`Mo pena detay konfirme lor ${topic} pou lemoman.`,
  `Mersi pou ou kestyon lor ${topic}. Nou lekip rekritman bizin konfirm sa avek ou.`)

const rules: Rule[] = [
  [/^(?:hi |hello )?working hours (?:pls|plz|please)$|^(?:what|which) shifts (?:are available|do you offer)$/, /^shift hours$/, en('working hours')],
  [/^(?:(?:and|n) )?(?:fuel|petrol|diesel) is it (?:paid|covered|provided|included)$/, /^petrol allowance$/, en('fuel')],
  [/^(?:may i ask )?what(?: is| s) the difference between full time and part time(?: work)?$/, /^shift options$/, en('the available shifts')],
  [/^(?:concerning|concernig|what about) (?:the )?(?:fuel|petrol|diesel)$/, /^fuel costs$/, en('fuel')],
  [/^(?:where (?:do i|should i|to) pick up (?:the )?(?:goods|parcels)|where is the pickup point)$/, /^pickup point$/, en('the pickup point')],
  [/^(?:at what time (?:to do|do we start) deliver(?:y|ies)|what are the working hours (?:please|plz|pls))$/, /^shift times$/, en('working hours')],
  [/^(?:what|wat) about the average (?:of )?deliveries per (?:day|week|day or week)$|^(?:what|wat) about the average of delivery per day or week$|^how many (?:deliveries|parcels) per (?:day|week)$|^how (?:much delivery|many deliveries) will you give(?: me)? per day$/, /^daily delivery volume$/, en('delivery volume')],
  [/^when can i start(?: please| plz| pls)?$/, /^starting date$/, en('the start date')],
  [/^(?:who pays for|who covers|do you (?:provide|cover|pay for)) (?:the )?(?:fuel|petrol|diesel)(?: costs?)?$|^is (?:the )?(?:fuel|petrol|diesel) (?:included|covered|provided|reimbursed)$/, /^(?:fuel|petrol|diesel)(?: allowance| costs?)?$/, en('fuel')],
  [/^what (?:are (?:the|your) (?:work|working) hours|time (?:does work|do we) (?:start|finish))$|^are there shifts$/, /^(?:work|working) hours$|^shifts$/, en('working hours')],
  [/^(?:what|which) (?:areas?|regions?|zones?) (?:will|would|do) (?:i|we) (?:cover|work in)$|^where (?:will|would|do) (?:i|we) work$/, /^(?:work|working) (?:areas?|regions?|zones?)$/, en('work areas')],
  [/^what is the (?:fixed )?(?:basic )?monthly (?:pay|salary)(?: without a (?:vehicle|car))?$|^how much (?:do you pay |do i get )?per month$/, /^monthly (?:pay|salary)$/, en('monthly pay')],
  [/^is (?:there (?:any )?training|training (?:provided|paid|required|available))$|^do you (?:provide|offer) training$/, /^training$/, en('training')],
  [/^is (?:there (?:any )?overtime|overtime (?:paid|required|available|compulsory))$|^do you pay (?:for )?overtime$/, /^overtime(?: pay)?$/, en('overtime')],

  [/^qui (?:paie|paye) (?:l essence|le carburant)$|^(?:est ce que )?(?:l essence|le carburant) est (?:il |elle )?(?:prise? en charge|incluse?|remboursee?)$/, /^(?:essence|carburant|frais de carburant)$/, fr('les frais de carburant')],
  [/^quels sont les horaires(?: de travail)?$|^a quelle heure (?:commence|termine) le travail$/, /^horaires(?: de travail)?$/, fr('les horaires de travail')],
  [/^dans quelle (?:zone|region) (?:vais je|dois je|on va|je vais) travailler$|^quelles sont les (?:zones|regions) de travail$/, /^(?:zone|region)s? de travail$/, fr('les zones de travail')],
  [/^quel est le salaire (?:mensuel|par mois)$|^combien par mois$/, /^salaire (?:mensuel|par mois)$/, fr('le salaire mensuel')],
  [/^(?:est ce qu il y a|y a t il) une formation$|^(?:une|la) formation est (?:elle )?(?:prevue|offerte|payee|obligatoire)$/, /^formation$/, fr('la formation')],
  [/^(?:est ce que )?les heures (?:supplementaires|sup) sont (?:elles )?(?:payees|obligatoires)$|^y a t il des heures supplementaires$/, /^heures (?:supplementaires|sup)$/, fr('les heures supplémentaires')],

  [/^(?:kisannla|kisanna|kisane|kisanla|ki sanla|kisannle) (?:pou )?(?:pey|paye) (?:lesans|lessence|l essence|petrol|diesel)$|^(?:eski )?zot (?:pou )?(?:pey|paye|donn) (?:lesans|petrol|diesel)$/, /^lesans$/, mu('lesans')],
  [/^ki ler (?:(?:nou |mo )?(?:pou )?(?:koumans |komanse |fini )?travay|travay (?:koumanse|komanse|fini))$|^ki (?:ene )?ler travay la$/, /^ler travay$/, mu('ler travay')],
  [/^(?:dan )?ki (?:landrwa|landroit|zone|zon|rezion|region|plas) (?:mo |nou )?(?:pou )?travay$|^kot (?:mo|nou) (?:pou )?travay$/, /^(?:zon|landrwa) travay$/, mu('landrwa travay')],
  [/^(?:konbien|kombien|komie|komien) (?:saler |salaire )?(?:par|pa) (?:mwa|mois)$|^ki saler par mwa$/, /^saler par mwa$/, mu('saler par mwa')],
  [/^(?:eski )?(?:ena|zot (?:donn|fer)) (?:enn? )?(?:formasion|formasyon|formation|training)$/, /^(?:formasion|formasyon)$/, mu('formasion')],
  [/^(?:eski )?(?:ena|zot (?:pou )?(?:pey|paye)) overtime$|^eski overtime peye$/, /^ler siplemanter$/, mu('overtime')],
]

export function termsAcknowledgement(text: string): string | null {
  if (!text || text.length > 120 || /[\r\n]/.test(text)) return null
  const input = text.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  if (!/^[a-z]+(?:[ '\u2019-]+[a-z]+)* *\??$/.test(input)) return null
  const question = input.replace(/ *\?$/, '').replace(/[ '\u2019-]+/g, ' ')
  for (const [full, topic, response] of rules) {
    if (full.test(question) || (input.endsWith('?') && topic.test(question))) return response
  }
  return null
}

export function isTermsAcknowledgement(text: string | null | undefined): boolean {
  return knownReplies.has(text?.trim().split(/\r?\n/,1)[0] ?? '')
}
