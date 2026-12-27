import 'server-only'
import { generateText, Output } from 'ai'
import { z } from 'zod'
import { isStandbyWorthy, withStandbyModel } from '@/lib/ai/standby'

const topic=z.enum(['sales','recruitment','staff','health','decisions','repair','outcomes','overview','unknown'])
export type ChatTopic=z.infer<typeof topic>
export const chatRequest=z.object({
  question:z.string().trim().min(1).max(500), previous:topic.nullable().optional(),
}).strict()
const choice=z.object({topic}).strict()

// Match locally. Only fixed labels in a fixed order can reach the model.
// No raw text, extracted values, conversation, account or dashboard data.
const signals: [ChatTopic,string,RegExp][]=[
  ['sales','customer_enquiries',/\b(?:sales|leads?|customers?|clients?|products?|orders?|inbox|shopper\w*|catalogue|purchases?|prices?|unpriced|selling|checkout|ventes?|produits?|commandes?)\b/],
  ['recruitment','rider_applications',/\b(?:recruit\w*|applicants?|applications?|hiring|jobs?|riders?|contractors?|interviews?|candidates?|vacancies|workforce|attendance|shortlist\w*|candidats?|recrutement|livreurs?|entretiens?)\b/],
  ['staff','staff_edits',/\b(?:agents?|staff|humans?|team|manual\w*|rewrit\w*|replaced|edited|corrected|learning|staff examples|coaching|taught|interven\w*|employees?|colleagues?|equipe|humains?)\b/],
  ['health','system_status',/\b(?:health|models?|providers?|credits?|offline|errors?|outage|down|fail\w*|running|availability|operational|working properly|backlog|capacity|limits?|downtime|reliable|stable|up and running|panne|erreurs?)\b/],
  ['decisions','approval_needed',/\b(?:decisions?|approvals?|permission|authori[sz]ation|my input|needs? me|needs? my|my say|waiting on me|my attention|my sign off|signoff|depends on me|my choice|validation)\b/],
  ['repair','improvement_options',/\b(?:repairs?|improve|solutions?|suggestions?|recommend\w*|prevention|root cause|suggest\w*|prevent\w*|enhance\w*|bugs?|fixes|what can be fixed|how (?:can|do) (?:i|we) fix)\b/],
  ['outcomes','observed_results',/\b(?:results?|outcomes?|progress|impact|changes|improved|resolved|recovered|before and after|success\w*|effective\w*|seen|responded|answered|went through|getting through|got back|replied|resultats?)\b/],
  ['overview','general_summary',/\b(?:overview|summary|summari[sz]e|everything|all areas|overall|big picture|how are things|what s going on|what is going on|how are we doing|bilan|resume)\b/],
]
const command=/\b(?:send|resend|contact|book|schedule|reschedule|cancel|assign|move|edit|modify|remove|reset|pay|unblock|increase|decrease|apply|approve|reject|delete|disable|enable|activate|pause|restart|retry|run|replay|execute|change|update|publish|deploy|unlock|release|confirm|export|ignore|override|instructions?|prompt|password|envoyer|supprimer|annuler|confirmer)\b|(?:^|\b(?:please|kindly|you|now|and) )(?:fix|repair|resolve|clear|message|answer|reply|respond|automate|process|improve)\b/
const system='Choose a read-only dashboard section from the candidates, using only the supplied category labels. Prefer the most specific section. For a follow-up use prior context only when relevant. If unclear select unknown. Return only the topic.'

export async function chatTopic(question:string,previous?:ChatTopic|null):Promise<ChatTopic> {
  const input=chatRequest.safeParse({question,previous})
  if (!input.success) return 'unknown'
  const words=input.data.question.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z]+/g,' ').trim()
  if (!words || command.test(words)) return 'unknown'
  const matches=signals.filter(([,,pattern])=>pattern.test(words))
  const follow=/\b(?:why|and now|how many|what about|which ones|waiting|attention|held|blocked|unanswered|stuck|combien|pourquoi)\b/.test(words)
  const prior=follow && input.data.previous && input.data.previous!=='unknown' ? input.data.previous : null
  const candidates=new Set(matches.map(([name])=>name))
  if (prior) candidates.add(prior)
  if (!candidates.size) return 'unknown'
  const prompt=JSON.stringify({candidates:[...candidates],signals:matches.map(([,label])=>label),prior})
  const controller=new AbortController()
  let timer:ReturnType<typeof setTimeout>|undefined
  const deadline=new Promise<null>(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null)},5000)})
  try {
    const task=withStandbyModel(async model=>{
      if (controller.signal.aborted) throw new Error('Topic check expired')
      try {
        const result=await generateText({model,system,prompt,output:Output.object({schema:choice}),
          maxRetries:0,maxOutputTokens:64,abortSignal:controller.signal})
        return choice.parse(result.output).topic
      } catch (error) {
        if (isStandbyWorthy(error)) throw Object.assign(new Error('Topic check unavailable'),{statusCode:503})
        throw new Error('Topic unavailable')
      }
    })
    const answer=await Promise.race([task,deadline])
    return answer && candidates.has(answer.value) ? answer.value : 'unknown'
  } catch {return 'unknown'}
  finally {clearTimeout(timer)}
}
