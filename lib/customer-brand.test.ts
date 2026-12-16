import { expect, test } from 'vitest'
import { customerReplyUrl, deliveryMessage } from './customer-brand'

test('receipt URLs keep their token on the branded production host', () => {
  expect(customerReplyUrl('Ab123Zxy')).toBe('https://madebymoris.vercel.app/reply/Ab123Zxy')
  expect(customerReplyUrl('a/b')).toMatch(/reply\/a%2Fb$/)
})
test('delivery drafts brand only the template and preserve customer names', () => {
  expect(deliveryMessage('Hi, your order is here.', 'Akmez')).toBe('Made by Moris - Hi Akmez, your order is here.')
  expect(deliveryMessage('Hi, please reply.')).toBe('Made by Moris - Hi, please reply.')
  expect(deliveryMessage('Akmez: your order is here.')).toBe('Made by Moris: your order is here.')
  expect(deliveryMessage('Made by Moris - thank you')).toBe('Made by Moris - thank you')
  expect(deliveryMessage('Call A AKMEZ GROUP LTD')).toContain('A AKMEZ GROUP LTD')
  expect(deliveryMessage('See https://www.akmez.tech/reply/test1234')).toContain(customerReplyUrl('test1234'))
})
