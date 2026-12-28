import type { Area } from './wording'

// Only these reviewed literal sentences can appear in a generated change.
// No customer text, external model output, templates or executable input.
export type Suggestion={id:string,area:Area,title:string,phrases:readonly string[]}
export const suggestions: readonly Suggestion[]=[
  {id:'buy-one-or-two',area:'sales',title:'Recognise a request to buy one or two without an item name',
    phrases:['can i buy one','can i buy two','can i buy 1','can i buy 2','can i purchase one','can i purchase two','could i buy one','could i buy two']},
  {id:'would-like-to-buy',area:'sales',title:'Check a missing item when a buyer says they would like to buy',
    phrases:['i would like to buy one','i would like to buy two','i would like to buy 1','i would like to buy 2','i would like to purchase one','i would like to purchase two']},
  {id:'three-items',area:'sales',title:'Check which product a customer wants when they ask for three',
    phrases:['i need three','i need 3','can i have three','can i have 3','i would like three','i would like 3','i would like to order three','i would like to order 3','i would like to buy three']},
  {id:'courier-work',area:'rider',title:'Clarify first enquiries about working as a courier',
    phrases:['i want to be a courier','how do i become a courier','how can i become a courier','i would like to be a courier','do you accept part time couriers','do you accept full time couriers']},
  {id:'delivery-work',area:'rider',title:'Clarify direct applications for delivery work',
    phrases:['i want to join as a delivery partner','how can i apply for delivery work','how to apply for delivery work','i want to do deliveries for your company','i would like to join your delivery team','how to join as a delivery partner']},
  {id:'local-courier',area:'rider',title:'Clarify courier applications in French and Mauritian Kreol',
    phrases:['mo le travay kom livreur','mo anvi fer travay livreur','mo anvi vinn coursier','mo le vinn coursier','je voudrais être coursier','je souhaite être coursier','je veux devenir coursier']},
]
// Build the permitted vocabulary from fixed components, independently of
// the messages. The report can propose only a full, observed combination.
// No arbitrary substring or product, name, location or number is copied.
function combine(...parts:string[][]) {
  return parts.reduce((rows,choices)=>rows.flatMap(row=>choices.map(word=>[row,word].filter(Boolean).join(' '))),[''])
}
const sales=combine(['','hi','hello','please'],
  ['can i buy','could i buy','may i buy','can i purchase','could i purchase','may i purchase',
   'i would like to buy','i would like to purchase','i wish to buy','i wish to order',
   'i need','i would like','can i get','can i have','i will take','i will buy','can i order'],
  ['one','two','three','1','2','3'],['','please','pls','plz','thanks'])
const work=combine(['','hi','hello'],
  ['i want to apply for','how can i apply for','can i apply for','i am interested in','i am looking for','i would like to apply for'],
  ['','part time','full time'],['a rider job','a delivery driver job','delivery work','a courier job','a driver position','a rider position','courier work'],
  ['','please'])
const ruled= new Set(suggestions.flatMap(s=>s.phrases))
const discovery:Suggestion[]=[
  {area:'sales',id:'quantity-request',title:'Ask for the item on other quantity requests',phrases:sales.filter(p=>!ruled.has(p))},
  {area:'rider',id:'job-application',title:'Clarify other explicit job enquiries',phrases:work.filter(p=>!ruled.has(p))},
]
const indexes=discovery.map(rule=>({rule,allowed:new Set(rule.phrases)}))

export function discover(values:Iterable<string>):Suggestion[] {
  const observed=new Set(values)
  return indexes.flatMap(({rule})=>{
    const phrases=rule.phrases.filter(p=>observed.has(p))
    return phrases.length?[{...rule,phrases}]:[]
  })
}
export function allowedPhrase(area:Area,value:string) {
  return suggestions.some(rule=>rule.area===area && rule.phrases.includes(value)) ||
    indexes.some(({rule,allowed})=>rule.area===area && allowed.has(value))
}
