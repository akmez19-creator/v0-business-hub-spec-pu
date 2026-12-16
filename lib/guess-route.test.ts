import assert from 'node:assert/strict'
import { test } from 'vitest'
import { distanceDraft, guessRoute, RouteGuessError } from './guess-route'

const stops = ['pailles', 'terre rouge', 'tranquebar']
const upstream = (jobs: number[], unassigned: number[] = []) => Response.json({ code: 0, unassigned, routes: [{ vehicle: 1, steps: [{ type: 'start' }, ...jobs.map((id) => ({ type: 'job', id })), { type: 'end' }] }] })

test('sends only public point coordinates and maps jobs back to stop keys', async () => {
  const order = await guessRoute(stops, 'test-key', async (url, options) => {
    assert.equal(url, 'https://api.heigit.org/vroom/v0')
    assert.equal(new Headers(options?.headers).get('authorization'), 'test-key')
    assert.equal(options?.redirect, 'error')
    const body = JSON.parse(String(options?.body))
    assert.deepEqual(Object.keys(body).sort(), ['jobs', 'vehicles'])
    assert.deepEqual(body.vehicles, [{ id: 1, profile: 'driving-car', start: [57.485, -20.335] }])
    assert.deepEqual(body.jobs.map((job: { id: number; location: number[] }) => {
      assert.deepEqual(Object.keys(job).sort(), ['id', 'location'])
      assert.ok(job.location[0] > 57 && job.location[1] < -19)
      return job.id
    }), [1, 2, 3])
    return upstream([3, 1, 2])
  })
  assert.deepEqual(order, ['tranquebar', 'pailles', 'terre rouge'])
})

test('does not call the provider for unknown regions, missing credentials, or unsupported stop counts', async () => {
  const neverRequest = async () => { throw new Error('Unexpected provider call') }
  await assert.rejects(guessRoute(['pailles', 'pailles unknown'], 'key', neverRequest), /No public map point/)
  await assert.rejects(guessRoute(stops, undefined, neverRequest), /not connected/)
  await assert.rejects(guessRoute(['pailles'], 'key', neverRequest), /between 2 and 50/)
})

test('rejects missing, duplicate, extra, and unassigned stops', async () => {
  for (const [jobs, unassigned] of [[[1, 2], []], [[1, 2, 2], []], [[1, 2, 3, 4], []], [[1, 2, 3], [3]]]) {
    await assert.rejects(guessRoute(stops, 'key', async () => upstream(jobs, unassigned)), /could not include every region/)
  }
})

test('leaves the manual route available when the free limit is reached', async () => {
  await assert.rejects(guessRoute(stops, 'key', async () => new Response(null, { status: 429 })), (error) => error instanceof RouteGuessError && error.status === 429)
})

test('local suggestion starts close to La Marie and retains unmapped neighbours', () => {
  assert.deepEqual(distanceDraft(['terre rouge', 'pailles', 'unknown', 'la marie']), {
    source: 'distance', missing: 1, stops: ['la marie', 'pailles', 'unknown', 'terre rouge'],
  })
  assert.throws(() => distanceDraft(['unknown', 'pailles']), /Too few mapped/)
})
