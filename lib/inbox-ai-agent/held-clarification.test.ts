import { describe, expect, it } from 'vitest'
import { directPriceRequest, heldClarification } from './held-clarification'

const opening = { reason: 'sales_offer_unverified', texts: ['Price?'], product: null, prior: null, attachment: false }
const area = { ...opening, reason: 'locality_unmatched', texts: ['Do you deliver?'], prior: 'Bath Mat is Rs 399. Free delivery.', product: 'Bath Mat' }
const media = { ...area, reason: 'attachment_unread', attachment: true, texts: [''] }

describe('held sales clarifications', () => {
  it.each([
    [['How much?'], 'Which product are you asking about?'],
    [['How much is this one please?'], 'Which product are you asking about?'],
    [['Bonjour, quel est le prix ?', 'SVP'], 'Quel produit vous intéresse ?'],
    [['J’aimerais avoir plus d’informations sur ce produit.'], 'Quel produit vous intéresse ?'],
    [['Can I get more information about this product?'], 'Which product are you asking about?'],
    [['Ki prix svp?'], 'Ki prodwi ki interes ou ?'],
    [['Bonzour', 'Sa kout komie?'], 'Ki prodwi ki interes ou ?'],
  ] as const)('asks only for the missing product for %s', (texts, text) => {
    for (const reason of ['sales_offer_unverified', 'product_unmatched', 'reply_rejected', 'no_draft']) {
      expect(heldClarification({ ...opening, reason, texts: [...texts] })).toEqual({ kind: 'product', text })
    }
  })

  it.each([
    [['Hello!', 'Can I get more info on this?'], 'Are you asking about a product or about working as a delivery rider?'],
    [['Can I get more information?'], 'Are you asking about a product or about working as a delivery rider?'],
    [['Bonjour ! Est-ce que je peux avoir plus d’informations à ce sujet ?'], 'Votre question concerne un produit ou un emploi de livreur ?'],
    [['Mo kapav gagn plis info lor sa?'], 'Ou pe demann lor enn prodwi ouswa lor travay kouma livreur ?'],
  ] as const)('checks the topic for an unlinked opening %s', (texts, text) => {
    expect(heldClarification({ ...opening, texts: [...texts] })).toEqual({ kind: 'topic', text })
    expect(heldClarification({ ...opening, texts: [...texts], prior: text })).toBeNull()
  })

  it('distinguishes a verified product enquiry from a price request or a greeting', () => {
    const known = { ...opening, product: 'Bath Mat' }
    for (const reason of ['sales_offer_unverified', 'no_draft', 'reply_rejected']) {
      expect(heldClarification({ ...opening, reason, texts: ['More info?'] })?.kind).toBe('topic')
      expect(heldClarification({ ...known, reason, texts: ['More info?'] })).toEqual({
        kind: 'interest', text: 'What would you like to know about this product?',
      })
      expect(heldClarification({ ...known, reason, texts: ['Je suis intéressée'] })?.text).toBe('Que souhaitez-vous savoir sur ce produit ?')
      expect(heldClarification({ ...known, reason, texts: ['Mo interese'] })?.text).toBe('Ki ou ti pou kontan kone lor sa prodwi-la ?')
      for (const text of ['Hi!', 'Thanks', 'Price?', 'Still available?', 'I want one']) {
        expect(heldClarification({ ...known, reason, texts: [text] })).toBeNull()
      }
    }
    expect(heldClarification({ ...known, reason: 'product_unmatched', texts: ['More info?'] })).toBeNull()
    for (const text of ['Hi!', 'Thanks', 'I want one', 'Price 🙅', 'Price не', 'Price 0', 'Price & offer']) {
      expect(heldClarification({ ...opening, texts: [text] })).toBeNull()
    }
  })

  it('requires a verified product discussed in the last message for area questions', () => {
    expect(heldClarification(area)).toEqual({ kind: 'locality', text: 'Which town or village should we deliver to?' })
    expect(heldClarification({ ...area, texts: ['Livrez-vous ?'] })?.text).toBe('Dans quelle localité souhaitez-vous la livraison ?')
    expect(heldClarification({ ...area, texts: ['Eski zot fer livrezon?'] })?.text).toBe('Ki landrwa pou livre ou ?')
    expect(heldClarification({ ...area, texts: ['Bois Chéri'] })?.text).toBe('Which delivery area do you mean, Bois Cheri Moka or Bois Cheri South?')
    expect(heldClarification({ ...area, texts: ['Bonjour, Bois Chéri svp'] })?.text).toBe('Pour la livraison, Bois Cheri Moka ou Bois Cheri South ?')
    expect(heldClarification({ ...area, product: null })).toBeNull()
    expect(heldClarification({ ...area, product: 'Mat' })).toBeNull()
    for (const t of ['Moka', 'my address', '12 Garden Lane', 'not Bois Chéri', 'Moka or Bois Cheri', 'delivery tomorrow', 'constructor']) {
      expect(heldClarification({ ...area, texts: [t] })).toBeNull()
    }
  })

  it('requests text only for verified media in a sales conversation', () => {
    for (const input of [media, { ...media, prior: null }]) {
      expect(heldClarification(input)).toEqual({ kind: 'attachment', text: 'Could you type the product name or your question?' })
    }
    expect(heldClarification({ ...media, prior: null, texts: ['', 'Prix ?'] })?.text).toBe('Pourriez-vous écrire le nom du produit qui vous intéresse ?')
    expect(heldClarification({ ...media, texts: ['Ki so pri?'] })?.text).toBe('Eski ou kapav ekrir nom prodwi ki interes ou ?')
    for (const input of [{ ...media, attachment: false }, { ...media, prior: null, product: null }, { ...media, prior: null, product: '' }, { ...media, texts: ['', ''] },
      { ...media, texts: [] }, { ...media, texts: ['[image]'] }, { ...opening, attachment: true }, { ...area, attachment: true }]) {
      expect(heldClarification(input)).toBeNull()
    }
  })

  it('leaves unknown holds, known products and previous questions alone', () => {
    for (const reason of ['open_order_change', 'unpriced', 'spec_question', 'confirmation_incomplete', 'other']) {
      expect(heldClarification({ ...opening, reason })).toBeNull()
    }
    expect(heldClarification({ ...opening, product: 'Bath Mat' })).toBeNull()
    for (const prior of [null, 'Bath Mat', 'Bath Mat is Rs 399. Order confirmed.', 'Bath Mat is Rs 399. Which town?',
      'Bath Mat is Rs 399 不要', 'Bath Mat is available. Provide your address', 'Other product Rs 399', 'Can you type your question?', 'Which product are you asking about?']) {
      expect(heldClarification({ ...area, prior })).toBeNull()
      if (prior !== null) expect(heldClarification({ ...media, prior })).toBeNull()
      if (prior !== null) expect(heldClarification({ ...opening, prior })).toBeNull()
    }
  })

  it.each(['STOP', 'No thanks', 'Pa interese', 'Annulez ma commande', 'I want one', 'Apply now', 'I am interested',
    'Hiring riders?', 'Je cherche du travail', 'Mo pe rod travay', 'Where is my order?', 'Refund', 'Mo prodwi pa marse',
    'Do not deliver', 'MCB Juice', 'I paid', 'Receipt', 'OTP', 'Identity card', 'Call 55555555', 'Moka',
    '📍', 'نعم', 'https://example.com', '🙅', '\u200b', '???', 'Yes', 'Is my order available?',
  ])('rejects ambiguous or unsafe customer words, even next to a sales question (%s)', value => {
    expect(directPriceRequest(['What price?', value])).toBe(false)
    expect(directPriceRequest([value, 'What price?'])).toBe(false)
    for (const input of [opening, area, media, { ...media, prior: null }]) {
      expect(heldClarification({ ...input, texts: [value] })).toBeNull()
      expect(heldClarification({ ...input, texts: [value, ...input.texts] })).toBeNull()
      expect(heldClarification({ ...input, texts: [...input.texts, value] })).toBeNull()
    }
  })
})

describe('standalone price wording', () => {
  it.each(['What price?', 'Price please', 'How much?', 'How much is this one?', 'Quel est le prix ?', 'Combien ?', 'Ki pri sa?', 'Sa kout komie?'])('recognises %s', text => {
    expect(directPriceRequest([text])).toBe(true)
  })

  it('rejects anything beyond a price question, greeting or courtesy', () => {
    expect(directPriceRequest(['Hi', 'What price?', 'Thank you'])).toBe(true)
    for (const texts of [[], [''], ['Price?', ''], ['Price', 'price'], ['More info?'], ['available?'], ['What is the offer?'],
      ['Can I get more info on this?'], ['How much for two?'], ['Price for M8?'], ['Price for delivery?'], ['Discount price?'],
      ['What price 2?'], ['What price?', '1'], ['Price 🙅'], ['Price' + String.fromCharCode(0)], ['Price 200'], ['Price no thanks']]) {
      expect(directPriceRequest(texts)).toBe(false)
    }
  })
})
