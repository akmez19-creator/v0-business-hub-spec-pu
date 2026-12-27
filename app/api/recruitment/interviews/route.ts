import { z } from 'zod'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { createClient } from '@/lib/supabase/server'
import { todayInMauritius } from '@/lib/business-date'
import { actorFor, control, slots, transaction } from '@/lib/recruitment/store'
import { RecruitmentError } from '@/lib/recruitment/validation'
import { interviewPdf } from '@/lib/recruitment/interview-pdf'

export const dynamic='force-dynamic'
export const runtime='nodejs'
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}
const requestSchema=z.object({
  kind:z.enum(['forms','attendance','blank']),
  slot:z.string().uuid().optional(),
  date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
}).strict().refine(({slot,date})=>!!slot!==!!date)

export async function GET(request:Request) {
  try {
    if (await phoneContext()) throw new RecruitmentError('Open recruitment in your own account.',403)
    const auth=await createClient()
    const {data:{user},error}=await auth.auth.getUser()
    if (error || !user || user.app_metadata?.support_view) throw new RecruitmentError('Sign in with your own account.',401)
    const params=new URL(request.url).searchParams
    const parsed=requestSchema.safeParse(Object.fromEntries(params))
    if (!parsed.success || [...params.keys()].some(key=>params.getAll(key).length>1))
      throw new RecruitmentError('Choose one interview session and print option.',400)
    const {slot,date,kind}=parsed.data
    const input=await transaction(async db=>{
      await actorFor(db,user.id)
      const matches=(await slots(db)).filter(s=>slot ? s.id===slot.toLowerCase() : todayInMauritius(new Date(s.start))===date)
      if (!matches.length) throw new RecruitmentError('Interview session not found.',404)
      if (matches.length>1) throw new RecruitmentError('Choose the exact session in Recruitment.',409)
      const session=matches[0]
      const {settings}=await control(db)
      // Pausing invitations does not cancel confirmed visits. Use the same
      // order for both printouts. Never use a Messenger ID as a telephone.
      const roster=await db.query<{name:string,phone:string|null}>(`select name,
        case when channel='whatsapp' and contact ~ '^230[0-9]{7,8}$' then '+' || contact end as phone
        from recruitment.applicants where slot_id=$1 and stage='scheduled'
        order by lower(name),id`,[session.id])
      if (!roster.rows.length) throw new RecruitmentError('No scheduled interviews for this session.',404)
      const people=roster.rows.map(row=>({
        name:kind==='blank'?'':row.name,phone:kind==='attendance'?row.phone??'':'',
        home:'',vehicle:'',licence:'',availability:'',regions:[],
      }))
      return {slot:session,location:settings.location,rate:settings.rate,people}
    },true)
    const day=todayInMauritius(new Date(input.slot.start))
    const pdf=interviewPdf({...input,kind:kind==='attendance'?'attendance':'forms'})
    return new Response(new Uint8Array(pdf),{headers:{...headers,'Content-Type':'application/pdf',
      'Content-Disposition':'attachment; filename="MBM-interview-'+kind+'-'+day+'.pdf"'}})
  } catch(error) {
    if (error instanceof RecruitmentError) return Response.json({error:error.message},{status:error.status,headers})
    return Response.json({error:'Could not create this interview list. Refresh Recruitment and try again.'},{status:503,headers})
  }
}
