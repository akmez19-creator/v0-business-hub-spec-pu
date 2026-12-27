import { RecruitmentError } from '@/lib/recruitment/validation'
import { headers, readHistory } from './history'

export const dynamic='force-dynamic'
export const runtime='nodejs'

// Read the saved transcript only, without downloading files, marking messages
// as read, contacting a model or changing a recruitment record.
export async function GET(request:Request) {
  try {
    const {messages}=await readHistory(request)
    return Response.json({messages},{headers})
  } catch(e) {
    return Response.json({error:'Original messages unavailable.'},{status:e instanceof RecruitmentError?e.status:503,headers})
  }
}
