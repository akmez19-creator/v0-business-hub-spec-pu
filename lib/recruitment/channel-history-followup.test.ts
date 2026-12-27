import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AUTOPILOT_BUSINESSES as business } from '../inbox-autopilot/contract'
import { LEGACY_STAFF_FORM } from './staff-form'
import { applicationReceipt } from './application'
import { reviewAfterReply } from './follow-up-replies'
import { isFollowUpTurn } from './channel-history'
import { applicantFacts, conversation, dialogueMessages } from './conversation'
import { recentTurns } from './store'
import { previewRecovery } from './delivery'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))

const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
const {pageId,phoneNumberId}=business.made_by_moris
const app='11111111-1111-4111-a111-111111111111', contact='23050000000'
const form='Name: Applicant\nHome town: Curepipe\nOwn vehicle: Yes\nDriving licence: Valid\nAvailability: Full time'
const receipt='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'
const slot={id:'22222222-2222-4222-a222-222222222222', start:'2099-03-01T06:00:00Z',
  end:'2099-03-01T08:00:00Z',autoInvite:true,capacity:1,booked:0,paused:false}
const invitation=applicationReceipt(false,'en',slot,'Office')
const history=async()=>(await recentTurns(db,app)).get(app)!
const preview=()=>previewRecovery(db,app,'answer')

beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table messenger_messages(page_id text,psid text,mid text primary key,direction text,body text,created_at timestamptz,raw jsonb);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,
      created_at timestamptz,raw jsonb,type text,status text,ad_id text);`)
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
  await pg.query('insert into recruitment.slots(id,starts,capacity) values($1,$2,1)',[slot.id,slot.start])
  const settings={mode:'automatic',location:'Office',interviewWindows:{[slot.id]:{end:slot.end,autoInvite:true}}}
  await pg.query(`update recruitment.control set settings=settings||$1::jsonb,mode_since=now()-interval '2 hours'`,[JSON.stringify(settings)])
},30000)
beforeEach(async()=>{
  await pg.exec('truncate recruitment.turns,recruitment.applicants,messenger_messages,whatsapp_messages')
})
afterAll(()=>pg.close())

async function exchange(channel='whatsapp', quote=false, text=invitation){
  const now=Date.now()
  const at=(age:number)=>new Date(now-age*1000)
  await pg.query(`insert into recruitment.applicants(id,business,channel,contact,name) values($1,'MBM',$2,$3,'Applicant')`,[app,channel,contact])
  await pg.query(`insert into recruitment.turns(channel,applicant_id,inbound_id,received,body,reply,status,claimed,sent_at,outbound_id,reason)
    values($1,$2,'form',$3,$4,$5,'sent',$6,$7,'receipt',$8),
    ($1,$2,'followup:receipt',$7,'',$9,'sent',$10,$11,'offer',null),
    ($1,$2,'answer',$12,'YES',null,null,null,null,null,null)`,
    [channel,app,at(120),form,receipt,at(115),at(105),reviewAfterReply(receipt),text,at(65),at(55),at(15)])
  async function native(id:string,direction:string,body:string,age:number){
    const quoted=quote && id==='form'
    if (channel==='whatsapp') {
      const raw={type:'text',id,from:contact,text:{body},_inbox:{contentSource:'webhook'},
        ...(quoted?{context:{id:'questionnaire',from:'23050000001'}}:{})}
      await pg.query(`insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,'text','delivered',null)`,
        [phoneNumberId,contact,id,direction,body,at(age),JSON.stringify(raw)])
    } else {
      const raw={sender:{id:contact},message:{mid:id,text:body,...(quoted?{reply_to:{mid:'questionnaire'}}:{})}}
      await pg.query('insert into messenger_messages values($1,$2,$3,$4,$5,$6,$7)',[pageId,contact,id,direction,body,at(age),JSON.stringify(raw)])
    }
  }
  await native('questionnaire','out',LEGACY_STAFF_FORM,140)
  await native('form','in',form,120)
  await native('receipt','out',receipt,110)
  await native('offer','out',text,60)
  await native('answer','in','YES',15)
  return native
}
it.each(['whatsapp','messenger'])('checks a quoted staff form, legacy receipt and tracked follow-up in %s', async channel=>{
  await exchange(channel,true)
  const turns=await history()
  expect(isFollowUpTurn(turns[1])).toBe(true)
  expect(turns[2].team).toBeUndefined()
  expect(turns[1].reason).toBeNull()
  expect(conversation(turns).previous).toBe(turns[1])
  expect(dialogueMessages(turns).filter(m=>m.role==='applicant')).toEqual([{role:'applicant',text:'YES',pending:true}])
  expect((await preview())?.appointment).toBe(slot.id)
})
it('uses an intake question for context without treating the marker as an applicant or a booking',async()=>{
  await exchange('whatsapp',false,'Thanks for the details. Do you have a valid driving licence?')
  const turns=await history()
  expect(turns[1].reason).toBeNull()
  expect(applicantFacts(turns).licence).toBe('valid')
  expect((await preview())?.appointment??null).toBeNull()
})
it.each([
  "update whatsapp_messages set status='failed' where id='offer'",
  "update whatsapp_messages set status='pending' where id='receipt'",
  "update whatsapp_messages set wa_id='different' where id='receipt'",
  "update whatsapp_messages set phone_number_id='different' where id='offer'",
  "update whatsapp_messages set body='different' where id='offer'",
  "update whatsapp_messages set raw='{}' where id='form'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,id}','\"other\"') where id='form'",
  "update whatsapp_messages set created_at=(select created_at from whatsapp_messages where id='answer') where id='offer'",
  "update recruitment.turns set body='YES' where outbound_id='offer'",
  "update recruitment.turns set inbound_id='followup:other' where outbound_id='offer'",
  "update recruitment.turns set received=received+interval '1 second' where outbound_id='offer'",
  "update recruitment.turns set reason='Staff review needed' where outbound_id='receipt'",
  "update recruitment.turns set status='unknown' where outbound_id='offer'",
  "delete from whatsapp_messages where id='form'",
])('holds a follow-up without exact channel proof after %s',async sql=>{
  await exchange('whatsapp',true)
  await pg.exec(sql)
  expect((await history())[1].reason).toContain('follow-up')
  expect(await preview()).toBeNull()
})
it.each([100,30])('retains staff activity %s seconds ago and blocks automatic booking',async age=>{
  const native=await exchange()
  await native('staff','out','Are you available for a call?',age)
  const turns=await history()
  expect(turns[age===100?2:1].team?.id).toBe('staff')
  expect(await preview()).toBeNull()
})
