import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { interviewTime } from '../../components/recruitment/applicants'
import { bookable, type Action } from './contract'
import { change, control, readDesk, slots, type Actor } from './store'
import { parseCommand } from './validation'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))
const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
const staff:Actor={id:'11111111-1111-4111-a111-111111111111',role:'storekeeper',name:'Staff'}
const admin:Actor={...staff,role:'admin'}
const start='2099-12-28T10:00:00+04:00',end='2099-12-28T12:00:00+04:00'
const windowRequest = {type:'createWindow',start,end} as const
async function save(action: Exclude<Action,{type:'reply'|'continueAI'}>,actor=staff) {
  return change(db,actor,{...action,revision:(await control(db)).revision})
}
beforeAll(async()=>{
  await pg.exec('create role anon;create role authenticated;')
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
},30000)
beforeEach(async()=>{
  await pg.exec(`truncate recruitment.applicants,recruitment.turns,recruitment.slots,recruitment.activity;
    update recruitment.control set revision=0,settings=settings-'interviewWindows';`)
})
afterAll(()=>pg.close())

it('keeps a Mauritius interview window separate from settings edits, pauses and regular appointments',async()=>{
  expect(parseCommand({...windowRequest,revision:0})).toMatchObject(windowRequest)
  await save(windowRequest)
  const {settings,slots:[session]}=await readDesk(db,admin)
  expect(settings).not.toHaveProperty('interviewWindows')
  expect(()=>parseCommand({type:'settings',revision:1,settings:{...settings,interviewWindows:{}}})).toThrow()
  expect(session.end).toBe(new Date(end).toISOString())
  expect(interviewTime(session)).toContain('10:00–12:00')
  await save({type:'settings',settings:{...settings,rate:84}},admin)
  await save({type:'pause'},admin)
  await save({type:'createSlot',start:'2099-12-28T14:00:00+04:00',capacity:2})
  const [kept,fixed]=await slots(db)
  expect(kept).toEqual(session)
  expect(fixed.end).toBeUndefined()
  expect(bookable({...fixed,booked:2})).toBe(false)
  await expect(save({type:'windowState',id:fixed.id,paused:true})).rejects.toThrow(/window/)
  await expect(save({type:'slot',id:kept.id,capacity:5,paused:false})).rejects.toThrow(/places/)
  await expect(save(windowRequest)).rejects.toThrow(/exists/)
})

it('supports more than 50 agreed visits, honours pause, and closes exactly at the end',async()=>{
  await save(windowRequest,admin)
  const [session]=await slots(db)
  await pg.query(`insert into recruitment.applicants(channel,business,name,stage,slot_id)
    select 'manual','MBM','Applicant '||i,'scheduled',$1 from generate_series(1,50) as i`,[session.id])
  await save({type:'add',name:'New applicant',business:'MBM',details:''})
  const applicant=(await readDesk(db,staff)).applicants.find(a=>a.stage==='new')!
  await save({type:'windowState',id:session.id,paused:true})
  const book={type:'book',id:applicant.id,slotId:session.id} as const
  await expect(save(book)).rejects.toThrow(/free place/)
  await save({type:'windowState',id:session.id,paused:false})
  const clock=vi.spyOn(Date,'now').mockReturnValue(Date.parse(start)+60000)
  try {
    await save(book)
    expect((await slots(db))[0].booked).toBe(51)
    const missed={type:'stage',stage:'missed',id:applicant.id} as const
    await expect(save(missed)).rejects.toThrow(/window ends/)
    clock.mockReturnValue(Date.parse(end))
    await expect(save(book)).rejects.toThrow(/free place/)
    await save(missed)
  } finally { clock.mockRestore() }
})

it('rejects past windows, reversed times, cross-day periods and client capacity overrides',async()=>{
  for(const invalid of [
    {...windowRequest,start:'2020-01-01T10:00:00+04:00'},
    {...windowRequest,end:start}, {...windowRequest,start:end,end:start},
    {...windowRequest,end:'2099-12-28T20:00:00Z'},
  ]) await expect(save(invalid)).rejects.toThrow(/later end/)
  expect(()=>parseCommand({...windowRequest,revision:0,capacity:7})).toThrow()
  expect(await slots(db)).toEqual([])
})

it('requires an administrator, a venue and a current revision to enable invitations for just one window', async()=>{
  const auto={...windowRequest,autoInvite:true}
  expect(parseCommand({...auto,revision:0})).toMatchObject(auto)
  expect(()=>parseCommand({...auto,revision:0,autoInvite:'true'})).toThrow()
  await expect(save(auto)).rejects.toMatchObject({status:403})
  await expect(save(auto,admin)).rejects.toThrow(/location/)
  const {settings,revision}=await control(db)
  await save({type:'settings',settings:{...settings,location:'Test venue'}},admin)
  await expect(change(db,admin,{...auto,revision})).rejects.toMatchObject({status:409})
  await save(auto,admin)
  await save({...windowRequest,start:'2099-12-28T14:00:00+04:00',end:'2099-12-28T16:00:00+04:00'})
  await save({type:'settings',settings:{...settings,location:'Test venue',rate:78}},admin)
  const [enabled,normal]=await slots(db)
  expect(enabled.autoInvite).toBe(true)
  expect(normal.autoInvite).toBeUndefined()
  expect((await control(db)).settings).not.toHaveProperty('interviewWindows')
  expect((await control(db)).settings.invite).toBe(false)
  expect((await readDesk(db,admin)).applicants).toEqual([])
})
