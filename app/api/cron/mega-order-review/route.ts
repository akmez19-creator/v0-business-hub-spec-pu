import { cronAuthorization } from '@/lib/messenger/recovery/cron-auth.mjs'
import { runOrderReview } from '@/lib/mega-ai/order-review'

export const runtime='nodejs'
export const dynamic='force-dynamic'
export const maxDuration=60
const headers={'Cache-Control':'private, no-store'}
const respond=(result:string,status:number)=>Response.json({result},{status,headers})
export async function GET(request:Request) {
  const auth=cronAuthorization(request.headers.get('authorization'),process.env.CRON_SECRET)
  if (auth!=='authorized') return respond('Unavailable',auth==='unconfigured'?503:401)
  if (process.env.VERCEL_ENV!=='production') return respond('Unavailable',403)
  if (request.method!=='GET' || new URL(request.url).search) return respond('Invalid request',400)
  try { return respond(await runOrderReview(),200) }
  catch (error) {
    const code=(error as {code?:string})?.code
    console.error('[mega-ai] Order review failed',typeof code==='string' && /^[0-9A-Z]{5}$/.test(code)?code:'unknown')
    return respond('Review unavailable',503)
  }
}
