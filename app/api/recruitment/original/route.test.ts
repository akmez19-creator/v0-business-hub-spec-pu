import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTOPILOT_BUSINESSES as businesses } from '@/lib/inbox-autopilot/contract'
import { RecruitmentError } from '@/lib/recruitment/validation'
import { attachmentRef } from '@/lib/recruitment/attachment-ref'
import { GET } from './route'

const mocks = vi.hoisted(() => ({
  phone: vi.fn(), auth: vi.fn(), actor: vi.fn(), byId: vi.fn(), transaction: vi.fn(), query: vi.fn(),
  messenger: vi.fn(), whatsapp: vi.fn(), markRead: vi.fn(), hydrate: vi.fn(), send: vi.fn(), network: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({auth:{getUser:mocks.auth}}) }))
vi.mock('@/lib/admin-account-panel/server', () => ({ phoneContext:mocks.phone }))
vi.mock('@/lib/recruitment/store', () => ({ actorFor:mocks.actor, byId:mocks.byId, transaction:mocks.transaction }))
vi.mock('@/lib/messenger/cache', async original => ({
  ...await original<typeof import('@/lib/messenger/cache')>(),listCachedMessages:mocks.messenger,
}))
vi.mock('@/lib/messenger/store', () => ({ markMessengerRead:mocks.markRead }))
vi.mock('@/lib/messenger/sync', () => ({ hydrateThread:mocks.hydrate }))
vi.mock('@/lib/whatsapp/store', () => ({ listMessages:mocks.whatsapp, markRead:mocks.markRead }))
vi.mock('@/lib/recruitment/delivery', () => ({ deliver:mocks.send }))

const id = '12345678-1234-4000-8000-123456789000'
const user = {id:'operator', email:'admin@example.test'}
const source = {business:'DBM', contact:'123456789', channel:'whatsapp'}
const db = {query:mocks.query}
const get = (query = 'id='+id) => GET(new Request('https://example.test/api/recruitment/original?'+query))
const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 8, n)).toISOString()
const link = (...indices: number[]) => mocks.query.mockResolvedValue({
  rows: indices.map(n => ({inbound_id:'message-'+n, received:new Date(at(n))})),
})
const wa = (n: number, type = 'text', changes: Record<string, unknown> = {}) => ({
  id:'message-'+n, createdAt:at(n), waId:source.contact, phoneNumberId:businesses.destockage.phoneNumberId,
  direction:'in', type, body:'Applicant '+n, ...changes,
})

beforeEach(() => {
  vi.stubGlobal('fetch', mocks.network)
  mocks.auth.mockResolvedValue({data:{user}})
  mocks.actor.mockResolvedValue({role:'admin'})
  mocks.transaction.mockImplementation((run: (client: typeof db) => Promise<unknown>) => run(db))
  mocks.byId.mockResolvedValue(source)
  mocks.messenger.mockResolvedValue([])
  mocks.whatsapp.mockResolvedValue({messages:[]})
  link(1)
})
afterEach(() => {
  for (const effect of [mocks.markRead, mocks.hydrate, mocks.send, mocks.network]) expect(effect).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

async function expectDenied(status: number, query?: string) {
  const response = await get(query)
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.json()).toEqual({error:'Original messages unavailable.'})
  expect(mocks.messenger).not.toHaveBeenCalled()
  expect(mocks.whatsapp).not.toHaveBeenCalled()
}

describe('Recruitment original conversation access', () => {
  it('requires the signed-in, approved human admin and rejects impersonation before resolving the applicant', async () => {
    mocks.phone.mockResolvedValueOnce(true)
    await expectDenied(403)
    for (const session of [
      {data:{user:null}}, {data:{user},error:{message:'expired'}},
      {data:{user:{...user,app_metadata:{support_view:true}}}},
    ]) {
      mocks.auth.mockResolvedValueOnce(session)
      await expectDenied(401)
    }
    mocks.auth.mockResolvedValueOnce({data:{user:{...user,email:'AI-Agent@akmez.system'}}})
    await expectDenied(403)
    for (const role of ['storekeeper','manager','rider','marketing_agent']) {
      mocks.actor.mockResolvedValueOnce({role})
      await expectDenied(403)
    }
    mocks.actor.mockRejectedValueOnce(new RecruitmentError('Unapproved account',403))
    await expectDenied(403)
    expect(mocks.byId).not.toHaveBeenCalled()
  })

  it('only accepts one application UUID and refuses user-supplied owners, contacts or channels', async () => {
    for (const query of ['', 'id=not-an-id', 'id='+id+'&id='+id, 'id='+id+'&pageId=12345',
      'id='+id+'&contact=12345', 'id='+id+'&channel=messenger']) await expectDenied(400,query)
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it('rejects a missing, manual or unmapped application without exposing internal errors', async () => {
    mocks.byId.mockRejectedValueOnce(new RecruitmentError('Application missing',409))
    await expectDenied(409)
    for (const patch of [{channel:'manual'}, {business:'other'}, {contact:null}, {contact:'not a contact'}]) {
      mocks.byId.mockResolvedValueOnce({...source,...patch})
      await expectDenied(403)
    }
    mocks.query.mockRejectedValueOnce(new Error('private database detail'))
    await expectDenied(503)
  })
})

describe('Recruitment original conversations', () => {
  it('returns only matching unrestricted turns and following replies in the exact business chat', async () => {
    link(1,3,5,6,7)
    mocks.whatsapp.mockResolvedValue({messages:[
      wa(0,'text',{direction:'out',body:'Previous customer thread'}), wa(1),
      wa(2,'text',{direction:'out',status:'failed',body:'Team response',error:'Provider metadata'}),
      wa(3,'text',{createdAt:at(4)}), // Same id, different timestamp
      wa(4,'text',{direction:'out',body:'Unrelated response'}),
      wa(5,'text',{waId:'987654321'}), wa(6,'text',{phoneNumberId:businesses.made_by_moris.phoneNumberId}),
      wa(7), wa(8,'text',{body:'Restricted or unrelated inbound'}), wa(9,'text',{direction:'out'}),
    ]})
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function),true)
    expect(mocks.actor).toHaveBeenCalledExactlyOnceWith(db,user.id)
    expect(mocks.byId).toHaveBeenCalledExactlyOnceWith(db,id)
    expect(mocks.query).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/from recruitment\.turns t\s+where t\.applicant_id=\$1 and t\.channel=\$2 and not t\.restricted .*limit 100$/i),
      [id,'whatsapp',businesses.destockage.phoneNumberId,source.contact],
    )
    expect(mocks.whatsapp).toHaveBeenCalledExactlyOnceWith(source.contact,businesses.destockage.phoneNumberId,100)
    expect(mocks.messenger).not.toHaveBeenCalled()
    expect(await response.json()).toEqual({messages:[
      {direction:'in',at:at(1),text:'Applicant 1',kind:'text',status:null,attachments:[]},
      {direction:'out',at:at(2),text:'Team response',kind:'text',status:'failed',attachments:[]},
      {direction:'in',at:at(7),text:'Applicant 7',kind:'text',status:null,attachments:[]},
    ]})
  })

  it('uses corrected text, reactions and removals and only exposes numeric inbound WhatsApp media through the proxy', async () => {
    mocks.query.mockResolvedValueOnce({rows:[1,2,3,4,5,6,7].map(n=>({
      inbound_id:'message-'+n,received:new Date(at(n)),media:n===5?'12345':n===6?'123/456':'123',
    }))})
    mocks.whatsapp.mockResolvedValue({messages:[
      wa(1,'edit',{editedBody:'Corrected text'}), wa(2,'reaction',{reactionEmoji:'👍'}),
      wa(3,'reaction',{reactionEmoji:''}), wa(4,'revoke',{body:'Removed content'}),
      wa(5,'audio',{mediaId:'12345',mediaMime:'audio/ogg',mediaUrl:'https://example.test/private',body:null}),
      wa(6,'image',{mediaId:'123/456'}), wa(7,'text',{mediaId:'123'}),
      wa(8,'document',{direction:'out',mediaId:'1234'}), wa(9,'external',{direction:'out',body:null}),
    ]})
    const {messages} = await (await get()).json()
    expect(messages).toMatchObject([
      {kind:'Edited message',text:'Corrected text'}, {kind:'Reaction',text:'👍'},
      {kind:'Reaction',text:'Reaction removed'}, {kind:'Removed message',text:''},
      {kind:'audio',text:'',attachmentRef:attachmentRef(id,'whatsapp','message-5',new Date(at(5))),
        attachments:[{type:'audio/ogg',url:expect.stringMatching(new RegExp('^/api/recruitment/attachment[?]id='+id+'&ref=[a-f0-9]{64}&index=0$'))}]},
      {attachments:[]}, {attachments:[]}, {attachments:[]}, {kind:'Delivery status',text:''},
    ])
    expect(JSON.stringify(messages)).not.toMatch(/Removed content|example\.test|mediaUrl|inbox\/whatsapp|message-5/)
    expect(messages.filter((m:{attachmentRef?:string})=>m.attachmentRef)).toHaveLength(1)
  })

  it('labels only the exact outgoing Messenger capture notice, preserving handoffs and ordinary replies', async () => {
    mocks.byId.mockResolvedValue({...source,channel:'messenger',business:'MBM'})
    const text = 'Lead information detected and captured'
    const incoming = {id:'message-1',createdTime:at(1),fromPage:false,text,attachments:[]}
    const outgoing = {...incoming,id:'message-2',createdTime:at(2),fromPage:true}
    mocks.messenger.mockResolvedValue([
      incoming, outgoing,
      {...outgoing,id:'message-3',createdTime:at(3),text:text+'.'},
      {...outgoing,id:'message-4',createdTime:at(4),text:'Your AI agent transferred this chat to you'},
      {...outgoing,id:'message-5',createdTime:at(5),text:'Thank you'},
      {...outgoing,id:'message-6',createdTime:at(6),attachments:[{type:'image',url:null}]},
    ])
    expect((await (await get()).json()).messages).toMatchObject([
      {direction:'in',text,kind:'text'}, {direction:'out',text,kind:'System notice'},
      {direction:'out',text:text+'.',kind:'text'}, {direction:'out',text:'Your AI agent transferred this chat to you',kind:'text'},
      {direction:'out',text:'Thank you',kind:'text'}, {direction:'out',text,kind:'Attachment'},
    ])
    mocks.byId.mockResolvedValue(source)
    mocks.whatsapp.mockResolvedValue({messages:[wa(1),wa(2,'text',{direction:'out',body:text})]})
    expect((await (await get()).json()).messages[1]).toMatchObject({direction:'out',text,kind:'text'})
  })

  it('scopes Messenger by Page and contact, allows only native HTTPS CDN files and excludes other exchanges', async () => {
    mocks.byId.mockResolvedValue({...source,channel:'messenger',business:'MBM'})
    const good = ['https://scontent.fbcdn.net/image.jpg?sig=123','https://lookaside.fbsbx.com/file']
    const bad = [null, 'https://fbcdn.net/file?Access_Token=private', 'invalid', 'http://scontent.fbcdn.net/image', 'https://evilfbcdn.net/image',
      'https://fbcdn.net.example.test/image', 'https://fbcdn.net:8080/file', 'https://user:pass@fbcdn.net/file',
      'https://outside.test/file', 'data:text/plain,hello']
    const incoming = {id:'message-1',createdTime:at(1),fromPage:false,text:'My question',
      attachments:[...good,...bad].map(url => ({type:'image',url,title:'Hidden metadata'}))}
    mocks.query.mockResolvedValueOnce({rows:[{inbound_id:'message-1',received:new Date(at(1)),media:incoming.attachments}]})
    const outgoing = {...incoming,id:'answer',createdTime:at(2),fromPage:true,text:'Team reply'}
    mocks.messenger.mockResolvedValue([incoming,outgoing,{...incoming,id:'unrelated'},outgoing])
    const response = await get()
    expect(mocks.messenger).toHaveBeenCalledExactlyOnceWith(businesses.made_by_moris.pageId,source.contact)
    expect(mocks.whatsapp).not.toHaveBeenCalled()
    const data=await response.json()
    expect(JSON.stringify(data)).not.toMatch(/https:|sig=|Access_Token|fbcdn|Hidden metadata/)
    expect(data).toEqual({messages:[
      {direction:'in',at:at(1),text:'My question',kind:'Attachment',status:null,
        attachmentRef:attachmentRef(id,'messenger','message-1',new Date(at(1))),
        attachments:good.map((_,i) => ({type:'image',url:expect.stringMatching(new RegExp('^/api/recruitment/attachment[?]id='+id+'&ref=[a-f0-9]{64}&index='+i+'$'))}))},
      {direction:'out',at:at(2),text:'Team reply',kind:'Attachment',status:null,attachments:[]},
    ]})
  })
})
