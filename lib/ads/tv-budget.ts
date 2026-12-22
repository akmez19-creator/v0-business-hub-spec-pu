import { USD_TO_RS } from './currency'

export type BudgetCurrency = 'USD' | 'Rs'
export type BudgetField = 'daily_budget' | 'lifetime_budget'
export type BudgetSource = Partial<Record<BudgetField, string | null>>

export function campaignBudget(source: BudgetSource) {
  const lifetime = Number(source.lifetime_budget || 0)
  const daily = Number(source.daily_budget || 0)
  if (![lifetime, daily].every(value => Number.isSafeInteger(value) && value >= 0)
    || (lifetime > 0) === (daily > 0)) return null
  const field: BudgetField = daily ? 'daily_budget' : 'lifetime_budget'
  return { field, expectedCents: daily || lifetime }
}

// No parseFloat truncation, separators, exponents, silently rounded USD or negative additions.
// Rupees are an entry convenience. Meta always receives an absolute USD-cent budget.
export function budgetPreview(source: BudgetSource, input: string, currency: BudgetCurrency) {
  const budget = campaignBudget(source)
  const value = input.trim().replace(',', '.')
  if (!budget || !/^(?:\d+|\d*\.\d{1,2})$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const minor = Number(whole + fraction.padEnd(2, '0'))
  if (!Number.isSafeInteger(minor) || minor <= 0) return null
  const amountCents = currency === 'USD' ? minor : Math.round(minor / USD_TO_RS)
  const nextCents = budget.expectedCents + amountCents
  if (!amountCents || !Number.isSafeInteger(nextCents)) return null
  return { ...budget, amountCents, nextCents }
}
