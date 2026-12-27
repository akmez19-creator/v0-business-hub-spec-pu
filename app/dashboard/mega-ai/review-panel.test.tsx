import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { replay } from '@/lib/mega-ai/replay'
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
