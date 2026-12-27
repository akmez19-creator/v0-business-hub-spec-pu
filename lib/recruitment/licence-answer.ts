// Shared by the intake history and the sender. A licence answer cannot
// specify an interview decision, a home, or ownership of either vehicle.
export const formLicencePrompt='Thanks for your application. Is your driving licence currently valid?'
export const licencePrompt='Thanks for the details. Do you have a valid driving licence?'
export const licenceAndWork=licencePrompt+' Are you looking for full-time or part-time work?'

export function licenceAnswer(prompt:string,body:string) {
  const s=body.trim().normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  if (!/^[a-z .,!?\r\n-]+$/.test(s)) return null
  const words=s.replace(/[\s,.!-]+/g,' ').trim()
  if (prompt===formLicencePrompt && /^(?:yes|oui|wi)(?: i do)?$/.test(words)) return 'form'
  if (prompt===licencePrompt && /^yes (?:i )?already mentioned(?: it| that)?$/.test(words)) return 'repeat'
  if (prompt!==licenceAndWork) return null
  // Questions about the two patterns do not specify a preference.
  if (/^yes (?:a )?valid (?:driving )?licen[cs]e what (?:are you proposing|do you offer)\?* (?:for )?full ?time or part ?time\?*$/.test(words))
    return 'question'
  if (s.includes('?')) return null
  const paired=/^(?:yes (?:a )?valid (?:driving )?licen[cs]e|yes [il] have both (?:private(?:ly)? )?car and motorcycle driving licen[cs]es?) (?:and )?(?:i (?:want|prefer) (?:a )?)?(full|part) ?time(?: job| work)?$/.exec(words)
  return paired?.[1]==='full' ? 'full' : paired?.[1]==='part' ? 'part' : null
}
