import { describe, expect, it } from 'vitest'
import { parseCardSummary } from './card-summary'

const header = ['Card number', 'Account number', 'Name', 'Product name', 'Ccy', 'Credit limit', 'Utilised amount', 'Available to spend']
const fields = ['444444****1234', '9911111', 'Demo Name', 'VISA', 'MUR', '75,000.00', '78,354.78', '-3,354.78']
const row = fields.join('\t')
const overLimit = { last4: '1234', currency: 'MUR', limit: 7500000, used: 7835478, available: -335478 }

describe('private MCB card summary', () => {
  it.each(['\t', '\n', ' ', '\r\n'])('accepts one masked row with or without header, separated by %j', sep => {
    const text = fields.join(sep)
    expect(parseCardSummary(text)).toStrictEqual(overLimit)
    expect(parseCardSummary(header.join(sep) + '\r\n' + text)).toStrictEqual(overLimit)
  })

  it('accepts quoted CSV and semicolon-separated cells', () => {
    const quoted = fields.map(cell => '"' + cell + '"').join(',')
    expect(parseCardSummary(header.join(',') + '\r\n' + quoted)).toStrictEqual(overLimit)
    expect(parseCardSummary(fields.join(';'))).toStrictEqual(overLimit)
  })

  it('ignores identifiers and returns only the masked suffix and financial figures', () => {
    expect(parseCardSummary(row.replace('444444****1234', '4444 •••• •••• 0012'))).toStrictEqual({ ...overLimit, last4: '0012' })
    expect(parseCardSummary(row.replace('444444****1234', 'XXXX-XXXX-XXXX-0012'))).toStrictEqual({ ...overLimit, last4: '0012' })
  })

  it('accepts just the currency and three figures without inferring a missing card identifier', () => {
    const result = { last4: null, currency: 'MUR', limit: 7500000, used: 250050, available: 7249950 }
    expect(parseCardSummary('MUR 75,000.00 2,500.50 72,499.50')).toStrictEqual(result)
    expect(parseCardSummary('Ccy,Credit limit,Utilised amount,Available to spend\nMUR,75000,2500.50,72499.50')).toStrictEqual(result)
  })

  it('retains the actual available figure even when there might be holds or credits', () => {
    expect(parseCardSummary('USD 10000.10 −0.01 9800.5')).toStrictEqual({
      last4: null, currency: 'USD', limit: 1000010, used: -1, available: 980050,
    })
    expect(parseCardSummary('GBP 0.00 -0.00 0')).toStrictEqual({ last4: null, currency: 'GBP', limit: 0, used: 0, available: 0 })
  })

  it.each([
    '', 'MUR', 'MUR 1000.00 250.00', 'MUR 1000.00 250.00 750.00 11',
    'MUR -1 0 0', 'MUR 00.50 10.00 10.00', 'MUR 4.999 2 2', 'MUR 0.009 0 0',
    'MUR 1e5 2 99998', 'MUR 7,4.00 2 4', 'MUR 12,345,67.23 2 2', 'MUR 500 10 NaN',
    'MUR Infinity 5 4', 'MUR 1000000000000 0 1', 'XYZ 1 2 3', 'MUR 50.00 USD 10.00 40.00',
    'MUR 2000 500 1500\nMUR 4000 500 3500', 'MUR,1000,"250.00,750.00', 'MUR,1,000.00,250,750',
    '444444****1234\t9911111\tDemo Name\tVISA\tMUR\nUSD\t1000\t50\t950',
    '444444****1234 9911111 Demo Name VISA MUR USD 1000 50 950',
    '444444****1234\t9911111\tDemo Name\tVISA\nUSD\t1000\t50\t950',
    row.replace('Demo Name', 'Demo\tName'), row.replace('VISA', 'VISA\t'),
    'MUR 100.00 1.40 98.60 trailing', 'arbitrary words MUR 100.00 1.40 98.60',
    row + '\n' + row, header.join('\t'), fields.join(','), row.replace('444444****1234', '4444440000001234'),
    row.replace('444444****1234', '4444 4400 0000 1234'), row.replace('9911111', '4444440000001234'),
    row.replace('Demo Name', 'OTP'), row.replace('VISA', 'login password'),
    'https://example.test/auth?state=never\n' + row, ' '.repeat(2049) + row,
  ])('fails closed for missing, ambiguous, unrelated or sensitive input %#', text => {
    expect(parseCardSummary(text)).toBeNull()
  })
})
