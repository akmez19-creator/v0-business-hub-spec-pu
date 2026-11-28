import { describeWaError } from '../lib/whatsapp/send-errors'

let failed = 0
const check = (name: string, ok: boolean, got?: unknown) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) { failed++; if (got !== undefined) console.log('     got:', got) }
}

const transient = describeWaError({ message: '(#131000) Something went wrong', code: 131000, fbtrace_id: 'AbC123' })
check('131000 names the real situation and the next step', /not the customer, not the 24-hour window/.test(transient) && /press Send again/.test(transient), transient)
check('131000 keeps the Meta trace for support', /Meta code 131000; trace AbC123/.test(transient), transient)
check('131000 never says the bare "Something went wrong"', !/^\(#131000\) Something went wrong$/.test(transient), transient)

const window = describeWaError({ message: 'Re-engagement message', code: 131047, error_subcode: 2494010 })
check('131047 is the 24-hour rule', /More than 24 hours/.test(window) && /subcode 2494010/.test(window), window)

const notOnWa = describeWaError({ message: 'Message Undeliverable', code: 131026, error_data: { details: 'Message Undeliverable.' } })
check('131026 says the number cannot be reached', /not on WhatsApp, has blocked us/.test(notOnWa), notOnWa)

const unknown = describeWaError({ message: 'Unsupported post request.', code: 100, error_data: { details: 'Object with ID X does not exist' }, fbtrace_id: 'T' })
check('an unknown code keeps message + details + trace', unknown === 'Unsupported post request. Object with ID X does not exist (Meta code 100; trace T)', unknown)

check('no error object still gives a sentence', describeWaError(undefined) === 'WhatsApp send failed')

console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
