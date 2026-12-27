import { describe, expect, it } from 'vitest'
import { isTermsAcknowledgement, termsAcknowledgement } from './terms'

describe('unverified rider terms', () => {
  it.each([
    ['Who pays for fuel?', 'fuel'],
    ['What are the working hours?', 'working hours'],
    ['Which areas will I cover?', 'work areas'],
    ['How much per month?', 'monthly pay'],
    ['Is training paid?', 'training'],
    ['Is overtime paid?', 'overtime'],
    ['Qui paie l’essence ?', 'frais de carburant'],
    ['Quels sont les horaires de travail ?', 'horaires de travail'],
    ['Dans quelle région vais-je travailler ?', 'zones de travail'],
    ['Quel est le salaire mensuel ?', 'salaire mensuel'],
    ['Une formation est-elle prévue ?', 'la formation'],
    ['Les heures supplémentaires sont-elles payées ?', 'heures supplémentaires'],
    ['Kisannla pou pey lesans?', 'lesans'],
    ['Ki ler travay?', 'ler travay'],
    ['Dan ki landrwa mo pou travay?', 'landrwa travay'],
    ['Konbien saler par mwa?', 'saler par mwa'],
    ['Eski ena formasion?', 'formasion'],
    ['Eski zot pey overtime?', 'overtime'],
    ['  PETROL? ', 'fuel'],
    ['Do you cover fuel costs', 'fuel'],
    ['What is the monthly salary without a vehicle?', 'monthly pay'],
    ['Le carburant est-il pris en charge ?', 'frais de carburant'],
    ["Est-ce qu'il y a une formation ?", 'la formation'],
    ['Eski ena training', 'formasion'],
    ['Komie par mwa', 'saler par mwa'],
  ])('refers only the question %s to staff', (text, topic) => {
    const message = termsAcknowledgement(text)
    expect(message).toContain(topic)
    expect(message).toMatch(/recruitment team|équipe de recrutement|lekip rekritman/)
    expect(message).not.toMatch(/\d|\b(?:rs|mur)\b/i)
    expect(isTermsAcknowledgement(message)).toBe(true)
    expect(isTermsAcknowledgement(message + '\n\nNext question?')).toBe(true)
  })

  it.each([
    '', 'training', 'Fuel', 'Salary?', 'How much do you pay?', 'What is the rate per delivery?',
    'Delivery areas?', 'What time is my delivery?', 'Do you deliver to Grand Baie?', 'What time is the interview?',
    'Can I work only on Monday?', 'I need a job', 'Fuel and overtime?', 'Training? Fuel?',
    'Training?\nMy name is Alex', 'Fuel? I need 2', 'Fuel? 55555555', 'Training? https://example.com',
    'I have a car. Who pays for fuel?', 'Who pays for fuel and can you pay Rs 100?',
    'Can I get more than 100 for fuel?', 'Pay me monthly', 'Overtime? Cancel',
    'Je veux négocier le salaire mensuel', 'Combien par mois et quels horaires ?',
    'Mo ena loto, eski zot pey lesans?', 'Ki ler pou livre?', 'Mo anvi plis pou overtime',
    ' '.repeat(120) + 'fuel?',
  ])('leaves ambiguous or mixed messages alone %s', (text) => {
    expect(termsAcknowledgement(text)).toBeNull()
  })

  it('only tags the exact staff acknowledgment at the start', () => {
    const reply = termsAcknowledgement('Fuel?')
    for (const text of [null, undefined, '', 'Thanks for asking about fuel.', 'Other ' + reply, reply + ' extra']) {
      expect(isTermsAcknowledgement(text)).toBe(false)
    }
  })
})
