// Only an explicit enquiry about hiring qualifies on its own. A plain
// preference ("part time"), a delivery day or a shift is not a job request.
export function isWorkApplicationQuestion(text:string):boolean {
  if (!text || text.length>140 || !/^[a-z ,.!?-]+$/i.test(text)) return false
  const s=text.trim().toLowerCase().replace(/[ ,.!?-]+/g,' ').trim()
    .replace(/^(?:hi|hello|good morning|good afternoon|please) /,'')
    .replace(/ (?:please|pls|plz|thanks|thank you)$/,'')
    .replace(/\b(part|full) ?time\b/,'$1 time')
  const request=s.replace(/ (?:on |at |for )?(?:the )?weekends?(?: if (?:po|possible))?$/,'')
  return /^(?:do (?:u|you) hire|are (?:u|you) hiring)(?: for)? (?:part|full) time(?: (?:delivery )?(?:riders?|drivers?))?$/.test(request) ||
    /^(?:any|is there (?:a|any)|are there any|do (?:u|you) have (?:a|any)) (?:part|full) time (?:rider )?(?:jobs?|positions?|vacanc(?:y|ies)|work)(?: available)?$/.test(request) ||
    /^(?:is (?:a )?)?(?:part|full) time (?:rider )?(?:job|position|work) (?:available|possible)$/.test(request) ||
    (request!==s && /^(?:part|full) time (?:rider )?(?:job|position|work)$/.test(request))
}

const days='Which days suit you? For weekends, would you prefer Saturday, Sunday or both?'
const times='Would you prefer mornings (08:00–12:00) or afternoons?'
export const workApplicationPrompt='We accept applications for both part-time and full-time rider work. We can’t promise specific shifts. '+days+' '+times

// Asking if full-time applications are open isn't a decision to apply.
// Continue with the next missing intake field, without asking for shifts.
export function workEnquiryReply(text:string,next:string|undefined) {
  if (!isWorkApplicationQuestion(text)) return null
  if (!/\bfull[ ,.!?-]*time\b/i.test(text)) return workApplicationPrompt
  return 'Yes, we accept applications for full-time and part-time rider work.'+(next?' '+next:'')
}

// Ask only for the other half of the preference, then resume intake.
// No day, time or "yes" here can confirm a shift or an interview.
export function workPreferenceReply(text:string,previous:string,next:string|undefined) {
  if (![workApplicationPrompt,days,times].includes(previous) || text.length>85 ||
      !/^[a-z ,.!&\r\n-]+$/i.test(text) || text.trim().split(/\r?\n/).length>3) return null
  const s=text.trim().toLowerCase().replace(/&/g,' and ').replace(/[ ,.!\r\n-]+/g,' ').trim()
    .replace(/\bsat\b/g,'saturday').replace(/\bsun\b/g,'sunday')
    .replace(/^saturday sunday\b/,'saturday and sunday')
    .replace(/ (?:please|pls|thanks)$/,'')
  const match=/^(?:(weekdays?|weekends?|saturdays?(?: and sundays?)?|sundays?|both days)(?: |$))?(mornings?|afternoons?)?$/.exec(s)
  if (!match || !s) return null
  if (!match[1] && previous!==times) return previous===days ? null : days
  if (!match[2] && previous!==days) return previous===times ? null : times
  return 'Thanks for sharing your availability. '+(next ?? 'These are preferences only. No shift has been confirmed.')
}

// Only fill the missing half of an already verified exchange. A new
// day and time together could contradict the earlier preference.
export function completesWorkPreference(first:string,question:string,answer:string) {
  const other=question===days ? times : question===times ? days : null
  return !!other && workPreferenceReply(first,workApplicationPrompt,undefined)===question &&
    workPreferenceReply(answer,workApplicationPrompt,undefined)===other
}
