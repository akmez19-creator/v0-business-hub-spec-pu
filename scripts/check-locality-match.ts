/**
 * Pins how a customer's locality text resolves to a `localities` row.
 * Run: pnpm exec tsx scripts/check-locality-match.ts
 *
 * Every address below is a real customer message (30 days to 8 Oct). Anjita
 * wrote "7 cascades Henrietta vacoas" and her order was created to Vacoas, the
 * town, instead of Henrietta, the village the rider needs. The catalogue is
 * spelled exactly as the live rows are.
 */
import { ambiguousLocalityIn, broadTownAsk, matchAddress, matchLocality, workingHoursLocality } from '../lib/inbox/locality-match'

const CATALOGUE = [
  'Henrietta', 'Vacoas', 'Glen Park', 'La Marie', 'La Caverne', 'La Caverne No.1', 'Floreal', 'Phoenix', 'Camp Fouquereaux', 'Valentina', 'Highlands',
  'Quatre Bornes', 'Sodnac', 'Palma', 'Bassin', 'Belle Rose', 'Belle Rose Flacq', 'Telfair', 'Ollier', 'Trianon', 'La Source', 'Candos', 'Victoria Hospital',
  'Rose Hill', 'Stanley', 'Plaisance', 'Boundary', 'Camp Levieux', 'Notre Dame', 'Long Mountain', 'Beau Bassin', 'Roches Brunes', 'Chebel',
  'Port Louis', 'Les Salines', 'Tranquebar', 'Cassis', 'Camp Yoloff', 'Champ De Mars', 'Cite La Cure', 'La Cure', 'Cite Martial', 'Cite Valijee', 'St Croix',
  'Labourdonnais', 'Mapou', 'Curepipe', 'Robinson', 'Creve Coeur', 'Eau Coulee', 'Engrais Martial', 'Forest Side', 'Ebene', 'Ebene Cybercity',
  'Couvent De Lorette Road', 'St Paul', 'St Jean', 'Flacq', 'Central Flacq', 'Riche Mare', 'Bramsthan', 'Bonne Mere', 'Bel Air', 'Caroline', 'Lalmatie',
  'Grand Bas Fond', 'Mont Ida', 'Mahebourg', 'Ville Noire', 'Beau Vallon', 'Plaine Magnien', "L'Escalier", 'Camp Carol', 'New Grove', 'Gros Billot', 'Lower Vale',
  'Surinam', 'St Aubin', 'Pamplemousses', 'Bois Rouge', 'Terre Rouge', 'Le Hochet', 'Riche Terre', 'Goodlands', 'Madame Azor', 'Triolet', 'Petit Raffray',
  'Ripailles', "Poudre D'Or Village", 'Morcellement St Andre', 'Quartier Militaire', 'Providence', 'Vuillemin', 'Saint Pierre', 'Kendra', 'La Laura',
  'Beau Bois', 'Petit Verger', 'Circonstance', 'Moka', 'Bois Cheri Moka', 'Bois Cheri South', 'Grand Bassin', 'Bambous', 'Geoffroy', 'Flic En Flac', 'Cascavelle', 'Black River', 'Tamarin',
  "Trou D'Eau Douce", 'Trou Aux Biches', 'Vallee Des Pretes', 'Chemin Grenier', 'Allee Brillant', 'Riviere du Rempart', 'Saint Martin Beau Bassin',
  'Pointe Aux Piments', 'Pointe Aux Sables', 'Pointe Aux Cannoniers', 'La Caverne No.2', 'S.S.R.N.Hospital', 'Tribecca Mall', 'Bagatelle', 'Bagatelle Mall', 'Dr. A. G. Jeetoo Hospital',
  'Reunion', 'Riverside', 'Trois Bras', 'Belle Vue Maurel', 'Mon Gout', 'GRNW', 'La Brasserie', 'Jin Fei',
].map((name) => ({ name }))

let passes = 0
let failures = 0
function check(name: string, guess: string, expected: string | null) {
  const got = matchLocality(guess, CATALOGUE, (r) => r.name)
  const ok = (got?.row.name ?? null) === expected
  if (ok) passes++
  else failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(guess)} -> ${got ? `${got.row.name} (${got.how})` : 'null'}${ok ? '' : `, expected ${expected ?? 'null'}`}`)
}

// --- landmarks answer to their name without the landmark word (11 Oct: 31 Tribeca texts, 0 matched) ---
check('Tribeca alone, one word, the mall spelling', 'Tribeca', 'Tribecca Mall')
check('tribeca in a sentence', 'Delivery at tribeca please', 'Tribecca Mall')
check('Tribecca without Mall', 'tribecca', 'Tribecca Mall')
check('Tribeca Mall, the mall spelling', 'Tribeca mall', 'Tribecca Mall')
check('Tribecca Mall as written', 'tribecca mall', 'Tribecca Mall')
check('Trianon still wins its own word', 'Trianon', 'Trianon')
check('a plain row keeps its name over the mall row', 'Bagatelle', 'Bagatelle')
check('a long last word of a hospital stands alone', 'near jeetoo', 'Dr. A. G. Jeetoo Hospital')
check('a short head ("s s r n") is not an alias', 'near ssrn pls', null)
check('the alias answers inside a sentence like the row would', 'near victoria pls', 'Victoria Hospital')

// --- rule 3: the village beats the town it sits in, in either order ---
check('Anjita: street + village + town', '7 cascades Henrietta vacoas', 'Henrietta')
check('same with commas and capitals', '7 Cascades, Henrietta, Vacoas', 'Henrietta')
check('village + town, no street', 'Henrietta vacoas', 'Henrietta')
check('phone first, then the address', '57641512 7 cascades Henrietta vacoas', 'Henrietta')
check('a street before the village', 'Mitram Rama Camp Roches street Henrietta Vacoas 57043100', 'Henrietta')
check('town FIRST, then the suburb', 'Am in port louis..les salines..', 'Les Salines')
check('town, comma, village', 'I live at pamplemousses, bois rouge', 'Bois Rouge')
check('town then village, no comma', 'Ah ok terre rouge le hochet', 'Le Hochet')
check('"At" + town + village', '58000221 At Flacq Bramsthan', 'Bramsthan')
check('town - suburb', 'Hi, need one C-001 to be delivered this week in Port Louis - Tranquebar', 'Tranquebar')
check('town then suburb', 'At Vacoas Glen park', 'Glen Park')
check('suburb then town', 'Perrier Rd Glen park vacoas', 'Glen Park')
check('landmark + town + suburb', '59133549 DAV COLLEGE PORT LOUIS NEAR CHAMP DE MARS', 'Champ De Mars')
check('two-word town + village', 'At providence quartier militaire', 'Providence')
check('two-word village + town', 'St Antoine Camp Fouquereaux Phoenix', 'Camp Fouquereaux')
check('suburb + two-word town', 'delivery at 11 Avenue Pellican Sodnac Quatre Bornes', 'Sodnac')
check('hamlet + large village', 'Branch rd gros billot new Grove. 54590651', 'Gros Billot')
check('village + district centre', 'address : Cemetery road , Riche Mare, Flacq.', 'Riche Mare')
check('village + "Central Flacq"', 'Name: Chotuck Vijay Add: Hanuman Road, Riche-Mare, Central Flacq. Mob: 57966188', 'Riche Mare')
check('village + town, Creole', 'Dpend ki jour ou kpv fer livraison.... Mo habite la Marie vacoas...', 'La Marie')
check('two towns: the first one written', 'Beau Bassin Rose Hill', 'Beau Bassin')
check('two villages: the first one written', 'Royal road la rosa new grove', 'New Grove')
check('village + "st pierre"', 'La laura st pierre', 'La Laura')
check('village + "st pierre" + chatter', 'Circonstance st pierre tel 59176396 ou 57768135 mo bizin only 1 mercie', 'Circonstance')
check('landmark + "st pierre"', 'deliver 2 at garage navin beau bois st pierre plz', 'Beau Bois')

// --- "St" is Saint, not street ---
check('lane + St Paul', 'Balgobin lane st paul', 'St Paul')
check('St Paul + typo town', 'Hii need one portable mini steam iron st paul phoeinx', 'St Paul')
check('"@St Paul"', 'Hi can I get one plz delivery @St Paul', 'St Paul')
check('"Ste" spelling', 'At 32 route bassin le cornue ste croix', 'St Croix')
check('"Saint" spelling of an "St" row', 'saint croix', 'St Croix')
check('"St" spelling of a "Saint" row', 'st pierre', 'Saint Pierre')
check('village + "st luis"', 'Surinam st luis', 'Surinam')
check('landmark + St Croix', 'Station st croix', 'St Croix')
check('"a st aubin"', '́dans. Le sud a st aubin 1 produit 475 merci', 'St Aubin')
check('"mcb st jean"', 'Is it ok at mcb st jean', 'St Jean')
check('"<name> st" at the end is a street', 'Labourdonnais st', null)
check('"<name> st <town>" is a street', 'Shenaz Hosenbux Labourdonnais st curepipe 57640215', 'Curepipe')

// --- rule 2: a street name is never the locality ---
check('avenue + village name elsewhere on the island', '2 Absorbent Bath MAT, CASH ON DELIVERY 57869455 avenue telfair, quatre bornes', 'Quatre Bornes')
check('<name> street in another town', 'Nazima Elyhee, 6 G Lislet Geoffroy street , Curepipe,57337419', 'Curepipe')
check('<name> street, capitals', 'Prakash Tel 5 9454146 C & R COURT LABOURDONNAIS ST PORT LOUIS', 'Port Louis')
check('impasse + rue', '18 Impasse Labourdonnais, Rue Couvent Curepipe', 'Curepipe')
check('<name> road in a far village', "Dootooa Suman Bassin Road Poudre d'or village", "Poudre D'Or Village")
check('route + name', 'Merry Gold Residence Route Bassin Quatre Bornes', 'Quatre Bornes')
check('<name> street + village', 'Kasee Antish Robinson street creve coeur 59267411', 'Creve Coeur')
check('ecole + northern village, in Rose Hill', '57668203 ecole notre dame de Lourde celicourt Antelm Rose Hill', 'Rose Hill')
check('route des + town name, then the real locality', 'Dhoomun Haajarah 14 Rte des Pamplemousses,st croix (I&You Supermarket). 58006660', 'St Croix')
check('town street + village', '58517343 Bambous street lower vale', 'Lower Vale')
check('rue + name, then suburb + town', 'Rayyan snack 5 rue velore Camp yoloff Port louis 5751 4938', 'Camp Yoloff')
check('X Avenue Y: the avenue is X', 'Wellington Avenue Rose Hill', 'Rose Hill')
check('X Avenue Y, X is also a locality', 'Phone No57711789 address188C Ollier avenue Quatre -Bornes.', 'Quatre Bornes')
check('X Avenue Y, suburb', 'Need one at 4, Mouettes Avenue Sodnac 59146089 T. Bucha', 'Sodnac')
check('Avenue X Y: the avenue is X', '2 Absorbent Bath MAT 66b avenue Telfaire quatre bornes', 'Quatre Bornes')
check('<name> Rd + village', '57716665, Bon Air Rd( nr Chimney), Morcellement St Andre. Thanks', 'Morcellement St Andre')
check('a road named for a town, written alone, stays empty', 'quatre bornes road', null)
check('street name alone stays empty', 'avenue telfair', null)
check('<name> street alone stays empty', 'labourdonnais street', null)
check('<locality> rd alone stays empty', 'Palma rd quarter borne', null)
check('route <locality> alone stays empty', 'Je suis à la Route Bois Cheri Moka', null)
check('a locality row that contains "road"', 'couvent de lorette road', 'Couvent De Lorette Road')
check('a town whose name starts with "chemin"', 'Keenoo Street Chemin Grenier', 'Chemin Grenier')
check('a row whose name starts with "allee", before its town', 'Allee brillant, vacoas. 52571577', 'Allee Brillant')
check('route vers X: X is a direction', 'Triolet route vers pointe aux piments', 'Triolet')
check('Avenue X Y with Y unreadable stays empty', 'Both, logambal chinna Thumbee 66b avenue Telfaire quarte borne 5767 0530', null)

// --- landmarks keep their namesake, below a plain locality ---
check('mall named after the suburb', 'Cascavelle Mall please', 'Cascavelle')
check('hospital named after the suburb', 'At candos hospital plz', 'Candos')
check('a hospital that is itself a row', 'At VICTORIA HOSPITAL CANDOS', 'Victoria Hospital')
check('shopping mall + "st pierre"', '57768350 Kendra shopping mall st pierre', 'Kendra')
check('school lane named after the village', 'Mont Ida school lane Ramkhelawon 57564040', 'Mont Ida')
check('market named after the cite', 'I work at cite martial market', 'Cite Martial')
check('mall named after a place, real locality in brackets', '1 unit tree oily glue @ Rs 475 for delivery near Plaisance Shopping mall (Gros Billot)', 'Gros Billot')

// --- rule 1: exact runs before fuzzy ones ---
check('a surname one typo from a locality', '54949313 Donatella Cassia, 8 rubens street ville noire, mahebourg', 'Ville Noire')
check('typo in the only place named', 'Beline road, trou deau duce', "Trou D'Eau Douce")
check('street-named exact run, then a glued town', 'Boundary Road Rosehill .', 'Rose Hill')
check('chemin + locality, then a glued town', 'Chemin lescalier plainemagnien', 'Plaine Magnien')
check('<name> Rd, then a one-l spelling', 'Grand bas fond Rd, lallmatie', 'Lalmatie')

// --- row names that contain filler words are matched whole ---
check('"Residence" before a row', 'Résidence la cure NHDC', 'La Cure')
check('"cite" row', 'Miko Percy 15Rubinstein cite valijee 58267438', 'Cite Valijee')
check('"cite la cure" row beats "la cure"', 'cite la cure', 'Cite La Cure')
check('"Morcellement" row with a dot', 'I am at morcellement st.andre..', 'Morcellement St Andre')
check('French name of an English row', 'Bonjour mo bizin 1 livrezon village du tamarinier riviere noire number 5452 8834', 'Black River')
check('"no2" glued', '58052481 la caverne no2 vacoas', 'La Caverne No.2')
check('"no.1vacoas" glued', 'At hollyrood no.1vacoas', 'Vacoas')
check('a row name made of initials', 'Good morning Can i get my 1 rivet adapter Today at s,s,r,n hospital Till 3,00pm', 'S.S.R.N.Hospital')

// --- words that only look like shorthand or fragments ---
check('"pl" is please, not Port Louis', '2 pl. Contact no 5773 3354 Address Beau-Bassin', 'Beau Bassin')
check('"Pl deliver" is please', 'Pl deliver a set at Temple Road , Riviere Du Rempart', 'Riviere du Rempart')
check('"in beau bassin" is not inside "st martIN BEAU BASSIN"', 'In Beau bassin', 'Beau Bassin')
check('whole-word fragment still matches', 'aux biches', 'Trou Aux Biches')

// --- one locality in a longer text, as before ---
check('street first', 'La Tour Road vacoas', 'Vacoas')
check('street after', 'Trou deau douce beline road', "Trou D'Eau Douce")
check('morcellement + three-word locality', 'Morc Swan, Flic en Flac', 'Flic En Flac')
check('house number + locality', '5, jackson road vacoas', 'Vacoas')
check('sentence around a town', 'Do you delivery Beau bassin please', 'Beau Bassin')
check('shorthand inside a sentence', 'cpe pls', 'Curepipe')

// --- the direct passes are unchanged ---
check('exact', 'Henrietta', 'Henrietta')
check('shorthand', 'Cpe', 'Curepipe')
check('base name beats its extensions', 'ebene', 'Ebene')
check('fragment of a name', 'quatre', 'Quatre Bornes')
check('one-typo fuzzy', 'Vallee des pretres', 'Vallee Des Pretes')
check('accent and apostrophe folded', "Trou d'eau douce", "Trou D'Eau Douce")
check('a two-word window must not match by fragment', 'douce beline', null)
check('a street alone stays empty', 'royal road', null)
check('empty', '', null)

// --- the whole message, exact names only (what the draft reads before the model) ---
// Supramarien (11 Oct): "Amaury" on its own line among the name and number was
// routed by the panel yet the draft asked where to deliver. Fuzzy is off for a
// whole message: it read "let me the amount" as The Mount.
const WHOLE = [...CATALOGUE, { name: 'Amaury' }, { name: 'The Mount' }]
function whole(name: string, text: string, expected: string | null) {
  const got = matchAddress(text, WHOLE, (r) => r.name, { fuzzy: false })
  const ok = (got?.row.name ?? null) === expected
  if (ok) passes++
  else failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(text)} -> ${got ? `${got.row.name} (${got.how})` : 'null'}${ok ? '' : `, expected ${expected ?? 'null'}`}`)
}
// The extracted string and the pre-model whole-message scan must agree.
for (const [text, expected] of [
  ['bbassin', 'Beau Bassin'],
  ['bbasssin', 'Beau Bassin'],
  ['B. Bassin', 'Beau Bassin'],
  ['B-Basssin', 'Beau Bassin'],
  ['Chateaux neuf bbassin', 'Beau Bassin'],
  ['Please deliver to Châteaux Neuf, BBasssin.', 'Beau Bassin'],
  ['Chebel B.Bassin', 'Chebel'],
  ['Bassin', 'Bassin'],
  ['Bassin Quatre Bornes', 'Bassin'],
  ['Grand Bassin', 'Grand Bassin'],
  ['St Martin Beau Bassin', 'Saint Martin Beau Bassin'],
  ['B. Bassin Road Quatre Bornes', 'Quatre Bornes'],
  ['Route de Beau Bassin, Rose Hill', 'Rose Hill'],
  ['Bassin or Beau Bassin', null],
  ['Bassin\nNo, Beau Bassin', 'Beau Bassin'],
  ['Bois Chéri', null],
  ['Mo reste Bois Chéri', null],
  ['Bois Chéri, Moka', 'Bois Cheri Moka'],
  ['Bois Cheri South', 'Bois Cheri South'],
  ['Bois Chéri du Sud', 'Bois Cheri South'],
  ['Bois Cheri\nSud', 'Bois Cheri South'],
  ['Bois Cheri\nContact 50000000\nMoka', 'Bois Cheri Moka'],
  ['Bois Cheri Moka ou South', null],
  ['Bois Chéri Road, Vacoas', 'Vacoas'],
  ['Pointe aux piment', 'Pointe Aux Piments'],
  ['May i have one please.! I am at Pointe aux Pimeny', 'Pointe Aux Piments'],
  ['Pointe o piments', 'Pointe Aux Piments'],
  ['Pointe aux Sables', 'Pointe Aux Sables'],
  ['Pointe aux canonniers', 'Pointe Aux Cannoniers'],
  ['Pointe aux unknown', null],
  ['BB cream please', null],
] as const) {
  check('distinct locality, extracted', text, expected)
  whole('distinct locality, customer message', text, expected)
}
// --- one name, several places (riders, 18 Oct): Reunion Maurel parcels went to the Vacoas route ---
check('Reunion alone is not a locality', 'Reunion', null)
check('Riverside alone is not a locality', 'Riverside', null)
check('a typo of Reunion alone is not either', 'reunon', null)
check('Reunion Maurel is the north', 'Reunion Maurel', 'Petit Raffray')
check('Reunion Vacoas is the VAC09 row', 'Reunion Vacoas', 'Reunion')
check('Riverside Phoenix', 'Riverside phoenix', 'Phoenix')
whole('real: Reunion Maurel, Trois Bras, Petit Raffray', 'Beige, blue, grey. Address: Reunion Maurel, Trois Bras, Petit Raffray.', 'Petit Raffray')
whole('real: moral typo + 3 bras', 'Réunion moral  3 bras petit raffrey', 'Petit Raffray')
whole('real: rafrait typo still north', '1 please adresse reunion  maurel petit rafrait near sss boy', 'Petit Raffray')
whole('real: Reunion road is a street in Vacoas', 'Reunion road Sadally Vacoas near winners', 'Vacoas')
whole('real: Riverside phoenix', '57600506 . Riverside phoenix', 'Phoenix')
whole('real: Riverside Lane Pamplemousses', 'Riverside Lane II, Pamplemousses', 'Pamplemousses')
whole('real: Riverside Rd Mon Gout', '59803247 Riverside Rd Mon gout', 'Mon Gout')
whole('answer after the question: Reunion then vacoas', 'reunion\nvacoas', 'Reunion')
whole('answer after the question: Reunion then trois bras', 'reunion\ntrois bras', 'Petit Raffray')
whole('Reunion alone in a sentence', 'ok deliver to reunion tomorrow', null)
{
  const amb = ambiguousLocalityIn('ok deliver to reunion tomorrow', WHOLE, (r) => r.name)
  const ok = amb?.name === 'Reunion' && amb.options.length === 2 && ambiguousLocalityIn('Reunion Vacoas', WHOLE, (r) => r.name) === null && ambiguousLocalityIn('Royal road', WHOLE, (r) => r.name) === null
  if (ok) passes++
  else failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ambiguousLocalityIn offers the options only when unresolved: ${JSON.stringify(amb)}`)
}
whole('Supramarien: place on its own line', 'want to buy it\nMr supanee supramanien\nAmaury\n57589907', 'Amaury')
whole('place inside a sentence', 'Curepipe is possible please ? And is payment on delivery ?', 'Curepipe')
whole('village beats town in a whole message', 'yes pls deliver 7 cascades Henrietta vacoas tomorrow', 'Henrietta')
whole('no fuzzy on a whole message', 'ok let me the amount pls', null)
whole('no place named', 'Yes please 🙏 Rs 399 right ?', null)
whole('a street alone stays empty', 'Royal road, next to the filling station', null)

// --- S@b (22 Oct): "Curepipe" alone, then "Working hours - forest side / After working hours - eau coulee" ---
{
  const AREA = [...WHOLE, { name: 'Forest Side' }, { name: 'Eau Coulee' }, { name: 'Floreal' }, { name: 'Wooton' }]
  const names = AREA.map((r) => r.name)
  const nameOf = (r: { name: string }) => r.name
  const expect = (label: string, got: unknown, want: unknown) => {
    const ok = JSON.stringify(got) === JSON.stringify(want)
    if (ok) passes++
    else failures++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : `, expected ${JSON.stringify(want)}`}`)
  }
  const curepipe = AREA.find((r) => r.name === 'Curepipe')!
  const ask = broadTownAsk({ named: curepipe, nameOf, businessTexts: ['Which locality do you want delivery to?'] })
  expect('Curepipe alone asks where exactly', { name: ask?.name, asked: ask?.asked, first: ask?.options[0] }, { name: 'Curepipe', asked: false, first: 'Forest Side' })
  expect('asked once in English', broadTownAsk({ named: curepipe, nameOf, businessTexts: ['Where exactly in Curepipe - Forest Side, Eau Coulee, Floreal or centre?'] })?.asked, true)
  expect('asked once in French', broadTownAsk({ named: curepipe, nameOf, businessTexts: ['Ou exactement a Curepipe ?'] })?.asked, true)
  expect('an ordinary town never asks', broadTownAsk({ named: AREA.find((r) => r.name === 'Floreal')!, nameOf, businessTexts: [] }), null)
  expect('working-hours place wins the split', workingHoursLocality('Ok\nWorking hours - forest side \n\nAfter Working hours - eau coulée', names), 'Forest Side')
  expect('our reply carries the same split', workingHoursLocality('We updated your notes: deliver to Forest Side during working hours, and Eau Coulée after.', names), 'Forest Side')
  expect('one place with hours is not a split', workingHoursLocality('deliver to Forest Side during working hours please', names), null)
  expect('two places without hours decide nothing', workingHoursLocality('Forest Side or Eau Coulee, whichever is easier', names), null)
  whole('the area answer beats the town', 'Curepipe\nWorking hours - forest side', 'Forest Side')

  // 28 Nov: the three AI bookings staff had to move.
  whole('G.R.West is GRNW (was booked Quatre Bornes by the model)', '36 route Paille G.R.West', 'GRNW')
  whole('GR West', 'GR West', 'GRNW')
  whole('g.r.n.w', 'Delivery g.r.n.w 57000000', 'GRNW')
  whole('glued suburb + town', 'Glenpark vacoas', 'Glen Park')
  whole('glued suburb alone', 'Labrasserie, Curepipe', 'La Brasserie')
  whole('glued TOWN is not matched, so the suburb beside it still wins', 'Yes Manoj 52520991 La Marie portlouis', 'La Marie')
  whole('glued town alone matches nothing (the typo pass / model decide)', 'deliver portlouis', null)
  whole('Qbornes (Soorlah, 29 Nov)', 'Qbornes', 'Quatre Bornes')
  whole('Qbornes with the number', 'Qbornes 57771920', 'Quatre Bornes')
  whole('Rhill', 'Rhill', 'Rose Hill')
  whole('jinfei glued (6 letters, two real words)', 'Yes delivery at jinfei between 9am to 4 pm', 'Jin Fei')
  whole('jinfet typo (Vanishah, 29 Nov)', 'Delivery for 2 at jinfet', 'Jin Fei')
}

console.log(`${passes} passed, ${failures} failed`)
if (failures) process.exit(1)
