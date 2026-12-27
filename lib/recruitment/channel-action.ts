import type { Control, RecordRow, Turn } from './store'
import type { Slot } from './contract'
import { canReadChannel, readerPrompt } from './channel-reader'
import { editQuestion } from './channel-edit'
import { attachmentHold, CHANNEL_REVIEW, CHECKED, maxWait } from './pending'
import { priorStop } from './protected-input'

// A channel check can only answer or clarify. It cannot change the applicant,
// confirm attendance or resolve a protected message. Rebuild it under lock.
export function channelAction(a:RecordRow,turns:Turn[],c:Control,diary:Slot[],worker=false) {
  const t=turns[0], now=Date.now()
  if (!t || a.stage!=='new' || a.slot_id || a.owner_id || a.owner_name || a.details || !a.contact ||
      (a.channel!=='whatsapp' && a.channel!=='messenger') || c.settings.mode!=='automatic' ||
      c.settings.intake!=='open' || !c.settings.collect || t.verifiedLicenceQuote ||
      (worker ? t.reason!==CHANNEL_REVIEW : !!t.reason && t.reason!==CHECKED && t.reason!==attachmentHold) ||
      (t.storedReason && t.storedReason!==t.reason) || !(+t.received<=now && now-+t.received<maxWait)) return null
  const proof=t.channelProof ?? (t.recentExchange ? 'plain' : undefined)
  if (!proof || (t.reason===attachmentHold && proof==='plain' && !t.correctedAnswer)) return null
  const index=turns.findIndex(x=>x.status==='sent')
  const count=index<0 ? turns.length : index
  if (count<1 || count>5 || turns.some((x,i)=>x.team || x.restricted || x.resolved || x.unsafeHistory ||
      x.reviewProof==='failed' || priorStop(x.body) ||
      (i>0 && x.reason && !(i<count && proof==='quoted' && x.reason===attachmentHold)) ||
      (i<count && (x.received<=c.mode_since || x.status || x.claimed || x.reply || x.outbound_id || x.sent_at)) ||
      (x.status && (x.status!=='sent' || !x.claimed || !x.sent_at || !x.reply || !x.outbound_id)))) return null
  const history=turns.map((x,i)=>i<count ? {...x,reason:null} : x)
  history[0].channelProof=proof
  if (proof==='attachment') {
    const prompt=turns[index]?.reply
    if (a.channel!=='whatsapp' || t.body!=='[Attachment]' || !prompt || !readerPrompt(prompt) ||
        !prompt.endsWith('?') || turns.some(x=>x.acknowledged || /interview|entretien/i.test(x.reply??''))) return null
    const draft=/^(?:Merci|Vous)/.test(prompt) ?
      'Merci pour votre message. Pouvez-vous écrire votre réponse à la question sur votre candidature ici ? Merci de ne pas envoyer de pièce d’identité dans ce chat.' :
      /^(?:Mersi|Ou kapav)/.test(prompt) ?
      'Mersi pou ou mesaz. Ou kapav ekrir ou repons pou kestyon lor ou aplikasyon isi? Pa avoy dokiman idantite dan chat.' :
      'Thanks for your message. Could you type your answer to the rider application question here? Please don’t send identity documents in chat.'
    return turns.some(x=>x.reply===draft) ? null : {kind:'clarify' as const,history,draft}
  }
  // Keep both original rows for the channel comparison. The reader sees
  // one corrected answer. Neither the original nor the edit is overwritten.
  if (t.correctedAnswer) {
    if (a.channel!=='whatsapp' || count!==2 || t.body!=='[Attachment]' || t.channelProof!=='plain' ||
        (t.reason!==attachmentHold && t.reason!==CHANNEL_REVIEW)) return null
    const draft=editQuestion(history)
    if (!draft || turns.some(x=>x.reply===draft)) return null
    if (draft!=='reader') return {kind:'clarify' as const,history,draft}
  }
  const input=t.correctedAnswer ? [{...history[0],body:t.correctedAnswer},...history.slice(2)] : history
  if (!canReadChannel(input,c.settings,diary)) return null
  return {kind:'reader' as const,history,input}
}
