import { describe, expect, it } from 'vitest'
import { coordsFromMapsText, mapsPointFromText } from './maps-link-parse'

const coords = { lat: -20.259, lng: 57.481 }
const exact = { ...coords, approximate: false }

describe('destination coordinates and camera positions', () => {
  it.each([
    'maps.google.com/?q=-20.259,57.481',
    'https://www.google.com/maps/-20.259,57.481',
    'https://www.google.com/maps/search/?api=1&query=-20.259%2C%2057.481',
    'https://www.google.mu/maps/place/-20.259,57.481/@-20.4,57.4,12z',
    'https://www.google.com/maps/dir/-20.1,57.2/-20.259,57.481/@-20.3,57.3,14z',
    'https://www.google.com/maps/dir/?api=1&origin=-20.2,57.4&center=-20.4,57.5&destination=-20.259%2C57.481',
  ])('chooses an explicitly specified coordinate destination first (%s)', link => {
    expect(mapsPointFromText(link)).toEqual(exact)
    expect(coordsFromMapsText(link)).toEqual(coords)
  })

  it('uses the named place over the camera and keeps it approximate for a delivery', () => {
    const link = 'https://www.google.com/maps/place/Market/@-20.4,57.5,17z/data=!4m2!3d-20.259!4d57.481!16sxyz'
    expect(mapsPointFromText(link)).toMatchObject({ ...coords, approximate: true })
    expect(coordsFromMapsText(link)).toEqual(coords)
  })

  it.each([
    'https://www.google.com/maps/@-20.259,57.481,16z',
    'https://www.google.com/maps?center=-20.259%2C57.481',
    'https://maps.apple.com/?ll=-20.259,57.481',
    'https://maps.google.com/?q=Shop&ll=-20.259,57.481',
    'https://www.google.com/maps/search/?query=-20.259,57.481&query_place_id=xyz',
  ])('keeps navigation available without calling a map view or named destination exact (%s)', link => {
    expect(mapsPointFromText(link)).toMatchObject({ ...coords, approximate: true })
    expect(coordsFromMapsText(link)).toEqual(coords)
  })

  it.each([
    'https://foreign.invalid/?q=-20.259,57.481',
    'https://www.google.com/search?q=-20.259,57.481',
    'https://maps.google.com/?q=-20.259,57.481&query=-20.3,57.4',
    'https://maps.google.com/?q=-20.259,57.481&q=-20.3,57.4',
    'https://maps.google.com/?q=-20.259,57.481bad',
    'https://maps.google.com/?q=-20.259,57.481 https://maps.google.com/?q=-20.2,57.3',
    'https://maps.google.com/?q=0,0',
    'https://maps.google.com/?q=91,57',
    'https://maps.google.com/?q=20,181',
    'https://www.google.com/maps/dir/-20.259,57.481/Market',
    'https://www.google.com/maps/dir/A/-20.259,57.481/-20.30,57.49',
    'https://www.google.com/maps/dir/?destination=-20.259,57.481&waypoints=Market',
    'https://www.google.com/maps/place/-20.259,57.481?q=-20.30,57.49',
    'https://www.google.com/maps/place/-20.259,57.481/data=!3d-20.3!4d57.49',
    'https://www.google.com/maps/dir/PlaceA/PlaceB/data=!3d-20.259!4d57.481!3d-20.25!4d57.49',
  ])('never takes an ambiguous or invalid coordinate as an exact delivery point (%s)', link => {
    expect(mapsPointFromText(link)).toBeNull()
    expect(coordsFromMapsText(link)).toBeNull()
  })
})
