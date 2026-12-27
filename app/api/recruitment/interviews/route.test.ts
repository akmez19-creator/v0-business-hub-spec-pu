import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks=vi.hoisted(()=>({connect:vi.fn(),auth:vi.fn(),phone:vi.fn()}))
vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({connectInboxDatabase:mocks.connect}))
vi.mock('@/lib/admin-account-panel/server',()=>({phoneContext:mocks.phone}))
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({auth:{getUser:mocks.auth}})}))

const pg=new PGlite()
const monday='aaaa1111-1111-4111-8111-111111111111'
const tuesday='bbbb2222-2222-4222-8222-222222222222'
const get=(query:string)=>GET(new Request('https://example.test/api/recruitment/interviews?'+query))
const pdfText=async(response:Response)=>Buffer.from(await response.arrayBuffer()).toString('latin1')
beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table profiles(id text, name text, role text, approved boolean);
    insert into profiles values ('admin','A','admin',true),('staff','B','storekeeper',true),
      ('other','C','rider',true),('pending','D','admin',false);`)
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
  await pg.exec(`update recruitment.control set settings=settings||'{"location":"Test office","interviewWindows":{"${monday}":{"end":"2026-12-28T08:00:00Z"}}}'::jsonb;
    insert into recruitment.slots(id,starts,capacity,paused) values
      ('${monday}','2026-12-28T06:00:00Z',1,true),('${tuesday}','2026-12-28T20:30:00Z',2,false);
    insert into recruitment.applicants(business,channel,name,contact,slot_id,stage) values
      ('MBM','messenger','Zeta','23051111111','${monday}','scheduled'),
      ('DBM','whatsapp','Alpha','23052222222','${monday}','scheduled'),
      ('MBM','whatsapp','Withdrawn','23053333333','${monday}','withdrawn'),
      ('MBM','manual','Missed',null,'${monday}','missed'),
      ('MBM','manual','Next session',null,'${tuesday}','scheduled');
    update recruitment.applicants set details='Private note';`)
  mocks.connect.mockResolvedValue({query:(sql:string,args?:unknown[])=>pg.query(sql,args),end:async()=>{}})
},30000)
afterAll(()=>pg.close())
beforeEach(()=>{
  mocks.phone.mockResolvedValue(false)
  mocks.auth.mockResolvedValue({data:{user:{id:'staff'}}})
})
it('prints only scheduled applicants from the selected paused session in the same order on both PDFs',async()=>{
  const response=await get('date=2026-12-28&kind=attendance')
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(response.headers.get('content-type')).toBe('application/pdf')
  expect(response.headers.get('content-disposition')).toContain('attachment; filename="MBM-interview-attendance-2026-12-28.pdf"')
  const roster=await pdfText(response)
  expect(roster).toContain('+23052222222')
  expect(roster).not.toContain('23051111111')
  mocks.auth.mockResolvedValueOnce({data:{user:{id:'admin'}}})
  const forms=await pdfText(await get('kind=forms&slot='+monday))
  expect(forms.match(/\/Type \/Page\b/g)).toHaveLength(2)
  for (const text of [roster,forms]) {
    expect(text).toMatch(/001[\s\S]+Alpha[\s\S]+002[\s\S]+Zeta/)
    expect(text).toContain('10:00 - 12:00')
    expect(text).not.toMatch(/Missed|Withdrawn|Next session|Private note|23053333333/)
  }
  expect(forms).not.toMatch(/23051111111|23052222222/)
  const blank=await pdfText(await get('kind=blank&slot='+monday))
  expect(blank.match(/\/Type \/Page\b/g)).toHaveLength(2)
  expect(blank).not.toMatch(/Zeta|Alpha|23051111111|23052222222/)
  expect((await pg.query('select revision from recruitment.control')).rows[0]).toEqual({revision:0})
})
it('requires an approved admin or storekeeper in their own session',async()=>{
  for (const user of [null,{id:'admin',app_metadata:{support_view:true}},{id:'pending'},{id:'other'}]) {
    mocks.auth.mockResolvedValueOnce({data:{user}})
    expect([401,403]).toContain((await get('date=2026-12-28&kind=forms')).status)
  }
  mocks.phone.mockResolvedValueOnce(true)
  expect((await get('date=2026-12-28&kind=forms')).status).toBe(403)
})
it('rejects ambiguous selectors, invalid requests and dates without bookings',async()=>{
  for(const query of ['kind=attendance','date=2026-12-28&kind=all','date=2026-12-28&kind=forms&slot='+monday,
    'slot='+monday+'&slot='+tuesday+'&kind=forms','slot=invalid&kind=forms'])
    expect((await get(query)).status).toBe(400)
  expect((await get('date=2026-12-26&kind=attendance')).status).toBe(404)
  await pg.exec("insert into recruitment.slots(starts,capacity) values ('2026-12-29T06:00:00Z',1)")
  expect((await get('date=2026-12-29&kind=forms')).status).toBe(409)
})
