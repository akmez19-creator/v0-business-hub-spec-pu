import type { Client } from 'pg'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import type { Desk, Slot } from './contract'
import { invitation, languages, offeredInterview } from './invitations'

type Group = { booked: string|null, reply: string|null, responded: boolean, n: number }

// Read-only. A reply to an invitation is not consent, and neither a staff
// questionnaire nor an application receipt on its own counts as an invitation.
export async function interviewSummary(db:Client, diary:Slot[], place:string):Promise<NonNullable<Desk['interviews']>> {
  const totals={invited:0,booked:0,awaiting:0,responded:0,before:0}
  const active=diary.filter(s=>s.autoInvite && !s.paused && s.end && Date.parse(s.end)>Date.now())
  if (!place.trim() || !active.length) {
    totals.before=(await db.query(`select count(*)::int n from recruitment.applicants
      where channel<>'manual' and (slot_id is null or stage not in ('scheduled','attended','missed','hired'))`)).rows[0].n
    return totals
  }
  // Prefilter by the last line, shared by current and previous document
  // instructions. Verify the full latest offer below, including day and venue.
  const endings=languages.map(lang=>'%\n'+invitation(active[0],place,lang).split('\n').at(-1))
  const b=AUTOPILOT_BUSINESSES
  const groups=await db.query<Group>(`
    select case when a.stage in ('scheduled','attended','missed','hired') then a.slot_id end booked,
      latest.reply, case when latest.created_at is null then false
        when a.channel='whatsapp' then exists (
          select from public.whatsapp_messages m where m.phone_number_id=case a.business when 'MBM' then $1 else $2 end
            and m.wa_id=a.contact and m.created_at>latest.created_at and m.direction='in' and m.type<>'external')
        else exists (
          select from public.messenger_messages m where m.page_id=case a.business when 'MBM' then $3 else $4 end
            and m.psid=a.contact and m.created_at>latest.created_at and m.direction='in')
      end responded, count(*)::int n
    from recruitment.applicants a
    left join lateral (
      select t.reply, sent.created_at from recruitment.turns t
      cross join lateral (
        select m.created_at from public.whatsapp_messages m where a.channel='whatsapp' and m.id=t.outbound_id
          and m.phone_number_id=case a.business when 'MBM' then $1 else $2 end and m.wa_id=a.contact
          and m.direction='out' and m.type='text' and m.status in ('sent','delivered','read') and m.body=t.reply
        union all
        select m.created_at from public.messenger_messages m where a.channel='messenger' and m.mid=t.outbound_id
          and m.page_id=case a.business when 'MBM' then $3 else $4 end and m.psid=a.contact
          and m.direction='out' and m.body=t.reply and coalesce(m.raw#>>'{message,is_deleted}','false')<>'true'
      ) sent
      where t.applicant_id=a.id and t.channel=a.channel and t.status='sent' and not t.restricted
        and t.outbound_id<>'' and t.sent_at>t.received and sent.created_at>t.received and t.reply like any($5::text[])
      order by sent.created_at desc,t.sent_at desc,t.inbound_id desc limit 1
    ) latest on true
    where a.channel<>'manual' group by 1,2,3`,
    [b.made_by_moris.phoneNumberId,b.destockage.phoneNumberId,b.made_by_moris.pageId,b.destockage.pageId,endings])
  const offers=new Map<string,string|null>()
  for (const {booked,reply,responded,n} of groups.rows) {
    if (reply && !offers.has(reply)) offers.set(reply,offeredInterview(reply,active,place)?.slot.id??null)
    const slot=reply && offers.get(reply)
    if (!slot) {
      if (!booked) totals.before+=n
      continue
    }
    totals.invited+=n
    if (booked===slot) totals.booked+=n
    else if (responded) totals.responded+=n
    else totals.awaiting+=n
  }
  return totals
}
