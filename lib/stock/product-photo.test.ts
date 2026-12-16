import { expect, it } from 'vitest'
import { stockPhotoLookup } from './product-photo'

const catalogue = [
  { id: 'paper', name: 'Airfryer Paper', image_url: 'paper.jpg' },
  { id: 'basket', name: 'Airfryer Basket', image_url: 'basket.jpg' },
  { id: 'styler', name: 'Hot Air Styler', image_url: 'styler.jpg' },
  { id: 'oil', name: 'Glass Oil Film', image_url: 'oil.jpg' },
]

it('never substitutes a stale ID or similar product for the ordered item', () => {
  const photo = stockPhotoLookup(catalogue)
  expect(photo('Airfryer Paper', 'basket')).toBe('paper.jpg')
  expect(photo('Airfryer Basket', 'paper')).toBe('basket.jpg')
  expect(photo(' hot  air styler ', 'oil')).toBe('styler.jpg')
  expect(photo('Airfryer', 'basket')).toBeNull()
  expect(photo('Glass Oil Film - Blue', 'oil')).toBeNull()
  expect(photo(null, 'oil')).toBeNull()
})

it('requires a matching ID to show a photo when catalogue names collide', () => {
  const photo = stockPhotoLookup([...catalogue,
    { id: 'other', name: 'Airfryer Basket', image_url: 'other.jpg' },
    { id: 'missing', name: 'Airfryer Basket', image_url: null },
  ])
  expect(photo('Airfryer Basket')).toBeNull()
  expect(photo('Airfryer Basket', 'paper')).toBeNull()
  expect(photo('Airfryer Basket', 'basket')).toBe('basket.jpg')
  expect(photo('Airfryer Basket', 'missing')).toBeNull()
})

it('resolves an offer to its own photo and prefers an exact pack name', () => {
  const photo = stockPhotoLookup([...catalogue, {id:'pack',name:'Airfryer Paper - Set of 3',image_url:'pack.jpg'}])
  expect(photo('Airfryer Paper - B1G1')).toBe('paper.jpg')
  expect(photo('Airfryer Paper - Set of 3', 'paper')).toBe('pack.jpg')
  expect(photo('Hot Air Styler - Pink - B1G1')).toBeNull()
})

it('uses a matching quantity suffix for a photo only when no exact model exists', () => {
  const photo = stockPhotoLookup(catalogue)
  expect(photo('Airfryer Paper x2', null, 2)).toBe('paper.jpg')
  expect(photo('Airfryer Paper x2', null, 1)).toBeNull()
  expect(photo('Airfryer Paper X2', null, 2)).toBeNull()
})
