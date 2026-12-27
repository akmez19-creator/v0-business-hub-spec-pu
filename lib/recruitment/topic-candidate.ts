import { classifyRecruitment, isRecruitmentApplyPrompt } from './routing'

// Require both a first-person request for work and a rider role. Only allow
// spelling variants in those words, never fuzzy-match the rest of the chat.
const role = '(?:(?:delivery |delivry )?(?:rider|ridder|riider|driver|drver|drvier|drivr)|(?:chauffeur )?(?:livreur|livreuse|livruer)|chauffeur|sofer)'
const english = new RegExp('^(?:' +
  '(?:can i|could i|may i|how (?:can|do|could) i|i (?:want|wnt|would like|d like|wish) to|i wanna) ' +
    '(?:(?:apply|aply|appyl) (?:to (?:be|become)|as|for the position of)|' +
    '(?:work|wrk) (?:(?:with|for) (?:you|u) )?as|join (?:you|your team|the team) as|become)|' +
  '(?:i am|im|i m) (?:interested|intrested) in (?:working|applying) as' +
  ') (?:a |your |the )?' + role + '(?: (?:full|part) time)?$')

const french = new RegExp('^(?:je (?:veux|voudrais|souhaite)|j aimerais|puis je|pourrais je|comment puis je) ' +
  '(?:travailler|travailer|travaille) (?:(?:chez|pour|avec) vous )?(?:comme|en tant que) ' + role + '$')

const kreol = new RegExp('^mo (?:kapav|kapave|envie|anvi|le|oule|ti anvi|ti pou kontan) ' +
  '(?:(?:travay|travaille|travail|travaye) (?:(?:avek|ek|avec|pou) zot )?(?:kouma|comme|kom)|' +
    '(?:aplike|aplik|apply) (?:kouma|comme|kom|as)|vinn?) ' +
  '(?:enn? |ene |zot )?' + role + '(?: (?:avek|ek|pou) zot)?$')

export function topicCandidate(text: string): boolean {
  if (!text || text.length > 160) return false
  const plain = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  if (!/^[a-z .,?!'’\-]+$/.test(plain)) return false
  const request = plain.replace(/[ .,?!'’\-]+/g, ' ').trim()
    .replace(/^(?:hello|hi|hey|good morning|good afternoon|bonjour|bonsoir|bonzur|bonzour) /, '')
    .replace(/^(?:please|pls|plz|svp) /, '')
    .replace(/ (?:please|pls|plz|svp|merci|mersi|thanks|thank you)$/, '')
  if (!english.test(request) && !french.test(request) && !kreol.test(request)) return false
  return !isRecruitmentApplyPrompt(text) &&
    classifyRecruitment({ text, recentJob: false }) === 'other' &&
    classifyRecruitment({ text, recentJob: true }) === 'job'
}
