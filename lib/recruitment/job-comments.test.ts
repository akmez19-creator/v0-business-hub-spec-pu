import { beforeEach, expect, it, vi } from 'vitest'
import { withJobComments } from './job-comments'
import { fromComment } from '@/lib/inbox/unified'
import { queueThreads } from '@/lib/inbox-ai-agent/candidates'
import { jobCommentWaiting, jobReviewWaiting, leadWaiting24h } from '@/components/inbox/inbox-behavior'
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

const applyPost = { ...row, id: 'comment', product: 'APPLY NOW', needsReply: true, hidden: false }
const hiringReplies = [
  'Part time available ??', 'Is part-time work possible?', 'Bnjr.. 4 driver private Car. Livraison antier LILE MAURICE.. Can I it\'s my jod..',
  'Hi.please inbox.Have my own car.thanks', 'Part time', 'Full-time only',
  'Hi, please inbox me. I have my own motorcycle.', 'Interested for delivery have own car',
  'I am interested in a delivery driver job and I have my own car',
  'Can I apply as a rider? I have my own van.',
  'Bnjr.. 4 driver private Car. Livraison antier LILE MAURICE.. Can I apply?',
]

it.each(hiringReplies)('recognises a complete job response across both registered ad and post IDs · %#',async message=>{
  const post = { ...applyPost, message }
  const ad = { ...post, postId: '999', adId: '202' }
  const result = await withJobComments([post, ad])
  for (const c of result) {
    expect(c.jobAdComment).toBe(true)
    expect(c.jobAdReview).toBeUndefined()
    expect(c.jobCommentAnswered).toBeUndefined()
    expect(jobCommentWaiting(fromComment(c))).toBe(true)
    expect(leadWaiting24h(fromComment(c), Date.parse(row.createdTime))).toBe(false)
  }
  expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^select /))
})

it.each(hiringReplies)('separates missing job source proof without claiming a public reply · %#', async message=>{
  const { jobCommentOverview } = await import('./job-comments')
  const post = { ...applyPost, message, postId: '999' }
  const cases = [post, { ...post, product: '', adName: 'APPLY NOW' },
    { ...post, product: '', campaignName: 'MBM - Delivery Rider - 1' }]
  const result = await withJobComments(cases)
  for (const c of result) {
    expect(c.jobAdReview).toBe(true)
    expect(c.jobAdComment).toBeUndefined()
    expect(c.jobCommentAnswered).toBeUndefined()
  }
  expect(jobCommentOverview(cases, ['101'], 'admin')).toEqual([])
  expect(jobCommentOverview([post], ['999'], 'admin')).toMatchObject([{text: message, answered: false}])
})

it('an explicit organic application can go to checks, a shift or vehicle alone cannot', async () => {
  const organic = { ...row, postId: '999' }
  const result = await withJobComments([
    { ...organic, message: 'Interested for delivery have own car' },
    { ...organic, message: 'Can I apply as a rider? I have my own van.' },
    { ...organic, message: 'Part time' },
    { ...organic, message: 'Hi.please inbox.Have my own car.thanks' },
    { ...organic, message: 'APPLY NOW' },
  ])
  expect(result.map(c => !!c.jobAdReview)).toEqual([true,true,false,false,false])
  expect(result.every(c => !c.jobAdComment)).toBe(true)
})

it.each(['Hi.please inbox.Have my own car.thanks', 'Part time'])(
  'does not let an ad title override a catalogue link, customer context, or a different page · %#',async message=>{
    const post = { ...applyPost, message }
    const mixed = [
      { ...post, productId: 'car' }, { ...post, product: 'Car cleaner' },
      { ...post, fromPage: true }, { ...post, postId: '999_101' }, { ...post, pageId: '11111' },
      { ...post, postId:'999', adName: 'Apply now', productId: 'fan' },
    ]
    expect(await withJobComments(mixed)).toEqual(mixed)
  })

it.each(['Hi.please inbox.Have my own car. Cancel order', 'Part time. Do you deliver to Curepipe?',
  'Hi.please inbox.Have my own car …', 'Part time ...', 'Apply now to buy a car', 'I have my own car for sale',
  'Bnjr.. 4 driver private Car. Livraison antier LILE MAURICE.. Can …', 'Please inbox. I have my own car. Need a wallet',
  'My driver is only part time', 'I am not interested in a driver job', 'Can I apply as a rider? I need a refund.',
  'Part time 🚫', 'Cancel my order', 'My delivery is late', 'I want 2'])(
  'keeps an incomplete or mixed comment in customer replies, including on a later turn · %#', async message=>{
    const response = {id:'r',message,createdTime:'2026-12-26T10:33:00Z',from:null,fromPage:false}
    const rows = [applyPost, {...applyPost,postId:'999'}].flatMap(post=>[
      {...post,message}, {...post,message:'Part time',replies:[response]},
    ])
    expect(await withJobComments(rows)).toEqual(rows)
  })

it('requires a later reply before closing and reopens a new job question under each source strength', async () => {
  const sent = {id:'r',message:'Please check your inbox.',createdTime:'2026-12-26T10:33:00Z',from:null,fromPage:true}
  const next = {...sent,id:'s',fromPage:false,createdTime:'2026-12-26T10:34:00Z',message:'Part time'}
  for (const postId of ['999','101']) {
    const c = { ...applyPost, postId, message:hiringReplies[0] }
    const result = await withJobComments([{...c,replies:[sent]}, {...c,replies:[sent,next]}])
    expect(result.map(x=>!!x.jobCommentAnswered)).toEqual([true,false])
    expect(result.every(x=>postId==='999' ? x.jobAdReview : x.jobAdComment)).toBe(true)
  }
})

it.each(['Hi.please inbox.Have my own car.thanks','Part time'])(
  'keeps job comments and checks visible outside the Sales draft queue · %#', async message => {
    const post = { ...applyPost, message }
    const comments = await withJobComments([
      post, { ...post, id: 'check', postId: '999' },
      { ...post, id: 'sale', message: 'I want 2' },
    ])
    const now = Date.parse(post.createdTime)
    const [registered, check, sale] = comments.map(fromComment)
    expect([registered,check,sale].map(jobCommentWaiting)).toEqual([true,false,false])
    expect([registered,check,sale].map(jobReviewWaiting)).toEqual([false,true,false])
    expect([registered,check,sale].map(r => leadWaiting24h(r,now))).toEqual([false,false,true])
    const queued = queueThreads({ messenger:{}, whatsapp:{}, comments:{comments}, marks:{}, stars:{} },now)
    expect(queued.map(c => c.thread.nativeId)).toEqual(['sale'])
  })

it('respects hidden and answered checks and reopens them only for a later public question', async () => {
  const p = { ...applyPost, message: 'Part time', postId: '999' }
  const sent = {id:'r',message:'Please check your inbox.',createdTime:'2026-12-26T10:33:00Z',from:null,fromPage:true}
  const next = {...sent,id:'s',fromPage:false,createdTime:'2026-12-26T10:34:00Z',message:hiringReplies[0]}
  // The cache marks a comment answered after *any* Page reply, even an older one.
  const comments = await withJobComments([
    { ...p, id:'hidden', hidden:true },
    { ...p, id:'replied', needsReply:false, replies:[sent] },
    { ...p, id:'reopened', needsReply:false, replies:[sent,next] },
  ])
  const now = Date.parse(next.createdTime)
  const threads = comments.map(fromComment)
  expect(threads.map(jobReviewWaiting)).toEqual([false,false,true])
  expect(threads.some(r => leadWaiting24h(r,now))).toBe(false)
  expect(queueThreads({ messenger:{}, whatsapp:{}, comments:{comments}, marks:{}, stars:{} },now)).toEqual([])
})

it('keeps a mixed hiring and selling question with customers even on an Apply Now post', async () => {
  const post={...applyPost,message:'Are you hiring or selling??'}
  const mixed={...post,message:'Are you hiring or selling the fan?'}
  const followup={...post,replies:[{id:'r',fromPage:false,from:null,message:'Where is my delivery?',createdTime:post.createdTime}]}
  const rows=await withJobComments([post,mixed,followup])
  expect(rows).toEqual([post,mixed,followup])
})

it.each(['Hi is part time avaible?', 'I,m interessted'])('requires a registered source for a complete short reply · %s', async message=>{
  const post={...row,message}
  const [verified,named,unlinked,mixed] = await withJobComments([post,
    {...post,postId:'999',adName:'Delivery Rider'}, {...post,postId:'999'}, {...post,message:message+' Are you hiring or selling??'}])
  expect(verified.jobAdComment).toBe(true)
  expect([named,unlinked,mixed].every(c=>!c.jobAdComment && !c.jobAdReview)).toBe(true)
})
