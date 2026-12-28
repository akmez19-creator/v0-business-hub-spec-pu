import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { replay } from '@/lib/mega-ai/replay'
import { changedSince, LiveChoice, LiveRules, RecheckOption, selectWording, wordingRequest, type useLiveWording } from './live-wording'
import type { RuleView, LiveRule } from '@/lib/mega-ai/live-wording'
import { ReviewPanel } from './review-panel'

const sample=(sales:string[])=>replay({
  sales:sales.map((text,i)=>({text,key:'private-key-'+i,held:true,source:'sales'})),rider:[],salesLimited:true,riderLimited:false,
},new Date('2026-12-27T10:00:00Z'))
it('clearly separates dry run counts from an issued approval or send',()=>{
  const html=renderToStaticMarkup(<ReviewPanel report={sample(['Can I buy one?', 'CAN I BUY ONE!', 'some private text'])} access={null}/>)
  for (const label of ['Review 1 with Astra','Ready for review','Changed','Inspect exact software change',
    'No messages are sent','This sample reached the limit for Sales','0 now','2 proposed','lib/mega-ai/wording.ts']) {
    expect(html.toLowerCase()).toContain(label.toLowerCase())
  }
  expect(html).not.toMatch(/private-key|some private text|Approve for release|Download patch/)
})
it('keeps ineligible examples out of the model workflow and reports denied access honestly',()=>{
  const html=renderToStaticMarkup(<ReviewPanel report={sample(['Can I buy one?'])} access="denied"/>)
  expect(html).toContain('More evidence needed')
  expect(html).toContain('Model lookup was denied')
  expect(html).toContain('Example only')
  expect(html).not.toMatch(/with Astra|Approve for release|Download patch/)
})

const proof='signed-review-proof'
const first:LiveRule={id:'private-id',area:'sales',phrase:'can i buy one',activatedAt:'2026-12-27T12:00:00Z'}
const live:RuleView={revision:'v2',active:[first],recent:[]}
const empty:RuleView={revision:'v1',active:[],recent:[]}
const inactive:RuleView={revision:'v3',active:[],recent:[{...first,revokedAt:'2026-12-27T12:30:00Z'}]}
type Controls=ReturnType<typeof useLiveWording>
const controls=(view:RuleView,change:Controls['change']=null):Controls=>({
  view,change,stale:false,notice:null,busy:null,undo:vi.fn(),run:vi.fn(),cancel:vi.fn(),
})
const eligible=sample(['Can I buy one?', 'Can I buy one?', 'Can I buy two?', 'Can I buy two?'])
const p=eligible.candidates[0]
const signal=new AbortController().signal
afterEach(()=>vi.unstubAllGlobals())

it('deep links to supported proposals only and keeps live rules available without history',()=>{
  const report=sample(['Can I buy one?','Can I buy one?','I would like to buy one','I would like to buy one'])
  const html=(initialId:string)=>renderToStaticMarkup(<ReviewPanel report={report} access={null} initialId={initialId}/>)
  const [a,b,c]=report.candidates
  expect(a.supported&&b.supported&&!c.supported).toBe(true)
  expect(html(b.id)).toContain('>'+b.title+'</h2>')
  expect(html(c.id)).toContain('>'+a.title+'</h2>')
  expect(html('unknown')).toContain('>'+a.title+'</h2>')
  const noHistory=renderToStaticMarkup(<ReviewPanel access={null} report={null}/>)
  expect(noHistory).toContain('Live wording')
  expect(noHistory).toContain('Message history unavailable')
  expect(noHistory).not.toContain('No extra phrases are active')
})

it('requires a supported, recommended and inactive phrase belonging to this exact comparison',()=>{
  expect(selectWording(eligible,p,null,first.phrase,empty)).toBeNull()
  expect(selectWording(eligible,p,proof,'can i buy 2',empty)).toBeNull()
  expect(selectWording(eligible,p,proof,first.phrase,live)).toBeNull()
  expect(selectWording(eligible,p,proof,first.phrase,null)).toBeNull()
  const insufficient=sample(['Can I buy one?'])
  expect(selectWording(insufficient,insufficient.candidates[0],proof,first.phrase,empty)).toBeNull()
  expect(selectWording(insufficient,p,proof,first.phrase,empty)).toBeNull()
  expect(renderToStaticMarkup(<LiveChoice controls={controls(empty)} report={eligible} p={p}/>)).toBe('')
  const html=renderToStaticMarkup(<LiveChoice controls={controls(live)} report={eligible} p={p} proof={proof}/>)
  expect(html).toContain('Active · Manage')
  expect(html).not.toContain('value="can i buy one"')
  expect(html).toContain('value="can i buy two"')
  expect(html).toContain('Review and activate')
  expect(html).not.toContain('Recheck existing holds')
  expect(html).not.toContain('Activate this phrase')
})

it('prepares one phrase without activating it and requires a second confirmation to send the ticket',async()=>{
  const selection=selectWording(eligible,p,proof,first.phrase,empty)!
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json(empty))
    .mockResolvedValueOnce(Response.json({ticket:'server-ticket'})).mockResolvedValueOnce(Response.json(live))
  vi.stubGlobal('fetch',fetcher)
  expect(await wordingRequest({action:'list'},signal)).toEqual({view:empty})
  expect(fetcher).toHaveBeenCalledWith('/api/mega-ai/wording',expect.objectContaining({method:'GET',credentials:'same-origin',mode:'same-origin',cache:'no-store'}))
  const prepared=await wordingRequest({...selection,action:'prepare'},signal)
  expect(fetcher).toHaveBeenCalledTimes(2)
  const [url,request]=fetcher.mock.calls[1]
  expect(url).toBe('/api/mega-ai/wording')
  expect(request).toMatchObject({method:'POST',cache:'no-store',mode:'same-origin'})
  expect(JSON.parse(request.body)).toEqual({action:'prepare',phrase:first.phrase,includeHeld:false,id:p.id,proof,version:eligible.version,until:eligible.until,revision:'v1'})
  if (!('change' in prepared) || prepared.change.action!=='activate') throw Error('Expected confirmation')
  const html=renderToStaticMarkup(<LiveChoice controls={controls(empty,prepared.change)} report={eligible} p={p} proof={proof}/>)
  for (const label of ['Activate this phrase','Cancel','which product','MBM and DBM','after activation','4 matching holds','0 conflicts']) expect(html).toContain(label)
  expect(html).toContain('Existing holds stay unchanged')
  expect(html).not.toMatch(/signed-review-proof|server-ticket|can i buy two|Download patch/)
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(await wordingRequest({...prepared.change,confirmed:true},signal)).toEqual({view:live})
  expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({...selection,action:'activate',ticket:'server-ticket',confirmed:true})
})

it('allows separate undo without a proposal, payment, review proof or download',async()=>{
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json(inactive))
  vi.stubGlobal('fetch',fetcher)
  const pending={action:'undo' as const,ruleId:first.id,revision:live.revision}
  const initial=renderToStaticMarkup(<LiveRules controls={controls(live)}/>)
  expect(initial).toContain('Undo can i buy one')
  expect(initial).not.toMatch(/Confirm undo|private-id/)
  const html=renderToStaticMarkup(<LiveRules controls={controls(live,pending)}/>)
  expect(html).toContain('Confirm undo')
  expect(html).toContain('stops new and waiting uses')
  expect(html).toContain('Replies already sending can finish')
  expect(fetcher).not.toHaveBeenCalled()
  expect(await wordingRequest({...pending,confirmed:true},signal)).toEqual({view:inactive})
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({action:'undo',ruleId:first.id,revision:'v2',confirmed:true})
  const after=renderToStaticMarkup(<LiveRules controls={controls(inactive)}/>)
  expect(after).toContain('Recently turned off')
  expect(after).not.toMatch(/Confirm undo|Undo can i buy one/)
})

it.each([403,409,503])('does not retry failed live writes or display server details for status %i',async status=>{
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json({error:'Never show this text'},{status}))
  vi.stubGlobal('fetch',fetcher)
  const result=await wordingRequest({action:'undo',ruleId:first.id,revision:'v2',confirmed:true},signal)
  expect(result).toHaveProperty('error')
  expect(JSON.stringify(result)).not.toContain('Never show this text')
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('does not treat missing tickets, unexpected text or unchanged revisions as success',async()=>{
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json({ticket:''}))
    .mockResolvedValueOnce(Response.json({...live,active:[{...first,phrase:'unapproved text'}]}))
    .mockResolvedValueOnce(Response.json(live))
  vi.stubGlobal('fetch',fetcher)
  const selection=selectWording(eligible,p,proof,first.phrase,empty)!
  expect(await wordingRequest({...selection,action:'prepare'},signal)).toHaveProperty('error')
  expect(await wordingRequest({action:'list'},signal)).toHaveProperty('error')
  expect(await wordingRequest({action:'undo',ruleId:first.id,revision:'v2',confirmed:true},signal)).toHaveProperty('error')
})

it('requires a new comparison after a change and leaves undo independent',()=>{
  expect(changedSince('2026-12-27T11:59:00Z',live)).toBe(true)
  expect(changedSince('2026-12-27T12:30:00Z',inactive)).toBe(true)
  expect(changedSince('2026-12-27T13:00:00Z',inactive)).toBe(false)
  const expired={...controls(live),stale:true}
  const html=renderToStaticMarkup(<LiveChoice controls={expired} report={eligible} p={p} proof={proof}/>)
  expect(html).toContain('Refresh comparison')
  expect(html).not.toMatch(/Review and activate|Activate this phrase/)
  expect(renderToStaticMarkup(<LiveRules controls={expired}/>)).toContain('Undo can i buy one')
})
it('links to full case review and keeps live settings when no candidates exist',()=>{
  const report={...eligible,candidates:[]}
  const html=renderToStaticMarkup(<ReviewPanel report={report} access={null}/>)
  expect(html).toContain('Open full case review')
  expect(html).toContain('two separate held conversations')
  expect(html).toContain('Live wording')
  expect(html).not.toContain('Review and activate')
})

it('binds the optional existing-hold choice to the exact phrase, preparation and activation',async()=>{
  const selection=selectWording(eligible,p,proof,first.phrase,empty,true)!
  expect(selectWording(eligible,p,proof,'can i buy two',empty)?.includeHeld).toBe(false)
  const initial=renderToStaticMarkup(<RecheckOption checked={false} disabled={false} onChange={vi.fn()}/>)
  expect(initial).toContain('Recheck existing holds')
  expect(initial).not.toContain('checked=')
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json({ticket:'ticket-for-held'}))
    .mockResolvedValueOnce(Response.json({...live,active:[{...first,includeHeld:true}]}))
  vi.stubGlobal('fetch',fetcher)
  const step=await wordingRequest({...selection,action:'prepare'},signal)
  if (!('change' in step) || step.change.action!=='activate') throw Error('Expected confirmation')
  const html=renderToStaticMarkup(<LiveChoice controls={controls(empty,step.change)} report={eligible} p={p} proof={proof}/>)
  expect(html).toContain('Recheck existing holds')
  expect(html).toContain('one clarification per verified matching private first enquiry')
  expect(html).toContain('Already answered chats are skipped')
  expect(html).not.toMatch(/Existing holds stay unchanged|type="checkbox"/)
  expect(await wordingRequest({...step.change,confirmed:true},signal)).toHaveProperty('view')
  const bodies=fetcher.mock.calls.map(([,options])=>JSON.parse(options.body))
  expect(bodies).toEqual([{...selection,action:'prepare'},{...selection,action:'activate',ticket:'ticket-for-held',confirmed:true}])
})
