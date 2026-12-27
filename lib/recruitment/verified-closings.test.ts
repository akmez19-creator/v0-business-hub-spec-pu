import { expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import { recentTurns } from './store'
import { applicationReceipt } from './application'
import type { Settings, Slot } from './contract'
import { acceptedWindow, invitation, languages } from './invitations'
import { CHECKED, FOLLOWUP, RECHECK, WAITING } from './pending'
import type { RecordRow, Turn } from './store'
import { verifiedClosing } from './verified-closings'
import { withWorkRegionPrompt, workRegions } from './work-regions'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))

const a:RecordRow={id:'app',contact:'test',channel:'whatsapp',business:'MBM',stage:'new',slot_id:null,
  name:'Example',owner_id:null,owner_name:null,details:'',updated_at:new Date()}
const settings:Settings={mode:'automatic',intake:'open',collect:true,faq:true,invite:false,rate:75,location:'Test office · https://example.test/maps?q=office',adIds:[]}
const slot:Slot={id:'a',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',capacity:1,booked:1,autoInvite:true,paused:false}
const later:Slot={...slot,id:'b',start:'2099-12-29T06:00:00Z',end:'2099-12-29T08:00:00Z'}
const booked:RecordRow={...a,stage:'scheduled',slot_id:slot.id}
const receipt=applicationReceipt(true,'en',slot,settings.location)
const confirmed=acceptedWindow('YES',receipt,[slot],settings.location)!.reply
const noDate='Thanks for letting me know you’re available after 10 January. No interview is booked. I don’t have a confirmed date for then yet. You can check back here for the next opening.'
const noSlot='Je comprends que vous souhaitez obtenir votre certificat de moralité avant l’entretien. Je n’ai pas encore de créneau confirmé pour janvier. Aucun rendez-vous n’a été réservé. Vous pouvez revenir dans cette conversation pour vérifier les prochaines dates.'
const noException='Thanks for letting me know. We don’t have a confirmed interview on 31 December at the moment. The invitation asks you to bring your Certificate of Character, and I can’t confirm an exception. No appointment has been booked. You can check back here for a later date.'
const role='You’re welcome to attend your confirmed interview. The recruitment team can discuss the rider role and any questions about the requirements with you there.'
const ago=(seconds:number)=>new Date(Date.now()-1000*seconds)
function thread(reply:string,...bodies:string[]):Turn[] {
  const messages=bodies.map((body,i):Turn=>({inbound_id:'reply-'+i,body,received:ago(10-i),status:null,
    restricted:false,resolved:false,reason:null,claimed:null,sent_at:null,reply:null,outbound_id:null,acknowledged:true})).reverse()
  messages[0].recentExchange=true
  messages.push({inbound_id:'request',body:'Rider application',received:ago(30),status:'sent',restricted:false,
    resolved:false,reason:null,claimed:ago(25),sent_at:ago(20),outbound_id:'answer',reply,acknowledged:true})
  return messages
}

const deferRegion='I will answer this question in the interview thank you.'
const flexibleRegion='Yes if there’s other region also it’s not a problem'
const confirmationWithArea=withWorkRegionPrompt(confirmed)
const regionReply='Thanks. I’ve noted your preferred work areas – Centre. This is a preference only.'
function afterRegion(text:string):Turn[] {
  const [last,prior]=thread(regionReply,text)
  return [last,{...prior,body:'Centre plz'},{...prior,body:'Yes',received:ago(60),claimed:ago(55),
    sent_at:ago(50),inbound_id:'accepted',outbound_id:'confirmed',reply:confirmationWithArea}]
}

it.each(['Yes', flexibleRegion, flexibleRegion.replace('’',"'")])('recognises a courtesy to the exact existing preference without changing it · %s',text=>{
  const turns=afterRegion(text)
  const before=JSON.stringify({turns,booked,slot})
  expect(verifiedClosing(booked,turns,[{...slot,paused:true}],settings)).toBe(true)
  expect(workRegions(turns)).toEqual(['Centre'])
  expect(verifiedClosing(a,turns,[slot],settings)).toBe(false)
  expect(verifiedClosing(booked,thread(confirmationWithArea,text),[slot],settings)).toBe(false)
  expect(verifiedClosing(booked,thread(regionReply,text),[slot],settings)).toBe(false)
  expect(JSON.stringify({turns,booked,slot})).toBe(before)
})
it('only recognises deferring the optional question on the tracked confirmation',()=>{
  const turns=thread(confirmationWithArea,deferRegion)
  expect(verifiedClosing(booked,turns,[slot],settings)).toBe(true)
  expect(workRegions(turns)).toEqual([])
  for(const other of [confirmed,receipt,role,regionReply,confirmationWithArea+' Can you confirm?'])
    expect(verifiedClosing(booked,thread(other,deferRegion),[slot],settings)).toBe(false)
  expect(verifiedClosing(booked,thread(confirmationWithArea,deferRegion+' When?'),[slot],settings)).toBe(false)
})
it('retains substantive replies, other regions and unanswered questions',()=>{
  for (const text of ['Yes?', 'Yes, North', 'Yes and I need to change my visit', 'Other region please',
      flexibleRegion+' What about fuel?', 'Stop', 'Yes, but what are the hours?', 'Yes if I can',deferRegion]) {
    expect(verifiedClosing(booked,afterRegion(text),[slot],settings)).toBe(false)
  }
  const [last,area,source]=afterRegion('Yes')
  const check=(turns:Turn[])=>verifiedClosing(booked,turns,[slot],settings)
  expect(check([last,{...area,body:'South'},source])).toBe(false)
  expect(check([last,{...area,reply:regionReply+' When?'},source])).toBe(false)
  expect(check([last,area,source,{...last,received:ago(80),body:'What time?',inbound_id:'older'}])).toBe(false)
  expect(check([{...last,body:'Yes'}, {...last,body:'Can I start later?',received:ago(14)},area,source])).toBe(false)
})
it('requires the actual booking, unbroken sender history and the verified channel exchange',()=>{
  const turns=afterRegion(flexibleRegion),[last,area,source]=turns
  for(const a1 of [{...booked,owner_id:'taken'},{...booked,owner_name:'Agent'},{...booked,details:'staff'},
    {...booked,slot_id:null},{...booked,slot_id:later.id}]) expect(verifiedClosing(a1,turns,[slot],settings)).toBe(false)
  expect(verifiedClosing(booked,turns,[{...later,id:slot.id}],settings)).toBe(false)
  expect(verifiedClosing(booked,turns,[slot],{...settings,location:'Other'})).toBe(false)
  for (const patch of [{status:'failed' as const},{status:'unknown' as const},{sent_at:null},{claimed:null},{restricted:true},
    {received:source.sent_at!},{reply:receipt},{reply:confirmed},{reason:CHECKED},{unsafeHistory:true},{sent_at:area.received}])
    expect(verifiedClosing(booked,[last,area,{...source,...patch}],[slot],settings)).toBe(false)
  for (const patch of [{recentExchange:false},{reason:WAITING},{reviewProof:'failed' as const},{unsafeHistory:true},
      {team:{id:'staff',delivered:true,at:ago(3),form:false}}])
    expect(verifiedClosing(booked,[{...last,...patch},area,source],[slot],settings)).toBe(false)
})

it.each(languages)('understands courtesies for the existing appointment only, without changing any record · %s',lang=>{
  const sent=applicationReceipt(true,lang,slot,settings.location)
  const answer=acceptedWindow('Yes',sent,[slot],settings.location)!.reply
  for (const reply of [answer,withWorkRegionPrompt(answer,lang)]) {
    for (const text of [['Thnks'],['Thank you',"I'll be there 🙏"],['Ok thank you'],['Merci']]) {
      const turns=thread(reply,...text)
      const before=JSON.stringify({turns,booked,slot,settings})
      expect(verifiedClosing(booked,turns,[{...slot,paused:true}],settings)).toBe(true)
      expect(verifiedClosing(a,turns,[slot],settings)).toBe(false)
      expect(verifiedClosing(booked,turns,[{...later,id:slot.id}],settings)).toBe(false)
      expect(verifiedClosing(booked,turns,[slot],{...settings,location:'Changed'})).toBe(false)
      expect(JSON.stringify({turns,booked,slot,settings})).toBe(before)
    }
  }
})

it.each([
  [noDate,['Okay','Thank you']],[noSlot,['Dacor']],[noException,['Ok thank you']],
  ['I don’t have confirmed details about fuel yet.',['Okay','Thanks!']],
] as const)('separates a short acknowledgment of a completed answer · %s',(answer,bodies)=>{
  const turns=thread(answer,...bodies)
  turns[0].reason=CHECKED
  expect(verifiedClosing(a,turns,[slot],settings)).toBe(true)
  expect(verifiedClosing(a,thread(answer+' Which day?',...bodies),[slot],settings)).toBe(false)
})
it('the role explanation only counts after booking',()=>{
  const turns=thread(role,'Ok thank you')
  expect(verifiedClosing(booked,turns,[slot],settings)).toBe(true)
  expect(verifiedClosing(a,turns,[slot],settings)).toBe(false)
})
it.each(['Ok thanks','Noted thanks','Noted, thank you','Ok I will let you know','Will let you know','I’ll let you know','Thank you'])('an invitation can still be accepted later · %s',text=>{
  const turns=thread(receipt,text)
  expect(verifiedClosing(a,turns,[slot],settings)).toBe(true)
  expect(verifiedClosing(a,turns,[{...slot,paused:true}],settings)).toBe(true)
  expect(verifiedClosing(a,thread('What do you want?\n\n'+receipt,text),[slot],settings)).toBe(false)
  expect(acceptedWindow(text,receipt,[slot],settings.location)).toBeNull()
  expect(verifiedClosing(a,thread(receipt,text,'Yes'),[slot],settings)).toBe(false)
  expect(a.stage).toBe('new')
  expect(a.slot_id).toBeNull()
})
it('a refusal can still be offered a later date and never changes the application',()=>{
  const turns=thread(receipt,'No')
  expect(verifiedClosing(a,turns,[slot],settings)).toBe(true)
  expect(verifiedClosing(a,turns,[slot,later],settings)).toBe(false)
  expect(verifiedClosing(booked,turns,[slot],settings)).toBe(false)
  expect(verifiedClosing(a,thread(receipt,'No','Can I come tomorrow?'),[slot],settings)).toBe(false)
  expect(a.slot_id).toBeNull()
})
it.each(['Ok yes','Yes','No thanks','Thank you?','Thanks, what about my delivery?', 'Thanks if I can',
  'I’ll be there if I get leave','Thanks, cancel my appointment','[Attachment]','Will let you know by tomorrow',
  'North and West','My details','Can I visit earlier?','Working hours','I want to change','No sorry','Merci ?'])
('leaves questions, conditions, answers and opt-outs visible · %s',text=>{
  for (const parts of [[text],[text,'Thanks'],['Thanks',text]]) {
    expect(verifiedClosing(a,thread(receipt,...parts),[slot],settings)).toBe(false)
    expect(verifiedClosing(booked,thread(confirmed,...parts),[slot],settings)).toBe(false)
    expect(verifiedClosing(a,thread(noDate,...parts),[slot],settings)).toBe(false)
  }
})
it('leaves a plain OK to an invitation and unanswered intake prompts visible',()=>{
  expect(verifiedClosing(a,thread(receipt,'OK'),[slot],settings)).toBe(false)
  for (const answer of ['Can you tell me your availability?','Do you have your own vehicle?',
      'Eski ou pe demann si ou kapav vinn pou interview an zanvie kan ou gagn ou moto? Mo pa finn rezerv okenn plas pou ou.',
      'Any other questions?', 'I have booked it.', 'Thanks for applying.']) {
    expect(verifiedClosing(a,thread(answer,'OK thanks'),[slot],settings)).toBe(false)
  }
})
it('requires chronological channel proof and preserves staff, safety, delivery and older holds',()=>{
  const [last,prior]=thread(receipt,'Will let you know')
  for (const patch of [{recentExchange:false},{reviewProof:'failed' as const},{reason:RECHECK},{reason:WAITING},{reason:FOLLOWUP},
      {unsafeHistory:true},{restricted:true},{resolved:true},{claimed:new Date()},{outbound_id:'unknown'},
      {team:{id:'human',at:new Date(),delivered:true,form:true}},{received:prior.sent_at!}]) {
    expect(verifiedClosing(a,[{...last,...patch},prior],[slot],settings)).toBe(false)
  }
  for (const patch of [{status:'failed' as const},{status:'unknown' as const},{status:'sending' as const},
    {sent_at:null},{outbound_id:null},{restricted:true},{reason:CHECKED}]) {
    expect(verifiedClosing(a,[last,{...prior,...patch}],[slot],settings)).toBe(false)
  }
  expect(verifiedClosing(a,[last,prior,{...prior,reason:'Check earlier chat'}],[slot],settings)).toBe(false)
  for (const patch of [{owner_id:'team'},{owner_name:'staff'},{channel:'manual' as const},{contact:null},
      {details:'manual notes'},{stage:'withdrawn' as const},{slot_id:slot.id}]) {
    expect(verifiedClosing({...a,...patch},[last,prior],[slot],settings)).toBe(false)
  }
})

it('rechecks the actual private exchange, including a scheduled appointment with a paused window',async()=>{
  const pg=new PGlite()
  const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
  const id='11111111-1111-4111-8111-111111111111',booking='22222222-2222-4222-8222-222222222222'
  const person='23051111111'
  const business=AUTOPILOT_BUSINESSES.made_by_moris.phoneNumberId
  const now=Math.floor(Date.now()/1000)
  const record={...booked,id,slot_id:booking,contact:person}
  const diary=[{...slot,id:booking,paused:true}]
  const check=async()=>verifiedClosing(record,(await recentTurns(db,id)).get(id)??[],diary,settings)
  try {
    await pg.exec(`create role anon; create role authenticated;
      create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb);
      create table whatsapp_messages(phone_number_id text,wa_id text,id text,direction text,body text,created_at timestamptz,raw jsonb,type text,status text,ad_id text);`)
    await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
    await pg.query('insert into recruitment.slots(id,starts,capacity,paused) values($1,$2,1,true)',[booking,slot.start])
    await pg.query(`insert into recruitment.applicants(id,name,business,stage,channel,contact,slot_id)
      values($1,'Test','MBM','scheduled','whatsapp',$2,$3)`,[id,person,booking])
    for (const [key,text,age] of [['offer-answer','Yes',200],['confirmation',confirmed,185],['thanks','Thank you',100],['attend','I’ll be there 🙏',90]] as const) {
      const out=key==='confirmation'
      const raw=out ? {} : {type:'text',from:person,id:key,timestamp:String(now-age),text:{body:text},
        _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
      const at=new Date((now-age)*1000)
      await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,'text',$8,null)",
        [business,person,key,out?'out':'in',text,at,raw,out?'delivered':null])
      if (!out) await pg.query("insert into recruitment.turns(channel,inbound_id,applicant_id,received,body) values('whatsapp',$1,$2,$3,$4)",[key,id,at,text])
    }
    await pg.query(`update recruitment.turns set status='sent',claimed=received+interval '10 seconds',
      sent_at=received+interval '16 seconds',reply=$1,outbound_id='confirmation' where inbound_id='offer-answer'`,[confirmed])
    expect(await check()).toBe(true)
    await pg.exec("update whatsapp_messages set status='failed' where id='confirmation'")
    expect(await check()).toBe(false)
    await pg.exec("update whatsapp_messages set status='read' where id='confirmation'")
    expect(await check()).toBe(true)
    await pg.query(`insert into whatsapp_messages values($1,$2,'unseen','in','Can I arrive late?',$3,'{}','text',null,null)`,
      [business,person,new Date((now-95)*1000)])
    expect(await check()).toBe(false)
    expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'scheduled',slot_id:booking}])
    expect((await pg.query("select inbound_id from recruitment.turns where resolved or (inbound_id<>'offer-answer' and claimed is not null)")).rows).toEqual([])

    // Use the channel reader, not a hand-set recentExchange flag, for the
    // optional question, its exact acknowledgement and a later question.
    await pg.exec("delete from whatsapp_messages where id in ('unseen','thanks','attend'); delete from recruitment.turns where inbound_id in ('thanks','attend')")
    await pg.query("update whatsapp_messages set body=$1 where id='confirmation'",[confirmationWithArea])
    await pg.query("update recruitment.turns set reply=$1 where inbound_id='offer-answer'",[confirmationWithArea])
    const incoming=async(key:string,body:string,age:number)=>{
      const at=new Date((now-age)*1000)
      const raw={type:'text',from:person,id:key,timestamp:String(now-age),text:{body},
        _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
      await pg.query("insert into whatsapp_messages values($1,$2,$3,'in',$4,$5,$6,'text',null,null)",[business,person,key,body,at,raw])
      await pg.query("insert into recruitment.turns(channel,inbound_id,applicant_id,received,body) values('whatsapp',$1,$2,$3,$4)",[key,id,at,body])
    }
    await incoming('defer',deferRegion,100)
    expect(await check()).toBe(true)
    await pg.exec("delete from whatsapp_messages where id='defer'; delete from recruitment.turns where inbound_id='defer'")
    await incoming('place','Centre plz',100)
    await pg.query("insert into whatsapp_messages values($1,$2,'ack','out',$3,$4,'{}','text','read',null)",
      [business,person,regionReply,new Date((now-85)*1000)])
    await pg.query(`update recruitment.turns set status='sent',claimed=received+interval '10 seconds',
      sent_at=received+interval '16 seconds',reply=$1,outbound_id='ack' where inbound_id='place'`,[regionReply])
    await incoming('flexible',flexibleRegion,75)
    expect(await check()).toBe(true)
    await pg.exec("update whatsapp_messages set status='failed' where id='ack'")
    expect(await check()).toBe(false)
    await pg.exec("update whatsapp_messages set status='read' where id='ack'")
    await incoming('question','Can I change the date?',65)
    expect(await check()).toBe(false)
    expect((await pg.query("select stage,slot_id from recruitment.applicants")).rows).toEqual([{stage:'scheduled',slot_id:booking}])
    expect((await pg.query("select inbound_id from recruitment.turns where resolved or (inbound_id in ('flexible','question') and claimed is not null)")).rows).toEqual([])
  } finally { await pg.close() }
},30000)

it('recognises a combined attendance courtesy but never an extra question',()=>{
  expect(verifiedClosing(booked,thread(confirmed,"Thank you\nI'll be there 🙏"),[slot],settings)).toBe(true)
  expect(verifiedClosing(booked,thread(confirmed,"Thank you\nI'll be there 🙏 What time?"),[slot],settings)).toBe(false)
  const hours='Thanks for clarifying when you’re available. I understand your hours will change after the holidays. I can’t guarantee specific shifts yet.'
  expect(verifiedClosing(a,thread(hours,'Yes . Thanks anyway'),[slot],settings)).toBe(true)
  expect(verifiedClosing(a,thread(hours,'Yes . Thanks anyway. Can I come?'),[slot],settings)).toBe(false)
})

it('can finish a courtesy after a verified area reply with an earlier delivered questionnaire',()=>{
  const turns=afterRegion('Yes')
  turns[0].privateProof='text'
  turns.push({...turns[0],inbound_id:'form-source',body:'I have a car',received:ago(230),recentExchange:false,
    team:{id:'known-form',at:ago(200),delivered:true,form:true}})
  const check=()=>verifiedClosing(booked,turns,[slot],settings)
  expect(check()).toBe(true)
  turns[0].privateProof=undefined
  expect(check()).toBe(false)
  turns[0].privateProof='text'
  turns[3].team!.form=false
  expect(check()).toBe(false)
  turns[3].team!.form=true
  turns[3].team!.at=ago(3)
  expect(check()).toBe(false)
})
it('respects an explicit decision to recontact after getting the certificate',()=>{
  const text='Let me get my morality and i will recontact you'
  const turns=thread('Thanks for letting us know. The interview invitation asks you to bring your Certificate of Character. Our recruitment team needs to confirm what to do if it’s still pending. Please don’t send documents here.',text)
  const check=()=>verifiedClosing(a,turns,[slot],settings)
  expect(check()).toBe(false)
  turns[0].privateProof='text'
  expect(check()).toBe(true)
  turns[0].body=text+' can I come first?'
  expect(check()).toBe(false)
})

it('needs a verified application and the exact private invitation to recognise a decision to respond later',()=>{
  const offer='Thanks for completing the rider application.\n\n'+invitation(slot,settings.location,'en')
  const [last,prior]=thread(offer,'Ok I will let you know')
  const current:Turn={...last,reviewProof:'direct',privateProof:'text'}
  const preference:Turn={...prior,body:'Full time better'}
  const location:Turn={...prior,body:'I live in Rose Hill',inbound_id:'home',outbound_id:'pattern',
    received:ago(75),claimed:ago(65),sent_at:ago(60),reply:'Thanks for the details. Are you looking for full-time or part-time work?'}
  const check=(now:Turn=current,answer:Turn=preference,older:Turn=location,diary:Slot[]=[slot])=>
    verifiedClosing(a,[now,answer,older],diary,settings)
  const before=JSON.stringify({current,preference,location,a,slot})
  expect(check()).toBe(true)
  expect(acceptedWindow(current.body,offer,[slot],settings.location)).toBeNull()
  expect(check(current,preference,location,[later])).toBe(false)
  expect(check(current,preference,location,[slot,{...slot,id:'other'}])).toBe(false)
  for(const body of ['OK','Yes','I will let you know?','OK I will let you know. What is the rate?','Stop'])
    expect(check({...current,body})).toBe(false)
  for(const patch of [{reviewProof:undefined},{privateProof:undefined},{recentExchange:false},{unsafeHistory:true},
      {correctedAnswer:'Yes'},{hasUpload:true},{storedReason:WAITING}])
    expect(check({...current,...patch})).toBe(false)
  for(const patch of [{status:'unknown' as const},{claimed:null},{sent_at:null},{reply:offer+' More?'},
      {body:'What is the pay?'},{body:'I want to buy a fan'},{restricted:true}])
    expect(check(current,{...preference,...patch})).toBe(false)
  for(const patch of [{body:'Can I come tomorrow?'},{body:'What is the rate'},{displayEvent:{kind:'edit' as const,text:'Yes'}},
      {hasUpload:true},{status:null,claimed:null,sent_at:null,reply:null,outbound_id:null}])
    expect(check(current,preference,{...location,...patch})).toBe(false)
  expect(JSON.stringify({current,preference,location,a,slot})).toBe(before)
})
