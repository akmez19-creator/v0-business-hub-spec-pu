export type Role = 'admin' | 'storekeeper'
export type Settings = {
  mode: 'paused' | 'drafts' | 'automatic'
  intake: 'open' | 'waitlist' | 'closed'
  rate: number
  collect: boolean
  faq: boolean
  invite: boolean
  location: string
  adIds: string[]
}
export type Stage = 'new' | 'waitlist' | 'shortlisted' | 'scheduled' | 'attended' | 'missed' | 'hired' | 'declined' | 'withdrawn'
export type Slot = {
  id: string
  start: string // ISO timestamp, display in Mauritius
  end?: string // An open interview window has no headcount limit.
  autoInvite?: boolean // Explicitly enabled by an administrator for this window.
  capacity: number
  booked: number
  paused: boolean
}
export function bookable(slot: Slot, now = Date.now()) {
  return !slot.paused && (slot.end ? Date.parse(slot.end) > now : Date.parse(slot.start) > now && slot.booked < slot.capacity)
}
export type Applicant = {
  verificationNote?: string
  sourceCheck?: 'edit'|'removed'|'media'|'quoted'|'earlier'|'unavailable'|'reaction'|'activity'|'response'|'receipt'|'mixed'|'text'|'unverified'
  reviewedWithoutReply?:true
  aiReview?: 'eligible' | 'delivery' | 'channel' | 'paused' | 'closed' | 'protected' | 'unclear'
  replyState?: 'queued' | 'sending' | 'answered' | 'finished' | 'review' | 'other'
  id: string
  name: string
  channel: 'messenger' | 'whatsapp' | 'manual'
  business: 'MBM' | 'DBM'
  details: string
  writtenApplication?: import('./written-application').WrittenApplication
  intake?: import('./intake').IntakeFacts
  workRegions?: string[]
  stage: Stage
  slotId: string | null
  owner: string | null // staff name
  mine: boolean
  lastAt: string
  messages: { direction: 'in'|'out', at: string, text: string,
    attachmentRef?:string, eventKind?:'edit'|'removed'|'reaction'|'file' }[]
  draft: string | null
  reason: string | null // staff follow-up needed
  canReply: boolean
  sendStatus: 'sending' | 'sent' | 'failed' | 'unknown' | null
}
export type JobCommentSummary = {id:string, business:string, at:string, text:string, answered:boolean, hidden:boolean}
export type Desk = {
  background?: {lastScan:string, enabled:boolean, queued:number, checked:number}
  continued?: { queued:number, skipped:number }
  interviews?: { invited: number, booked: number, awaiting: number, responded: number, before: number }
  jobComments?: JobCommentSummary[]
  capacity?: { used: number, limit: number, queued: number }
  role: Role
  revision: number
  settings: Settings
  applicants: Applicant[]
  slots: Slot[]
  activity: { at: string, actor: string, action: string }[]
}
export type Action =
  | { type: 'continueAI', ids: string[] }
  | { type: 'settings', settings: Settings }
  | { type: 'pause' }
  | { type: 'createSlot', start: string, capacity: number }
  | { type: 'createWindow', start: string, end: string, autoInvite?: boolean }
  | { type: 'windowState', id: string, paused: boolean }
  | { type: 'slot', id: string, capacity: number, paused: boolean }
  | { type: 'add', name: string, details: string, business: 'MBM'|'DBM' }
  | { type: 'edit', id: string, name: string, details: string }
  | { type: 'stage', id: string, stage: Stage }
  | { type: 'book', id: string, slotId: string }
  | { type: 'take' | 'release' | 'resolve', id: string }
  | { type: 'reply', id: string, text: string }
export type Command = Action & { revision: number }
