/**
 * A reel the customer shares names the product - the clicked ad does not.
 *
 * Zeness Changement Ptr (23 Sep) clicked a "USB Light - Set Of 5" ad, then sent
 * a Facebook reel for our Wireless Visual Earpick with no words at all. The
 * draft answered "USB Light - Set Of 5 is Rs 475 ... where should we deliver
 * it?" and the quick-order panel filled itself in with USB Light, because the
 * prompt said "generic questions in this chat are about this product" and the
 * clicked ad was the only product it named.
 *
 * The permalink is the strong evidence: shared reels are OUR OWN ads, so
 * page_post_ads maps the reel id to the product it sells. The caption is only
 * the fallback, and it is deliberately strict - matching the whole caption
 * instead of its headline made that same Zeness reel resolve to "Sticky
 * Cleaning Gel", and allowing one-word names made it "Stainless Steel Clean
 * Wax". Note the caption alone could never have got this right: it reads
 * "VISUAL EAR CLEANER" while the catalogue says "Wireless Visual Earpick",
 * which is also why the old draft offered a product that does not exist.
 *
 * Run: pnpm exec tsx scripts/check-shared-reel-product.ts
 */

import { productNamedIn } from '../lib/inbox/prompt-catalogue'

let failures = 0
const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     want ${JSON.stringify(want)}\n     got  ${JSON.stringify(got)}`}`)
}

// A slice of the real catalogue, including the look-alikes that caused the
// wrong answers while this was being built.
const catalogue = [
  { id: '1', name: 'Wireless Visual Earpick', price: 550 },
  { id: '2', name: 'Ear Cleaning Tool', price: 250 },
  { id: '3', name: 'Sticky Cleaning Gel', price: 175 },
  { id: '4', name: 'Stainless Steel Clean Wax', price: 300 },
  { id: '5', name: 'USB Light - Set Of 5', price: 475 },
  { id: '6', name: 'EMS Foot Massager', price: 1375 },
  { id: '7', name: 'Magic Broom', price: 575 },
  { id: '8', name: 'Grinding Head 30MM', price: 375 },
  { id: '9', name: 'Make Up Pen - Set of 3', price: 250 },
  { id: '10', name: 'Smart Lock', price: 2500 },
]

const named = (caption: string) => productNamedIn(catalogue, caption)?.name ?? null

// --- the permalink path, which is what actually fixes Zeness ----------------
// Mirrors the route's id reader; page_post_ads is then queried with these.
const facebookObjectIds = (url: string): string[] =>
  [...new Set([...url.matchAll(/(?:(?:reel|videos?|posts?|permalink)\/|story_fbid=)(\d{6,})/g)].map((m) => m[1]))]

check(
  'Zeness reel url yields the id page_post_ads is keyed by',
  facebookObjectIds('https://www.facebook.com/reel/1053231681037052?fs=e&s=m'),
  ['1053231681037052'],
)
check('a /videos/ permalink is read too', facebookObjectIds('https://www.facebook.com/MyPage/videos/1234567890/'), ['1234567890'])
check('a story_fbid permalink is read too', facebookObjectIds('https://www.facebook.com/permalink.php?story_fbid=998877665544&id=1'), ['998877665544'])
// Short share links carry no object id: these fall through to the caption and
// then to the clicked ad, which is the old behaviour and is safe.
check('a short share link yields nothing to look up', facebookObjectIds('https://www.facebook.com/share/v/1EoJuZJeJ6/'), [])

// --- the caption fallback ---------------------------------------------------
// Verbatim first line of the reel Zeness shared.
const zeness = '\u{1F4A5}VISUAL EAR CLEANER \u2013 SEE BEFORE YOU CLEAN! \u{1F442}\u{1F4F1}\n\nForget ordinary ear sticks and blind cleaning. This Original Smart Visual Ear Cleaner lets you watch everything live on your phone while you clean.'
// The caption says "cleaner", the catalogue says "earpick" - no honest text
// match exists, so it must decline rather than pick a plausible neighbour.
check('Zeness caption picks NO product rather than a look-alike', named(zeness), null)
check('...specifically not Sticky Cleaning Gel (whole-caption bug)', named(zeness) === 'Sticky Cleaning Gel', false)
check('...specifically not Stainless Steel Clean Wax (one-word bug)', named(zeness) === 'Stainless Steel Clean Wax', false)

check('a headline naming the product in full wins', named('\u{1F525} EMS FOOT MASSAGER PAD \u2013 RELIEF AT HOME!\n\nFull kit at Rs 1375.'), 'EMS Foot Massager')
check('emoji and decoration do not block the match', named('\u{1F525} MAGIC SILICONE BROOM/MOP \u2013 NOW ONLY Rs 575'), 'Magic Broom')
check('digits in a name are matched', named('30MM Diamond Arc Grinding & Polishing Head'), 'Grinding Head 30MM')

// Only the headline is read: the body of an ad is several hundred words of
// prose and reliably contains every word of some unrelated product by chance.
check(
  'a product named only in the body is ignored',
  named('BLACK WEEKEND MEGA DEAL!\n\nAlso grab a magic broom and a smart lock while stocks last.'),
  null,
)

// A name that survives generic-word stripping as one weak token must never
// override the ad - "Stainless Steel Clean Wax" reduces to just "clean".
check('a single leftover word never wins', named('Deep Clean Without Harsh Chemicals!'), null)
check('a bare category word never wins', named('do you have cleaner'), null)
check('a customer describing a need never wins', named('I need something for cleaning my ears please'), null)
check('creole small talk never wins', named('Bonjour, ki pri?'), null)
check('an empty caption never wins', named(''), null)

// Two products named equally well means we do not know which - stay silent.
check('an ambiguous headline declines', named('EAR CLEANING TOOL vs STICKY CLEANING GEL - which cleans better?'), null)

console.log(failures ? `\n${failures} FAILED` : '\nall checks passed')
process.exit(failures ? 1 : 0)
