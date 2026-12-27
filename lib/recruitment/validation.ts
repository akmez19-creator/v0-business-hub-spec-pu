import { z } from 'zod'
import type { Command } from './contract'

export class RecruitmentError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}
const revision = z.number().int().nonnegative()
const id = z.string().uuid()
const capacity = z.number().int().min(1).max(50)
const name = z.string().trim().min(1).max(100)
const details = z.string().trim().max(1500)
const settings = z.object({
  mode: z.enum(['paused','drafts','automatic']),
  intake: z.enum(['open','waitlist','closed']),
  rate: z.number().int().min(1).max(9999),
  collect: z.boolean(), faq: z.boolean(), invite: z.boolean(),
  location: z.string().trim().max(180),
  adIds: z.array(z.string().regex(/^\d{1,30}$/)).max(50),
}).strict()
const schema = z.discriminatedUnion('type', [
  z.object({ type:z.literal('continueAI'), revision, ids:z.array(id).min(1).max(500)
    .refine(ids=>new Set(ids.map(i=>i.toLowerCase())).size===ids.length) }).strict(),
  z.object({ type:z.literal('settings'), revision, settings }).strict(),
  z.object({ type:z.literal('pause'), revision }).strict(),
  z.object({ type:z.literal('createSlot'), revision, start:z.string().datetime({offset:true}), capacity }).strict(),
  z.object({ type:z.literal('createWindow'), revision, start:z.string().datetime({offset:true}), end:z.string().datetime({offset:true}), autoInvite:z.boolean().optional() }).strict(),
  z.object({ type:z.literal('windowState'), revision, id, paused:z.boolean() }).strict(),
  z.object({ type:z.literal('slot'), revision, id, capacity, paused:z.boolean() }).strict(),
  z.object({ type:z.literal('add'), revision, name, details, business:z.enum(['MBM','DBM']) }).strict(),
  z.object({ type:z.literal('edit'), revision, id, name, details }).strict(),
  z.object({ type:z.literal('stage'), revision, id, stage:z.enum(['new','waitlist','shortlisted','attended','missed','hired','declined','withdrawn']) }).strict(),
  z.object({ type:z.literal('book'), revision, id, slotId:id }).strict(),
  z.object({ type:z.enum(['take','release','resolve']), revision, id }).strict(),
  z.object({ type:z.literal('reply'), revision, id, text:z.string().trim().min(1).max(1500) }).strict(),
])
export function parseCommand(value: unknown): Command {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new RecruitmentError('Check the fields and refresh if the page is out of date.')
  return parsed.data
}
