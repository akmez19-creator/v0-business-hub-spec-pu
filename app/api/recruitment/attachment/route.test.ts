import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTOPILOT_BUSINESSES as businesses } from '@/lib/inbox-autopilot/contract'
import { GET as history } from '../original/route'
import { GET } from './route'

const m=vi.hoisted(()=>({
  phone:vi.fn(),user:vi.fn(),actor:vi.fn(),application:vi.fn(),transaction:vi.fn(),
  whatsapp:vi.fn(),messenger:vi.fn(),token:vi.fn(),network:vi.fn(),
}))
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({auth:{getUser:m.user}})}))
vi.mock('@/lib/admin-account-panel/server',()=>({phoneContext:m.phone}))
vi.mock('@/lib/recruitment/store',()=>({actorFor:m.actor,byId:m.application,transaction:m.transaction}))
vi.mock('@/lib/messenger/cache',async original=>({
  ...await original<typeof import('@/lib/messenger/cache')>(),listCachedMessages:m.messenger,
}))
vi.mock('@/lib/whatsapp/store',()=>({listMessages:m.whatsapp,whatsappToken:m.token}))

const db=new PGlite()
const base='https://example.test'
const id='11111111-1111-4111-8111-111111111111'
const at='2026-12-01T12:00:00.000Z'
const {phoneNumberId,pageId}=businesses.made_by_moris
const applicant={business:'MBM',contact:'12345678',channel:'whatsapp'}
const wa={direction:'in',waId:applicant.contact,phoneNumberId,id:'incoming',type:'audio',
  mediaId:'88888',mediaMime:'audio/ogg; codecs=opus',createdAt:at,body:null}
const image='https://scontent.fbcdn.net/file?sig=temporary'
const file='https://lookaside.fbsbx.com/file?sig=temporary'
const images=[{type:'image',url:image},{type:'file',url:file}]
const native=(attachments=images)=>[{id:'incoming',createdTime:at,fromPage:false,text:'',attachments}]

beforeAll(async()=>{
  await db.exec(`create schema recruitment;
    create table recruitment.turns(applicant_id uuid,channel text,inbound_id text,received timestamptz,restricted boolean default false);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text,created_at timestamptz,direction text,type text,media_id text,raw jsonb);
    create table messenger_messages(page_id text,psid text,mid text,created_at timestamptz,direction text,raw jsonb,attachments jsonb,is_echo boolean,app_id text);`)
},30000)
afterAll(()=>db.close())
beforeEach(async()=>{
  vi.stubGlobal('fetch',m.network)
  m.user.mockResolvedValue({data:{user:{id:'operator',email:'admin@example.test'}}})
  m.actor.mockResolvedValue({role:'admin'})
  m.transaction.mockImplementation((read:(pg:PGlite)=>unknown)=>read(db))
  m.token.mockReturnValue('synthetic-token')
  m.application.mockResolvedValue(applicant)
  m.whatsapp.mockResolvedValue({messages:[wa]})
  m.messenger.mockResolvedValue(native())
  await db.exec('truncate recruitment.turns,whatsapp_messages,messenger_messages')
  await db.query("insert into recruitment.turns values ($1,'whatsapp','incoming',$2,false),($1,'messenger','incoming',$2,false)",[id,at])
  await db.query("insert into whatsapp_messages values($1,$2,'incoming',$3,'in','audio','88888',$4)",
    [phoneNumberId,applicant.contact,at,JSON.stringify({id:'incoming',from:applicant.contact,type:'audio',audio:{id:'88888'},_inbox:{contentSource:'webhook'}})])
  await db.query("insert into messenger_messages values($1,$2,'incoming',$3,'in',$4,$5,false,null)",
    [pageId,applicant.contact,at,JSON.stringify({sender:{id:applicant.contact},recipient:{id:pageId},message:{mid:'incoming',attachments:images}}),JSON.stringify(images)])
})
afterEach(()=>{vi.unstubAllGlobals();vi.resetAllMocks()})

async function link(index=0) {
  const res=await history(new Request(base+'/api/recruitment/original?id='+id))
  expect(res.status).toBe(200)
  expect(m.network).not.toHaveBeenCalled()
  return (await res.json()).messages[0].attachments[index].url as string
}
const read=(url:string,headers?:Record<string,string>)=>GET(new Request(base+url,{headers}))
const meta=(url=file)=>Response.json({id:wa.mediaId,url})
const messenger=()=>m.application.mockResolvedValue({...applicant,channel:'messenger'})

describe('Scoped recruitment media',()=>{
  it('rechecks the human admin after opening the transcript, including role loss and impersonation',async()=>{
    const url=await link()
    m.phone.mockResolvedValueOnce(true)
    expect((await read(url)).status).toBe(403)
    m.user.mockResolvedValueOnce({data:{user:null}})
    expect((await read(url)).status).toBe(401)
    m.user.mockResolvedValueOnce({data:{user:{app_metadata:{support_view:true}}}})
    expect((await read(url)).status).toBe(401)
    m.user.mockResolvedValueOnce({data:{user:{email:'AI-Agent@akmez.system'}}})
    expect((await read(url)).status).toBe(403)
    for (const role of ['manager','storekeeper','marketing_agent','rider']) {
      m.actor.mockResolvedValueOnce({role})
      expect((await read(url)).status).toBe(403)
    }
    expect(m.network).not.toHaveBeenCalled()
  })

  it('rejects altered indices, references, applicants, origins and extra parameters without fetching',async()=>{
    const url=await link()
    for (const bad of [url+'&url=https://example.test',url+'&ref=x',url+'&index=0',url.replace('index=0','index=-1'),
      url.replace('ref=','ref=x'),url.replace(id,'unrelated')]) expect((await read(bad)).status).toBe(400)
    for (const bad of [url.replace('index=0','index=1'),url.replace(id,id.replace(/^1/,'2')),
      url.replace(/ref=[^&]+/,'ref='+'0'.repeat(64))]) expect((await read(bad)).status).toBe(404)
    expect((await read(url,{'Sec-Fetch-Site':'cross-site'})).status).toBe(403)
    expect((await read(url,{Range:'bytes=1-2,4-6'})).status).toBe(416)
    expect(m.network).not.toHaveBeenCalled()
  })

  it.each([
    "update recruitment.turns set restricted=true",
    "update recruitment.turns set received=received+interval '1 second'",
    "update whatsapp_messages set phone_number_id='other'",
    "update whatsapp_messages set wa_id='other'",
    "update whatsapp_messages set media_id='123'",
    "update whatsapp_messages set raw=jsonb_set(raw,'{audio,view_once}','true')",
    "update whatsapp_messages set direction='out'",
    "insert into whatsapp_messages select phone_number_id,wa_id,'removed',created_at,'in','revoke',null,'{}' from whatsapp_messages",
  ])('rejects changed ownership, removed or mismatched WhatsApp content %#',async sql=>{
    const url=await link()
    await db.exec(sql)
    expect((await read(url)).status).toBe(404)
    expect(m.network).not.toHaveBeenCalled()
  })

  it('streams approved WhatsApp bytes with private headers and forwards a single range',async()=>{
    const url=await link()
    m.network.mockResolvedValueOnce(meta()).mockResolvedValueOnce(new Response('abc',{status:206,headers:{
      'Content-Type':'audio/ogg; codecs=opus','Content-Range':'bytes 0-2/10','Set-Cookie':'private','Content-Disposition':'unsafe',
    }}))
    const res=await read(url,{Range:'bytes=0-2'})
    expect(res.status).toBe(206)
    expect(await res.text()).toBe('abc')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(res.headers.get('content-range')).toBe('bytes 0-2/10')
    expect(res.headers.get('content-disposition')).toBe('inline')
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(m.network.mock.calls[0][0]).toBe('https://graph.facebook.com/v21.0/88888')
    expect(m.network.mock.calls[1][0]).toBe(file)
    for (const [,options] of m.network.mock.calls) {
      expect(options.headers.get('authorization')).toBe('Bearer synthetic-token')
      expect(options).toMatchObject({redirect:'error',cache:'no-store',credentials:'omit'})
    }
    expect(m.network.mock.calls[1][1].headers.get('range')).toBe('bytes=0-2')
  })

  it.each(['http://lookaside.fbsbx.com/file','https://lookaside.fbsbx.com.evil.test/file',
    'https://other.fbsbx.com/file','https://evil.test@lookaside.fbsbx.com/file','https://lookaside.fbsbx.com/file?access_token=secret'])(
    'never forwards a WhatsApp token to an untrusted target %#',async target=>{
      const url=await link()
      m.network.mockResolvedValueOnce(meta(target))
      const res=await read(url)
      expect(res.status).toBe(404)
      expect(await res.text()).not.toContain('secret')
      expect(m.network).toHaveBeenCalledTimes(1)
    })

  it('rejects replaced or reordered Messenger files and revoked messages',async()=>{
    messenger()
    const url=await link()
    m.messenger.mockResolvedValueOnce(native([...images].reverse()))
    expect((await read(url)).status).toBe(404)
    m.messenger.mockResolvedValueOnce(native([{...images[0],url:file}]))
    expect((await read(url)).status).toBe(404)
    await db.exec("update messenger_messages set raw=jsonb_set(raw,'{message,is_deleted}','true')")
    expect((await read(url)).status).toBe(404)
    expect(m.network).not.toHaveBeenCalled()
  })

  it('downloads documents without exposing storage URLs, arbitrary headers or sending a bearer to Messenger',async()=>{
    messenger()
    const url=await link(1)
    m.network.mockResolvedValueOnce(new Response('test document',{headers:{'Content-Type':'application/pdf','X-Secret':'secret'}}))
    const res=await read(url)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/octet-stream')
    expect(res.headers.get('content-disposition')).toContain('attachment; filename="recruitment-file.pdf"')
    expect(res.headers.get('x-secret')).toBeNull()
    expect(m.network.mock.calls[0][0]).toBe(file)
    expect(m.network.mock.calls[0][1].headers.get('authorization')).toBeNull()
    expect(m.token).not.toHaveBeenCalled()
  })

  it.each(['text/html','image/svg+xml','application/javascript','application/x-msdownload'])(
    'rejects active content even on a trusted CDN · %s',async type=>{
      messenger()
      const url=await link()
      m.network.mockResolvedValueOnce(new Response('content',{headers:{'Content-Type':type}}))
      const res=await read(url)
      expect(res.status).toBe(415)
      expect(await res.text()).not.toContain('content')
    })

  it('never follows redirects or returns provider errors',async()=>{
    messenger()
    const url=await link()
    m.network.mockResolvedValueOnce(Response.redirect('https://outside.test')).mockRejectedValueOnce(new Error('private'))
    expect((await read(url)).status).toBe(404)
    const failed=await read(url)
    expect(failed.status).toBe(503)
    expect(await failed.text()).not.toContain('private')
    expect(failed.headers.get('cache-control')).toBe('private, no-store')
    expect(m.network).toHaveBeenCalledTimes(2)
  })
})

it('supports the normalized Graph refresh and recovered history shapes in the correct Page scope',async()=>{
  messenger()
  await db.exec("update messenger_messages set raw=null")
  const url=await link()
  await db.query("update messenger_messages set raw=$1,attachments=$2",[
    JSON.stringify({_akmez_history:{source:'meta_graph'},message:{id:'incoming',from:{id:applicant.contact}}}),
    JSON.stringify({data:[{mime_type:'image',image_data:{url:image}},{mime_type:'file',file_url:file}]}),
  ])
  expect(await link()).toBe(url)
  m.network.mockResolvedValueOnce(new Response('image bytes',{headers:{'Content-Type':'image/jpeg'}}))
  expect((await read(url)).status).toBe(200)
  expect(m.network.mock.calls[0][1].headers.get('authorization')).toBeNull()
})

it.each([
  "update messenger_messages set page_id='other'",
  "update messenger_messages set psid='other'",
  "update messenger_messages set direction='out'",
  "update messenger_messages set is_echo=true",
  "update messenger_messages set raw=jsonb_set(raw,'{sender,id}','\"other\"')",
  "update messenger_messages set raw=null,attachments='[{\"type\":\"image\",\"payload\":{}}]'",
  "update messenger_messages set attachments='[]'",
])('refuses a stale link after the original Messenger record changes %#',async sql=>{
  messenger()
  const url=await link()
  await db.exec(sql)
  expect((await read(url)).status).toBe(404)
  expect(m.network).not.toHaveBeenCalled()
})

it('rejects a changed WhatsApp lookup, redirected URL, or changed media type',async()=>{
  const url=await link()
  m.network.mockResolvedValueOnce(Response.json({id:'other',url:file}))
    .mockResolvedValueOnce(Response.redirect('https://outside.test'))
    .mockResolvedValueOnce(Response.json({id:wa.mediaId,url:file,mime_type:'text/html'}))
    .mockResolvedValueOnce(meta())
    .mockResolvedValueOnce(new Response('wrong type',{headers:{'Content-Type':'image/png'}}))
  for (const status of [404,404,415,415]) expect((await read(url)).status).toBe(status)
  expect(m.network).toHaveBeenCalledTimes(5)
})
