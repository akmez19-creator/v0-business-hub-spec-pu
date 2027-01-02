import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveMapsLink } from './maps-link'

const request = vi.fn()
const short = 'https://maps.app.goo.gl/short'
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } })
beforeEach(() => {
  request.mockReset()
  vi.stubGlobal('fetch', request)
})
afterEach(() => { vi.unstubAllGlobals() })

it('keeps explicit target coordinates through short links, including encoded commas', async () => {
  request.mockResolvedValueOnce(redirect('https://goo.gl/maps/short2'))
    .mockResolvedValueOnce(redirect('https://www.google.mu/maps/dir/?api=1&destination=-20.26%2C57.49'))
  expect(await resolveMapsLink(short)).toEqual({ lat: -20.26, lng: 57.49, approximate: false })
  expect(request).toHaveBeenCalledTimes(2)
})

it.each([
  ['https://www.google.com/maps/@-20.22,57.49,17z', -20.22],
  ['https://www.google.com/maps/place/Market/@-20.22,57.49,17z/data=!3d-20.26!4d57.49', -20.26],
  ['https://maps.google.com/?ll=-20.26,57.49', -20.26],
] as const)('never promotes a named place or camera view to exact after redirect (%s)', async (url, lat) => {
  expect(await resolveMapsLink(url)).toMatchObject({ lat, lng: 57.49, approximate: true })
  expect(request).not.toHaveBeenCalled()
  request.mockResolvedValueOnce(redirect(url))
  expect(await resolveMapsLink(short)).toMatchObject({ lat, lng: 57.49, approximate: true })
  expect(request).toHaveBeenCalledTimes(1)
})

it.each([
  'https://www.google.com.invalid/maps?q=-20.26,57.49',
  'https://www.google.com:9000/maps?q=-20.26,57.49',
  'https://www.google.com/maps/dir/Origin/-20.26,57.49/-20.32,57.50',
  'https://maps.google.com/?q=-20.26,57.49&q=-20.32,57.50',
  'https://www.google.com/maps?url=https%3A%2F%2Fexample.org%2F%3Fq%3D-20.26%2C57.49',
])('rejects conflicting or unrelated redirect locations (%s)', async url => {
  request.mockResolvedValueOnce(redirect(url))
  expect(await resolveMapsLink(short)).toHaveProperty('error')
  expect(request).toHaveBeenCalledTimes(1)
})
