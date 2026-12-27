import { beforeEach, expect, it, vi } from 'vitest'
import { withJobComments } from './job-comments'
import { fromComment } from '@/lib/inbox/unified'
import { jobCommentWaiting, leadWaiting24h } from '@/components/inbox/inbox-behavior'
import { AUTOPILOT_BUSINESSES as brands } from '@/lib/inbox-autopilot/contract'

const connect = vi.hoisted(() => vi.fn())
vi.mock('server-only', () => ({}))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: connect }))

const pageId = brands.made_by_moris.pageId
const row = { pageId, createdTime: '2026-12-26T10:30:00Z', postId: pageId + '_101', fromPage: false, replies: [], message: 'Details please' }
const end = vi.fn(async () => {})
const query = vi.fn(async () => ({ rows: [{ ids: ['101', '202'] }] }))
beforeEach(() => {
  vi.clearAllMocks()
  connect.mockResolvedValue({ query, end })
})

it('requires a known business and an exact recruitment source, and only adds a display hint', async () => {
  const rows = [row, { ...row, postId: '101' }, { ...row, adId: '202', postId: '999' },
    { ...row, postId: '999', adName: 'MBM - Delivery Rider - 1' },
    { ...row, pageId: '123', adId: '202' }, { ...row, postId: '999_101' },
    { ...row, productId: 'item' }, { ...row, fromPage: true },
    { ...row, postId: '999', adName: 'MBM Delivery Rider Helmet' },
    { ...row, postId: '999', adId: '2021', adName: 'APPLY NOW' }]
  const result = await withJobComments(rows)
  expect(result.map(r => !!r.jobAdComment)).toEqual([true,true,true,true,false,false,false,false,false,false])
  expect(result[0]).toEqual({ ...row, jobAdComment: true })
  expect(query).toHaveBeenCalledOnce()
  expect(end).toHaveBeenCalledOnce()
  expect(row).not.toHaveProperty('jobAdComment')
})

it.each(['Detail plz', 'Hi Made By Moris please can I have more details?', 'Interested',
  'I am interested and I have my own car', 'Have car licence\nAnd own car',
  'Salut, j’ai ma voiture et je suis intéressé', 'I want to apply for a job',
  'Mo anvi vinn livreur', 'Can I get more info on this?'])('separates clear job-ad responses · %s', async message => {
  expect((await withJobComments([{...row,message}]))[0].jobAdComment).toBe(true)
})

it.each(['', 'Are you hiring or selling??', 'I want a job and my order is late', 'Interested in a fan',
  'Details of the price please', 'My job is in town', 'Not interested', 'Cancel my order',
  'Job? My item is damaged', 'I want 2', 'Where is my rider?', '👍', 'Please call me', 'Can I apply glue?'])(
  'keeps customer requests, mixed and uncertain comments in the usual list · %s', async message => {
    expect((await withJobComments([{...row,message}]))[0].jobAdComment).toBeUndefined()
  })

it('keeps the whole public thread visible if a later reply raises a sales question', async () => {
  const c = { ...row, replies: [{ id:'reply', createdTime:'', from:null, fromPage:false, message:'Is my order coming?' }] }
  expect(await withJobComments([c])).toEqual([c])
})

it('requires a real later response and reopens a follow-up even after an earlier answer', async () => {
  const repliedAt = '2026-12-26T10:32:00Z'
  const reply = { id:'re', createdTime:repliedAt, from:null, fromPage:true, message:'We have sent the details' }
  const latest = {...reply, fromPage:false, message:'How can I apply?', createdTime:'2026-12-26T10:33:00Z'}
  const result = await withJobComments([row, {...row, repliedAt}, {...row, replies:[reply]},
    {...row,repliedAt,replies:[reply,latest]}, {...row, repliedAt:row.createdTime}, {...row, hidden:true}])
  expect(result.every(r => r.jobAdComment)).toBe(true)
  expect(result.map(r => !!r.jobCommentAnswered)).toEqual([false,true,true,false,false,false])
})

it('never loses comments when recruitment is unavailable', async () => {
  query.mockRejectedValueOnce(new Error('unavailable'))
  expect(await withJobComments([row])).toEqual([row])
  expect(end).toHaveBeenCalledOnce()
  connect.mockRejectedValueOnce(new Error('offline'))
  expect(await withJobComments([row])).toEqual([row])
})

it('uses the same job comment snapshot for both roles without sharing personal details',async()=>{
  const {jobCommentOverview}=await import('./job-comments')
  const item={...row,id:'comment-id',hidden:false,message:'Interested in a driver job 5000 9999'}
  const list=[item,{...item,id:'order',message:'Cancel my order'}]
  expect(jobCommentOverview(list,['101'],'admin')).toEqual([{
    id:'comment-id',at:row.createdTime,text:'Interested in a driver job [hidden]',business:'MBM',answered:false,hidden:false,
  }])
  expect(jobCommentOverview(list,['101'],'storekeeper')).toEqual([{
    id:'0',at:'',text:'',business:'',answered:false,hidden:false,
  }])
})

it.each(['APPLY NOW', 'Hello! Can I apply now?', 'Apply now as a delivery rider'])(
  'routes the exact job ad or post button to Job comments and keeps it waiting · %s', async message => {
    const post = {...row, id:'thread', message, adName:'APPLY NOW', needsReply:true}
    const ad = {...post, postId:'999', adId:'202'}
    const results = await withJobComments([post,ad,{...post,postId:'101'}])
    for (const item of results) {
      const thread = fromComment(item)
      expect(jobCommentWaiting(thread)).toBe(true)
      expect(leadWaiting24h(thread, Date.parse(post.createdTime))).toBe(false)
      expect(item.jobCommentAnswered).toBeUndefined()
    }
  })

it('requires registration for button text and keeps customer replies on a recruitment post visible', async () => {
  const post={...row,message:'Apply now',adName:'APPLY NOW'}
  const rows=[{...post,postId:'102'}, {...post,postId:'2020',adName:'Delivery Rider'}, {...post,postId:'999_101'},
    {...post,productId:'fan'}, {...post,message:'Apply now for the rider job, I also want a fan'},
    {...post,message:'Apply now to buy a fan'}, {...post,message:'How to apply now the glue?'},
    {...post,replies:[{id:'r',message:'I want two',createdTime:post.createdTime,fromPage:false,from:null}]}]
  expect(await withJobComments(rows)).toEqual(rows)
})

const shortJobReplies=[
  'Hi there..please inbox your conditions', 'Interested i have my motorcycle', 'Interested. Details plz',
  'Interesting i have my own car', "I'm interested. I have my own car. Thks", 'bonjou r jai ma noto',
]
it.each(shortJobReplies)('uses a registered hiring source for a short public reply · %#',async message=>{
  const post={...row,message,adName:'Delivery Rider'}
  const ad={...post,postId:'999',adId:'202'}
  const result=await withJobComments([post,ad,{...post,postId:'101'}])
  for (const item of result) expect(item).toMatchObject({jobAdComment:true})
  expect(result.every(item=>!item.jobCommentAnswered)).toBe(true)
  const unknown=[{...post,postId:'1001'},{...ad,adId:'2020'},{...post,postId:'999_101'},
    {...ad,productId:'fan'},{...post,fromPage:true},{...post,pageId:'wrong'}]
  expect(await withJobComments(unknown)).toEqual(unknown)
  expect(query).toHaveBeenCalledTimes(2)
  for (const call of [1,2]) expect(query).toHaveBeenNthCalledWith(call,expect.stringMatching(/^select /))
})
it.each(['Are you hiring or selling??','Bnjr.. 4 driver private Car. Livraison antier LILE MAURICE.. Can …',
  'Interested. Details plz for the glue','Interesting','Hi there..please inbox your conditions for delivery',
  'I’m interested. I have my own car. My order is late','bonjou r jai ma noto a vendre','Interested i have my motorcycle but need a helmet',
  'Interesting i have my own car 🚫', 'Not interested. Details plz'])(
  'leaves uncertain or mixed public messages with customers, including as follow-ups · %#',async message=>{
    const reply={id:'reply',createdTime:'2026-12-26T10:32:00Z',from:null,fromPage:false,message}
    const rows=[{...row,message},{...row,message:shortJobReplies[1],replies:[reply]}]
    expect(await withJobComments(rows)).toEqual(rows)
  })
