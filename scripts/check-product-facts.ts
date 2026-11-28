/**
 * Checks for lib/inbox/product-facts.ts - the specification questions the
 * inbox AI may answer and the sources it may answer from.
 * Run: pnpm exec tsx scripts/check-product-facts.ts
 */
import { adFactSentences, coversTopic, extractFactSentences, humanWrote, listingFactLines, offerIdFromLink, productFactsPrompt, specQuestion, toldFacts, type ProductFacts } from '@/lib/inbox/product-facts'

let failed = 0
let passed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed += 1
  else {
    failed += 1
    console.error(`FAIL ${name}`, detail === undefined ? '' : JSON.stringify(detail))
  }
}

// --- specQuestion: real customer texts from the last 30 days -------------------
const asks: Array<[string, string]> = [
  ['Size of pastry mat', 'size'],
  ['Will inform u Size of pastry mat', 'size'],
  ['Do u have different dimensions', 'size'],
  ["Hello! What's the dimension please?", 'size'],
  ['Hello! Can I get more info on this? About screen size and price', 'size'],
  ['What is the size of the mat', 'size'],
  ['What size to buy to cover this chair?', 'size'],
  ['Wt size length please', 'size'],
  ['Price and dimensions', 'size'],
  ['I not have the dimensions', 'size'],
  ['Ki voltage', 'power'],
  ['Combien de litres?', 'capacity'],
  ['Made of what material', 'material'],
  ['How heavy is it', 'weight'],
  ['Battery life?', 'battery'],
  ['Ki grandeur sa', 'size'],
]
for (const [text, topic] of asks) check(`asks: ${text}`, specQuestion(text)?.topic === topic, specQuestion(text))

const notAsks = [
  'I live at plaine magnien and today I\'m at port louis that y',
  'How long does the free delivery take?',
  'I want the 145 x 36 cm one',
  '2 pou moi a Mare Tabac',
  'Size M please',
  'Taille 40',
  'Long lasting, depends upon usage',
  'This product is holding the promise it made on the ad. Someone please help',
  'Hello! Can I get more info on this?',
  'Yes confirm',
  '',
]
for (const text of notAsks) check(`not an ask: ${text || '(empty)'}`, specQuestion(text) === null, specQuestion(text))

// --- extractFactSentences ------------------------------------------------------
check('confirmation template yields nothing', extractFactSentences('1 x 3Pcs Baking Set - Rs 799\n🎉 Order Confirmation 🎉\nDelivery is scheduled on Thursday 8 October 2026').length === 0)
check('french size sentence kept', extractFactSentences('Le baking mat mesure 40cm x 60cm, parfait pour la pâtisserie. Vous souhaitez passer commande ?')[0]?.startsWith('Le baking mat mesure 40cm x 60cm'))
check('size+price answer kept', extractFactSentences('📏 Sizes & Prices:\n• 100 × 137 cm\n Rs 875 – 1 | Rs 1500 – 2').some((s) => s.includes('100 × 137 cm')))
check('voltage sentence kept', extractFactSentences('Li support voltage MAU, 220-240V. Eski ou interesé pou pran enn?')[0]?.includes('220-240V'))
check('no measurement, nothing', extractFactSentences('Where would you like us to deliver?').length === 0)
check('delivery time not a measurement', extractFactSentences('Free delivery usually takes 1-3 working days').length === 0)

// --- humanWrote / toldFacts: the 9 Oct contradiction --------------------------
const rows = [
  { channel: 'messenger', body: 'Hi Vanida! The silicone pastry mat measures 50cm x 40cm and comes with measurement guides.', created_at: '2026-10-08T10:00:00Z', origin: 'ai', ai_draft: 'Hi Vanida! The silicone pastry mat measures 50cm x 40cm and comes with measurement guides.' },
  { channel: 'whatsapp', body: 'Le baking mat mesure 40cm x 60cm, parfait pour la pâtisserie.', created_at: '2026-10-05T10:00:00Z', origin: null, ai_draft: null },
  { channel: 'whatsapp', body: '60 * 40 CM', created_at: '2026-10-07T10:00:00Z', origin: 'ai_replaced', ai_draft: 'The mat is large and non-stick.' },
  { channel: 'whatsapp', body: 'The mat is 60 x 40 cm, non-stick.', created_at: '2026-10-09T10:00:00Z', origin: 'ai_edited', ai_draft: 'The mat is large, non-stick.' },
  { channel: 'whatsapp', body: 'The mat is 60 x 40 cm, non-stick.', created_at: '2026-10-09T11:00:00Z', origin: 'ai_edited', ai_draft: 'The mat is 60 x 40 cm, non-stick and easy to clean.' },
]
const past = toldFacts(rows)
check('unedited AI draft is unverified', past.unverified.some((t) => t.text.includes('50cm x 40cm')) && !past.told.some((t) => t.text.includes('50cm x 40cm')), past)
check('unaudited send is unverified', past.unverified.some((t) => t.text.includes('40cm x 60cm')) && !past.told.some((t) => t.text.includes('40cm x 60cm')), past)
check('replaced reply is the team\'s', past.told.some((t) => t.text === '60 * 40 CM'), past.told)
check('edit that added the number is the team\'s', past.told.some((t) => t.text.startsWith('The mat is 60 x 40 cm')), past.told)
check('edit that kept the AI number is not', !humanWrote(rows[4], 'The mat is 60 x 40 cm, non-stick.'))
check('told facts grouped by wording', past.told.find((t) => t.text.startsWith('The mat is 60 x 40 cm'))?.times === 1)

// --- offerIdFromLink -------------------------------------------------------------
check('offer id from detail link', offerIdFromLink('https://detail.1688.com/offer/735725937719.html?spm=a360q.7751291.0.0&sk=common') === '735725937719')
check('offer id from offerId param', offerIdFromLink('https://detail.1688.com/offer/877230560196.html?offerId=877230560196&sortType=') === '877230560196')
check('a title is not a link', offerIdFromLink('健身防滑硅胶护掌垫吊杠引体器械护手套训练举重撸铁握力防脱手垫 - 阿里巴巴') === null)
check('null link', offerIdFromLink(null) === null)

// --- listingFactLines --------------------------------------------------------------
const lines = listingFactLines({
  title: '硅胶揉面垫烘焙三件套 40*60 加厚',
  productProps: [
    { name: '货号', value: 'RM-4060' },
    { name: '尺寸', value: '40*60cm' },
    { name: '材质', value: '食品级硅胶' },
    { name: '是否跨境出口专供货源', value: '否' },
    { name: '主要下游平台', value: 'ebay,亚马逊' },
    { name: '颜色', value: '红色,蓝色' },
    { name: '起订量', value: '50' },
  ],
})
check('title first', lines[0] === 'Listing title: 硅胶揉面垫烘焙三件套 40*60 加厚', lines)
check('size and material kept', lines.includes('尺寸: 40*60cm') && lines.includes('材质: 食品级硅胶'), lines)
check('item number, flags, channels, MOQ dropped', !lines.some((l) => /货号|跨境|下游|起订/.test(l)), lines)

// --- coversTopic / productFactsPrompt --------------------------------------------
const base: ProductFacts = { productId: 'p1', productName: '3Pcs Baking Set', catalogue: [], listing: [], told: [], unverified: [], ads: [], canLookup: false }
check('nothing on file covers nothing', !coversTopic(base, 'size'))
check('agent line covers size', coversTopic({ ...base, catalogue: ['Pastry mat 40 x 60 cm'] }, 'size'))
check('agent size line does not cover power', !coversTopic({ ...base, catalogue: ['Pastry mat 40 x 60 cm'] }, 'power'))
check('listing 尺寸 covers size', coversTopic({ ...base, listing: ['尺寸: 40*60cm'] }, 'size'))
check('listing 材质 covers material', coversTopic({ ...base, listing: ['材质: 食品级硅胶'] }, 'material'))
check('unverified never covers', !coversTopic({ ...base, unverified: [{ text: '50cm x 40cm', times: 1, lastAt: '2026-10-08', channel: 'messenger' }] }, 'size'))

check('no subject, no block', productFactsPrompt({ productName: null, facts: null, ask: { topic: 'size', phrase: 'size' } }) === '')
check('nothing on file, nothing asked, no block', productFactsPrompt({ productName: '3Pcs Baking Set', facts: base, ask: null }) === '')
const gapPrompt = productFactsPrompt({ productName: '3Pcs Baking Set', facts: base, ask: { topic: 'size', phrase: 'Size of' } })
check('gap prompt says the team will check', /Nothing is on file about the size/.test(gapPrompt) && /team will check the exact size/.test(gapPrompt) && /Do not repeat the ad description/.test(gapPrompt), gapPrompt)
check('gap prompt never shows unverified numbers', !productFactsPrompt({ productName: 'X', facts: { ...base, unverified: [{ text: '50cm x 40cm', times: 1, lastAt: '2026-10-08', channel: 'messenger' }] }, ask: { topic: 'size', phrase: 'size' } }).includes('50cm'))
const factPrompt = productFactsPrompt({ productName: '3Pcs Baking Set', facts: { ...base, catalogue: ['Pastry mat 40 x 60 cm'], told: [{ text: '60 * 40 CM', times: 2, lastAt: '2026-10-07', channel: 'whatsapp' }] }, ask: { topic: 'size', phrase: 'Size of' } })
check('facts prompt lists the team line and the told line', factPrompt.includes('On file (team): Pastry mat 40 x 60 cm') && factPrompt.includes('(2 times): "60 * 40 CM"') && /answer from these lines/.test(factPrompt), factPrompt)
check('facts prompt without an ask still lists facts', productFactsPrompt({ productName: 'X', facts: { ...base, listing: ['尺寸: 40*60cm'] }, ask: null }).includes('Supplier listing'))

// --- our own ad text (11 Oct: "the AI can search the product itself") ---------------
const cakeAd = '🔥 BAKING LOVERS, DON’T MISS THIS DEAL! 🎂😍\n\nMeet the Perfect Release Cake Mold — simply turn the release lever! ✨\n\n💥 CLEARANCE SALE\n🎁 BUY 1 GET 1 FREE\n💰 ONLY Rs 475 FOR 2 CAKE MOLDS!\n\n✅ Easy-release design\n✅ Reusable & easy to use\n\n🚚 FREE HOME DELIVERY ALL AROUND MAURITIUS 🇲🇺'
const matAd = '✅ Made of 100% food-grade silicone\n✅ Size: 40 x 60 cm, fits any counter\n✅ Premium quality, very durable\n💰 Only Rs 799 - 3 pcs set'
check('ad text with no material or measurement yields nothing (adjectives are not facts)', adFactSentences([cakeAd]).length === 0, adFactSentences([cakeAd]))
const adLines = adFactSentences([matAd, null, matAd])
check('ad text keeps the material and size lines, drops the adjectives and the price, once each', adLines.length === 2 && adLines[0] === 'Made of 100% food-grade silicone' && adLines[1] === 'Size: 40 x 60 cm, fits any counter', adLines)
check('an ad material line covers the material question', coversTopic({ ...base, ads: ['Made of 100% food-grade silicone'] }, 'material'))
check('an ad material line does not cover size', !coversTopic({ ...base, ads: ['Made of 100% food-grade silicone'] }, 'size'))
const adPrompt = productFactsPrompt({ productName: 'Pastry Mat', facts: { ...base, ads: ['Made of 100% food-grade silicone'] }, ask: { topic: 'material', phrase: 'material' } })
check('the prompt prints the ad line as our own statement and answers from it', adPrompt.includes('Our own ad text states: "Made of 100% food-grade silicone"') && /answer from these lines/.test(adPrompt), adPrompt)

console.log(`product-facts: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
