import { describe, expect, it } from 'vitest'
import { askForPinClarification, checkDeliveryPin, currentDeliveryPin, nameGivenWithPin, pinCaution } from './delivery-pin'
import { locationBody } from './message-body'

const place = { lat: -20.259, lng: 57.481 }
const second = { lat: -20.26, lng: 57.48 }
const towns = [{ name: 'Vacoas' }, { name: 'Rose Hill' }]
const pin = (at = place, name?: string) => ({
  direction: 'in', type: 'location', body: locationBody({ latitude: at.lat, longitude: at.lng, name }),
})
const text = (body: string, direction = 'in') => ({ direction, type: 'text', body })
const area = text('Vacoas, near the market')

function check(...messages: (ReturnType<typeof pin> | ReturnType<typeof text>)[]) {
  const evidence = currentDeliveryPin(messages)!
  return checkDeliveryPin(evidence, nameGivenWithPin(evidence, towns), place)
}

describe('native WhatsApp delivery pin', () => {
  it('still requires an independent area and a valid nearby reference', () => {
    expect(check(pin(place, 'Vacoas'))).toEqual({ state: 'needs_locality' })
    expect(check(text('google.com/maps/place/Vacoas'), pin())).toEqual({ state: 'needs_locality' })
    expect(check(pin(), text('Vacoas or Rose Hill'))).toEqual({ state: 'needs_locality' })
    expect(check(pin(), area)).toEqual({ state: 'ready', locality: 'Vacoas', pin: place })
    expect(check(area, pin(), pin(second))).toEqual({ state: 'ready', locality: 'Vacoas', pin: second })
    expect(check(area, pin(), pin({ lat: 0, lng: 0 }))).toMatchObject({ state: 'review' })
    expect(check(area, pin({ lat: -20.1, lng: 57.5 }))).toMatchObject({ state: 'review' })
  })

  it.each([
    'Not my address', "That's not the right pin", 'This pin is wrong', 'Pin not exact',
    'Ignore that pin', 'This is another place', 'Not my house, I live nearby',
    "Ce n'est pas ma maison", "Ce n'est pas la bonne position", 'Sa pin la pa bon', 'Pa mo lakaz',
  ])('does not reuse a rejected location (%s)', note => {
    expect(pinCaution(note)).toBe('rejected')
    expect(check(area, pin(), text(note), text('Yes'))).toMatchObject({ state: 'review' })
    expect(check(area, text(note), pin())).toMatchObject({ state: 'review' })
  })

  it.each(['Just a landmark', 'This pin is near my house', 'For reference only', 'The pin is a shop', 'Point de repère', 'Mo reste pre', 'Only approximate'])(
    'distinguishes the delivery point from a nearby place (%s)', note => {
      expect(check(area, pin(), text(note))).toMatchObject({ state: 'review' })
      expect(check(area, text(note), pin())).toMatchObject({ state: 'review' })
    })

  it('accepts a verified meeting point only on a clear statement from the customer', () => {
    const venue = pin(place, 'Vacoas Market')
    for (const message of [text('Yes'), text('This is the exact pin?'), text('Deliver here', 'out'),
      text('I will send my exact location later'), text('Maybe this is the exact pin')]) {
      expect(check(area, venue, message)).toMatchObject({ state: 'review' })
    }
    expect(check(venue, text('This is the exact delivery spot'))).toMatchObject({ state: 'needs_locality' })
    expect(check(area, venue, text('Please deliver here'))).toEqual({ state: 'ready', locality: 'Vacoas', pin: place })
    expect(check(area, pin(), text('Not my address'), pin(second))).toEqual({ state: 'ready', locality: 'Vacoas', pin: second })
  })

  it('does not overwrite an explicitly confirmed pin or infer the sequence of simultaneous changes', () => {
    expect(check(area, pin(), text('This is the correct pin'), pin(second))).toMatchObject({ state: 'review' })
    expect(check(area, pin(), text('This is the correct pin'), pin())).toMatchObject({ state: 'ready' })
    expect(currentDeliveryPin([area, { ...pin(), at: 20 }, { ...pin(second), at: 20 }])).toMatchObject({ issue: 'conflict', pin: null })
    expect(currentDeliveryPin([area, pin(), text('Order Confirmation\nYour order has been confirmed!\nDelivery Date: Tuesday','out')])).toBeNull()
  })

  it.each([
    'https://maps.google.com/?q=-20.26,57.48', 'https://maps.app.goo.gl/abc', 'goo.gl/maps/xyz',
    'https://www.google.mu/maps/place/Market/@-20.26,57.48', 'https://maps.apple.com/?ll=-20.26,57.48',
    'https://www.waze.com/ul?ll=-20.26,57.48', 'Location shared: https://maps.google.com/?q=-20.259,57.481',
  ])('never grants a pasted map link native status or silently carries the previous pin forward (%s)', link => {
    expect(currentDeliveryPin([area, text(link)])).toBeNull()
    expect(check(area, pin(), text(link), text('This is my exact address'))).toMatchObject({ state: 'review' })
    expect(check(area, pin(), text(link, 'out'))).toMatchObject({ state: 'ready' })
    expect(check(area, pin(), text(link), pin(second))).toMatchObject({ state: 'ready', pin: second })
  })

  it('asks for an exact location without claiming to know it', () => {
    expect(askForPinClarification(null)).toContain('exact delivery spot')
    expect(askForPinClarification('French')).toContain('lieu exact')
    expect(askForPinClarification('Mauritian Kreol')).toContain('landrwa exak')
  })
})
