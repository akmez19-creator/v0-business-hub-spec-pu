import type {Turn} from './store'
import {writtenApplication} from './written-application'

export type ApplicationEvent={
  app:string,channel:string,id:string,direction:string,body:string|null,created_at:Date,
  originalType:string,hasFile:boolean,formEdit:string|null,editTarget:string|null,
  presentationTarget?:string|null,removalTarget:string|null,attachmentOnly:boolean,displayFile:boolean
}

// Presentation metadata only. Never rewrite the applicant's stored turn or
// allow an edit, removal or reaction to become a file or booking consent.
export function describeEvents(turns:Turn[],events:ApplicationEvent[]) {
  const byId=new Map(turns.filter(t=>!t.restricted).map(t=>[t.inbound_id,t]))
  const seen=new Map<string,Turn>()
  for (const e of events) {
    const t=byId.get(e.id)
    if (!t || e.direction!=='in' || +e.created_at!==+t.received) continue
    if (e.originalType==='edit') {
      const target=e.editTarget || e.presentationTarget
      const original=target && seen.get(target)
      const text=original && original.received<t.received && !original.displayEvent &&
        e.formEdit && e.formEdit.trim() ? e.formEdit : null
      if (text && original) original.displayEvent={text:'Earlier version · edited'}
      t.displayEvent={kind:'edit',text:text||'Edited message unavailable'}
    } else if (e.originalType==='reaction') {
      t.displayEvent={kind:'reaction',text:'Reaction'}
    } else if (e.originalType==='revoke') {
      t.displayEvent={kind:'removed',text:'Message removed'}
      const original=e.removalTarget && seen.get(e.removalTarget)
      if (original) original.displayEvent={kind:'removed',text:'Message removed'}
    } else if (e.displayFile) {
      const hide=e.attachmentOnly || e.originalType==='document' || !e.body?.trim()
      t.displayEvent={kind:'file',text:hide?'[Attachment]':t.body,available:e.hasFile}
    } else if (t.body==='[Attachment]') {
      t.displayEvent={text:'Message content unavailable'}
    }
    seen.set(e.id,t)
  }
}

// Older answers must never replace a more recent reply or a removal.
// This summary affects only the applicant card, even after the window closes.
export function writtenSummary(turns:Turn[]) {
  for (const t of turns) {
    if (t.restricted || t.resolved) break
    const event=t.displayEvent
    if (event?.kind==='file' && event.text==='[Attachment]') continue
    if (event && event.kind!=='edit') break
    const text=event?.text??t.body
    if (text.length<25 || !text.includes(':')) break
    const facts=writtenApplication(text)
    if (facts) return {writtenApplication:facts}
    break
  }
  return {}
}
