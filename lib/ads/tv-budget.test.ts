import { expect, it } from 'vitest'
import { budgetPreview, campaignBudget } from './tv-budget'

const life = { lifetime_budget:'1789', daily_budget:'0' }
it('adds exact cents to the full lifetime budget independently of remaining funds or days', () => {
  expect(budgetPreview(life,'5.21','USD')).toEqual({field:'lifetime_budget', expectedCents:1789, amountCents:521, nextCents:2310})
})
it('supports daily amounts and comma decimal keyboards', () => {
  expect(budgetPreview({daily_budget:'125'},',29','USD')).toEqual({field:'daily_budget', expectedCents:125, amountCents:29, nextCents:154})
})
it('converts local amounts to the nearest USD cent and rejects sub-cent changes', () => {
  expect(budgetPreview(life,'575','Rs')?.amountCents).toBe(1000)
  expect(budgetPreview(life,'500','Rs')?.amountCents).toBe(870)
  expect(budgetPreview(life,'0.01','Rs')).toBeNull()
})
it.each(['','0','0.00','-2','1e3','$5','1,000','5.124','22.','Infinity','5 6','3012345678999999'])('rejects malformed or unsafe amount %s', value=>{
  expect(budgetPreview(life,value,'USD')).toBeNull()
})
it.each([{}, {daily_budget:'1.3'}, {lifetime_budget:'100',daily_budget:'100'}, {daily_budget:'-1'}])('rejects ambiguous campaign budget %o', source=>{
  expect(campaignBudget(source)).toBeNull()
})
