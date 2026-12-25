import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { provisionContractor } from './account-setup'
import { approveUser, createUser, setupContractorAccount } from '../admin-actions'

const pg = new PGlite()
const actor = '11111111-1111-4111-a111-111111111111'
const target = '22222222-2222-4222-a222-222222222222'
const other = '33333333-3333-4333-a333-333333333333'
const orphan = '44444444-4444-4444-a444-444444444444'
const rider = '55555555-5555-4555-a555-555555555555'
const state = vi.hoisted(()=>({support:false,created:0}))
vi.mock('server-only',()=>({}))
vi.mock('next/cache',()=>({revalidatePath:vi.fn()}))
vi.mock('@/lib/admin-account-panel/server',()=>({phoneContext:async()=>state.support?{}:null}))
vi.mock('@/lib/messenger/pg',()=>({connectInboxDatabase:async()=>({
  query:(q:string,args?:unknown[])=>pg.query(q,args),end:async()=>{},
})}))
vi.mock('@/lib/supabase/server',()=>{
  function from() {
    let who='', patch:Record<string,unknown>={}
    const query={
      select:()=>query,
      eq:(key:string,value:string)=>{if(key==='id')who=value;return query},
      update:(data:Record<string,unknown>)=>{patch=data;return query},
      single:async()=>{
        if ('approved' in patch) await pg.query('update profiles set approved=$1 where id=$2',[patch.approved,who])
        return {data:(await pg.query('select id,role from profiles where id=$1',[who])).rows[0],error:null}
      },
    }
    return query
  }
  return {
    createClient:async()=>({auth:{getUser:async()=>({data:{user:{id:actor}}})},from}),
    createAdminClient:()=>({from,auth:{admin:{createUser:async()=>{
      state.created++
      return {data:{user:{id:target}}}
    }}}}),
  }
})

const fresh = {type:'new'} as const
const choose = {type:'existing',contractorId:orphan,reactivate:true} as const
const create=()=>createUser({email:'new@example.invalid',name:'New Contractor',role:'contractor',password:'offline-test'})
const links=async()=> (await pg.query(`select p.approved,p.role,c.is_active as company,r.is_active as rider,
  c.profile_id=p.id and r.profile_id=p.id and r.contractor_id=c.id as reciprocal,
  (select count(*)::int from contractors) as companies,(select count(*)::int from riders) as riders
  from profiles p left join contractors c on c.id=p.contractor_id left join riders r on r.id=p.rider_id where p.id=$1`,[target])).rows[0]
beforeAll(async()=>{
  await pg.exec(`
    create table profiles(id uuid primary key,role text,approved boolean,name text,phone text,email text,contractor_id uuid,rider_id uuid,updated_at timestamptz);
    create table contractors(id uuid primary key default gen_random_uuid(),name text,email text,phone text,is_active boolean,profile_id uuid,updated_at timestamptz);
    create table riders(id uuid primary key default gen_random_uuid(),name text,phone text,is_active boolean,profile_id uuid,contractor_id uuid,updated_at timestamptz);
    insert into profiles(id,role,approved,name) values('${actor}','admin',true,'Admin'),('${other}','rider',true,'Rider');
    insert into profiles(id,role,approved,name,email,phone) values('${target}','contractor',false,'New Contractor','new@example.invalid','+230 5000 0001');
  `)
},30000)
beforeEach(async()=>{
  state.support=false;state.created=0
  await pg.exec(`truncate contractors,riders;
    update profiles set rider_id=null,contractor_id=null;
    update profiles set approved=false where id='${target}';
    update profiles set role='admin',approved=true where id='${actor}'`)
})
afterAll(()=>pg.close())
it('links a new login before approval, with no delivery, payment or allocation tables, and is retry safe',async()=>{
  expect(await create()).toMatchObject({success:true,userId:target})
  expect(await links()).toMatchObject({approved:true,role:'contractor',company:true,rider:true,reciprocal:true,companies:1,riders:1})
  expect(await setupContractorAccount(target,fresh)).toMatchObject({success:true})
  expect(await links()).toMatchObject({companies:1,riders:1})
})
it('requires explicit reactivation for the same inactive email and reuses that record without a second login',async()=>{
  await pg.query("insert into contractors(id,name,email,is_active) values($1,'New Contractor','new@example.invalid',false)",[orphan])
  expect(await create()).toMatchObject({needsLink:true,userId:target})
  expect(await approveUser(target)).toMatchObject({error:expect.stringContaining('pending')})
  expect(await setupContractorAccount(target,{...choose,reactivate:false})).toMatchObject({error:expect.stringContaining('inactive')})
  expect(await links()).toMatchObject({approved:false,riders:0})
  expect(await setupContractorAccount(target,choose)).toMatchObject({success:true,contractorId:orphan})
  expect(await links()).toMatchObject({approved:false,reciprocal:true,company:true})
  expect(await approveUser(target)).toMatchObject({success:true})
  expect(await links()).toMatchObject({approved:true,companies:1,riders:1})
  expect(state.created).toBe(1)
})
it('will not adopt a similarly named company, a matching local phone, or another owner',async()=>{
  await pg.query("insert into contractors(id,name,is_active) values($1,'New-Contractor',true)",[orphan])
  expect(await provisionContractor(target,fresh)).toHaveProperty('error')
  await pg.query("update contractors set name='Another',phone='50000001'")
  expect(await provisionContractor(target,fresh)).toHaveProperty('error')
  await pg.query('update contractors set profile_id=$1',[other])
  expect(await provisionContractor(target,choose)).toHaveProperty('error')
  expect(await links()).toMatchObject({companies:1,riders:0,approved:false})
})
it('preserves existing riders and rolls back the company link on a rider ownership conflict',async()=>{
  await pg.query("insert into contractors(id,name,is_active) values($1,'Existing',false)",[orphan])
  await pg.query("insert into riders(id,name,profile_id,contractor_id,is_active) values($1,'Existing',$2,$3,true)",[rider,other,orphan])
  expect(await provisionContractor(target,choose,true)).toHaveProperty('error')
  expect((await pg.query('select profile_id,is_active from contractors')).rows).toEqual([{profile_id:null,is_active:false}])
  expect((await pg.query('select profile_id,is_active from riders')).rows).toEqual([{profile_id:other,is_active:true}])
  expect(await links()).toMatchObject({approved:false,riders:1})
})
it('repairs a company with no self-rider, leaves other riders unchanged',async()=>{
  await pg.query("insert into contractors(id,name,is_active,profile_id) values($1,'Existing',true,$2)",[orphan,target])
  await pg.query("insert into riders(id,name,profile_id,contractor_id,is_active) values($1,'Other rider',$2,$3,true)",[rider,other,orphan])
  expect(await provisionContractor(target,fresh,true)).toMatchObject({success:true,contractorId:orphan})
  expect(await links()).toMatchObject({approved:true,reciprocal:true,companies:1,riders:2})
})
it('can reuse the personal rider of a deliberately selected record and rejects a later stale choice',async()=>{
  await pg.query("insert into contractors(id,name,is_active) values($1,'Existing',true)",[orphan])
  await pg.query("insert into riders(id,name,contractor_id,is_active) values($1,'Existing',$2,true)",[rider,orphan])
  expect(await provisionContractor(target,choose,true)).toMatchObject({success:true,riderId:rider})
  expect(await provisionContractor(target,{...choose,contractorId:other})).toHaveProperty('error')
  expect(await links()).toMatchObject({approved:true,reciprocal:true,companies:1,riders:1})
})
it('rejects role confusion, support frames, non-admin and unapproved actors, and forged choices',async()=>{
  expect(await provisionContractor(other,fresh)).toHaveProperty('error')
  expect(await provisionContractor(target,{...fresh,reactivate:true} as typeof fresh)).toHaveProperty('error')
  state.support=true
  expect(await provisionContractor(target,fresh)).toHaveProperty('error')
  state.support=false
  await pg.query("update profiles set role='manager' where id=$1",[actor])
  expect(await provisionContractor(target,fresh)).toHaveProperty('error')
  await pg.query("update profiles set role='admin',approved=false where id=$1",[actor])
  expect(await provisionContractor(target,fresh)).toHaveProperty('error')
  expect(await links()).toMatchObject({approved:false,companies:0,riders:0})
})
it('keeps assigned riders on the established role-change path',()=>{
  expect(readFileSync('lib/admin-actions.ts','utf8')).toMatch(/role === 'contractor'[\s\S]{0,200}ensureContractorForUser\(/)
})
