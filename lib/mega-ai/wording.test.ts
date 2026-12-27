import { expect, it } from 'vitest'
import { additionalWording, normalizeWording, type Wording } from './wording'

const sample: Wording = {
  sales: ['can i buy 2', "j'aimerais l'acheter"],
  rider: ['je voudrais être coursier', 'mo le travay kom livreur', 'part-time job'],
}

it('only matches a complete canonical sentence in the correct reviewed area', () => {
  expect(additionalWording('sales', ' CAN    I buy 2 ?! ', sample)).toBe(true)
  expect(additionalWording('rider', 'can i buy 2', sample)).toBe(false)
  expect(additionalWording('sales', 'can i buy 2 tomorrow', sample)).toBe(false)
  expect(additionalWording('sales', 'no can i buy 2', sample)).toBe(false)
  expect(additionalWording('sales', 'J’aimerais l’acheter.', sample)).toBe(true)
  expect(additionalWording('rider', 'JE VOUDRAIS E\u0302TRE COUrSIER!', sample)).toBe(true)
  expect(additionalWording('rider', 'mo le travay\u00a0kom livreur', sample)).toBe(true)
  expect(additionalWording('rider', 'part-time job', sample)).toBe(true)
  expect(additionalWording('sales', 'Can I buy 2?', { sales: [], rider: [] })).toBe(false)
})

it.each(['', '?', '4', '1 2', 'can i buy 23', 'can i buy #2', 'can i buy 2 3',
  'can i buy\n2', 'can i buy 2\r', 'can i buy 2\u200b', 'can i buy 2....',
  'https://example.test', 'part--time', 'want. work', 'abc123', 'phone 54321234',
  'a'.repeat(101), ' '.repeat(160) + 'can i buy 2', 'buy\t2', 'can i buy 2;'])(
  'does not turn unsupported input %j into an approved phrase', value => {
    expect(normalizeWording(value)).toBe('')
    expect(additionalWording('sales', value, sample)).toBe(false)
  },
)
