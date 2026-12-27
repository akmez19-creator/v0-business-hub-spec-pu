import { describe, expect, it } from 'vitest'
import { jobQuestion, payAnswer } from './questions'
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
  ])('answers %s without promising a follow-up', (text, topic) => {
    const message = termsAcknowledgement(text)
    expect(message).toContain(topic)
    expect(message).toMatch(/confirmed|confirmée|konfirme/)
    expect(message).not.toMatch(/team|équipe|lekip/)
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

  it('only tags the exact acknowledgement at the start', () => {
    const reply = termsAcknowledgement('Fuel?')
    for (const text of [null, undefined, '', 'Thanks for asking about fuel.', 'Other ' + reply, reply + ' extra']) {
      expect(isTermsAcknowledgement(text)).toBe(false)
    }
  })
})

describe('continuing recruitment without a staff promise', () => {
  it.each([
    'Thanks for asking about fuel. Our recruitment team needs to confirm this with you.',
    'Merci pour votre question sur les horaires de travail. Notre équipe de recrutement doit vous confirmer ce point.',
    'Mersi pou ou kestyon lor lesans. Nou lekip rekritman bizin konfirm sa avek ou.',
  ])('recognises the original acknowledgement in history · %s', text => {
    expect(isTermsAcknowledgement(text)).toBe(true)
    expect(isTermsAcknowledgement(text+'\r\nNext question?')).toBe(true)
  })

  it.each(['en','fr','mfe'] as const)('only quotes the verified rate in %s',lang=>{
    const answer=payAnswer(86,'none',lang)
    expect(answer).toMatch(/confirmed|confirmée|konfirme/)
    expect(answer).not.toMatch(/team|équipe|lekip|Rs|\d/)
    expect(payAnswer(86,'own',lang)).toContain('Rs 86')
    expect(payAnswer(86,null,lang)).toContain(answer)
  })

  const settings={mode:'automatic' as const,intake:'open' as const,rate:75,collect:true,invite:false,faq:true,adIds:[],location:''}
  const facts={vehicle:'own' as const,home:'Curepipe',licence:'valid' as const,availability:null}
  const base={settings,facts,previous:'Do you have a valid driving licence? Are you looking for full-time or part-time work?',diary:[],acknowledged:false}
  it('asks for the outstanding preference and respects a complete intake',()=>{
    const text='Details of both full time n part time plz'
    const answer=jobQuestion({...base,text})
    expect(answer).toMatch(/Rs 75.*confirmed details.*available shifts.*full-time or part-time/)
    expect(answer).not.toMatch(/team|town|driving licence|Do you have your own vehicle/)
    expect(jobQuestion({...base,text,facts:{...facts,availability:'part'}})).not.toContain('?')
    expect(jobQuestion({...base,text,acknowledged:true})).toBeNull()
    expect(jobQuestion({...base,text,settings:{...settings,collect:false}})).toBeNull()
  })
  it('avoids asking for hours again once a preference is known',()=>{
    const text='That depends'
    expect(jobQuestion({...base,text})).toContain('Which hours')
    expect(jobQuestion({...base,text,facts:{...facts,availability:'part',licence:null}})).toContain('Do you have a valid driving licence?')
    expect(jobQuestion({...base,text,facts:{...facts,availability:'part'}})).not.toMatch(/team|Which hours/)
  })
})
