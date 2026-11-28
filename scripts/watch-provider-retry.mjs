import pg from 'pg'
const url=new URL(process.env.DB_POSTGRES_URL_NON_POOLING); url.searchParams.delete('sslmode')
const c=new pg.Client({connectionString:url.toString(),ssl:{rejectUnauthorized:false}});await c.connect()
const q=async(s)=>(await c.query(s)).rows
const rows=await q(`select to_char(started_at at time zone 'Indian/Mauritius','HH24:MI:SS') t, error, summary from inbox_ai_agent_runs order by started_at desc limit 4`)
for (const r of rows) console.log(r.t, r.error, JSON.stringify(r.summary?.businesses))
console.table(await q(`select to_char(decided_at at time zone 'Indian/Mauritius','HH24:MI') t, decision, reason, left(reason_detail,50) d, customer_name, to_char(created_at at time zone 'Indian/Mauritius','HH24:MI') created from inbox_ai_agent_actions where decided_at > now()-interval '4 minutes' order by decided_at desc limit 25`))
console.table(await q(`select count(*) still_waiting from inbox_ai_agent_actions h where h.reason in ('standby_model','no_draft') and h.decision in ('held','failed') and h.created_at > now()-interval '24 hours'
 and not exists (select 1 from inbox_reply_audits r where r.thread_key=h.thread_key and r.created_at>h.created_at)
 and not exists (select 1 from inbox_ai_agent_actions a where a.thread_key=h.thread_key and a.created_at>h.created_at)`))
await c.end()
