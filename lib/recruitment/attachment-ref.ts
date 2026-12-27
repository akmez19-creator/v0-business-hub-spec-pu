import 'server-only'
import {createHash} from 'node:crypto'

// A stable join key for the two transcript views, never a bearer token.
// The attachment route still verifies the session and original channel.
export function attachmentRef(applicantId:string,channel:string,inboundId:string,received:Date):string {
  return createHash('sha256').update(JSON.stringify([applicantId,channel,inboundId,+received])).digest('hex')
}
