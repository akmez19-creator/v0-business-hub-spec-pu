import { expect, it } from 'vitest'
import { exactNotePin } from './delivery-note-pin'

const link = 'https://maps.google.com/?q=-20.259,57.481'
const coords = {lat:-20.259, lng:57.481}
it('accepts one explicit destination repeated on a two-product stop', () => {
  expect(exactNotePin([{client_response:link}, {delivery_notes:'Pin ' + link}])).toEqual(coords)
  expect(exactNotePin([{delivery_notes:'https://www.google.com/maps/dir/-20.45,57.35/-20.259,57.481/@-20.02,57.34,14z'}])).toEqual(coords)
})
it.each([
  'https://www.google.com/maps/@-20.2,57.4,15z', 'https://www.google.com/maps/place/Mall/@-20.22,57.69,18z',
  'https://maps.app.goo.gl/example', 'https://maps.google.com/?q=-20.32,57.51',
  '[Location needs verification]', 'Wrong pin', 'landmark only', 'not my address', 'near the pharmacy', 'Opposite',
])('does not let conflicting notes or a nearby place become an exact stop · %s', text => {
  expect(exactNotePin([{client_response:link},{delivery_notes:text}])).toBeNull()
  expect(exactNotePin([{delivery_notes:text,client_response:link}])).toBeNull()
})
it.each([{address_pin_recheck:true},{location_source:'approximate'},{location_flagged:true}])('honours pin review flags · %j', flags => {
  expect(exactNotePin([{client_response:link,...flags}])).toBeNull()
})
