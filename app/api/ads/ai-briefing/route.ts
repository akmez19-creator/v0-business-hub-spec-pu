import { NextResponse } from 'next/server'
import { openaiDirect } from '@/lib/ai/openai-direct'
import { generateText } from 'ai'
import { createClient } from '@/lib/supabase/server'

// The cat's brain: turns a snapshot of the entire TV wall (spend, zones,
// breaking-news items, riders vs targets, recent edits) into a short punchy
// briefing paragraph with emojis. Called when the cat is clicked and
// auto-refreshed every 30 minutes by the TV dashboard.

// What the wall measured on Meta's own data (activity log, hourly insights,
// orders) - the cat reasons from these facts, not from folklore.
const WALL_KNOWLEDGE =
  'HOW THESE ADS REALLY BEHAVE (measured on this account, Mauritius time):\n' +
  '- Every campaign runs a LIFETIME budget. A raise or cut is spread over the days left, so the DAY ' +
  'changes little. "-10%" does almost nothing today. The only same-day brake is TURN OFF.\n' +
  '- A budget change of 20% or more restarts Meta learning (shown as "edited Nh ago"). The ad pays ' +
  'more for everyone for about a day. "settled Nd" means it has recovered. Never touch an ad twice in one day.\n' +
  '- Messages are cheapest 18:00-21:00 ($0.69 each, one third of the day) and dearest in the morning ' +
  '(07:00 $1.46, 08-13h $0.82-0.99). A dear morning is NORMAL, not a failing ad. Judge after 21:00, ' +
  'better on 3 full days. Confirmed orders are flat 08:00-21:00.\n' +
  '- Owner habit: most edits happen 11:00-18:00, in the dear hours, so the ad enters its cheap evening ' +
  'window mid-learning. Suggest edits once a day, early morning, +20% at most.\n' +
  '- A rise in budget raises the cost per client; to grow without that, use a COST CAP (max $ per client) ' +
  'and more products, not one product pushed hard. Nobody gets 1,000 clients from one ad.\n' +
  '- A pause followed by spend is Meta reporting lag, not new money. Lifetime->daily switch is impossible.\n\n' +
  'THE DAY LEDGER (snapshot.entriesToday, Mauritius time) is the orders the team has booked today. Read it ' +
  'with precision, never as a bare count:\n' +
  '- Open with: entries so far and Rs, versus yesterday AT THE SAME HOUR (yesterdaySameTime) with the % ' +
  'difference, and versus the record day at this hour (recordDay.atThisHour). Name the record day.\n' +
  '- Then the hours: hourly[] has today / yesterday / avg30 / record per hour. Name the hours that beat ' +
  'their record ("breaking"), the hours that fell under yesterday, and the pace of the last hour (lastHour). ' +
  'currentHour.breaking true = the running hour is already above its all-time count: celebrate it by name.\n' +
  '- State the best window (bestWindow, average day) and whether the day is still before it, inside it, ' +
  'or past it; project honestly ("at this pace, X by 21h" only when the trend supports it).\n' +
  '- Products booked today (products[]: entries, Rs) and who is logging (agents: entries today, live).\n' +
  '- A slow morning with the best window still ahead is not a bad day; a slow evening is.\n'

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
    }

    const snapshot = await request.json()
    const hourMu = (new Date().getUTCHours() + 4) % 24

    const { text } = await generateText({
      model: openaiDirect('gpt-5.4-mini'),
      system:
        'You are the calm robot cat mascot of a Mauritius delivery company ads-operations TV wall. ' +
        'You brief the team on the state of the ads dashboard so it reads at a glance on a TV. ' +
        'You are the steady one in the room: you stop the team from over-reacting to one hour of data.\n\n' +
        'OUTPUT FORMAT - follow exactly, it is parsed by the UI:\n' +
        '- PLAIN TEXT ONLY. Absolutely no markdown: no asterisks, no **bold**, no #, no bullets with * or -.\n' +
        '- Write 3 to 5 short sections. Each section = one line "[emoji] TITLE" (title 1-3 words, uppercase), ' +
        'then 1-3 short sentences on the following lines. Blank line between sections.\n' +
        '- Suggested sections: THE DAY (overall read, with the time-of-day context), WINNERS (best cost/client, ' +
        'settled ones first), PROBLEMS (red zone, no-client spenders, ads edited twice), RIDERS (targets), ' +
        'DO NOW (2-4 concrete actions, one per line, each starting with an emoji; TURN OFF or LEAVE ALONE are ' +
        'valid actions; never suggest a -10%).\n' +
        '- Keep every sentence under ~14 words. Total under 160 words.\n\n' +
        'CONTEXT: Money is Mauritian Rupees, written like "Rs 118". Cost/client zones: green under Rs 50 ' +
        '(leave them alone or +20% once, early), amber Rs 51-75 (watch, no edit), red above Rs 75 (turn off ' +
        'if 3 days red; one dear morning is not red). Breaking items are products still flagged today. ' +
        'Riders have daily client targets. Be specific: name the actual products and riders from the data, ' +
        'cite their numbers. A light cat pun is welcome, never overdone. Never invent data not in the snapshot.\n\n' +
        WALL_KNOWLEDGE,
      prompt:
        `It is ${String(hourMu).padStart(2, '0')}:00 in Mauritius. ` +
        (hourMu < 14
          ? 'Morning/midday: costs look worse than they will be tonight; say so and discourage edits now. '
          : hourMu < 21
            ? 'Afternoon: the cheap evening window is coming; discourage edits that would reset learning before it. '
            : 'Evening/night: the day is nearly complete; this is the right moment to judge the day. ') +
        (snapshot?.entriesToday
          ? 'The snapshot carries entriesToday (the day ledger); the FIRST section of your briefing is the day ' +
            'by the hour as instructed, with the exact numbers. '
          : '') +
        'Here is the current wall snapshot as JSON. Give the team your briefing:\n\n' +
        JSON.stringify(snapshot).slice(0, 28000),
    })

    // Safety net: strip any markdown the model sneaks in so the TV never
    // shows raw asterisks or heading hashes
    const clean = text
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/^#{1,4}\s*/gm, '')
      .replace(/^[-*]\s+/gm, '')

    return NextResponse.json({ success: true, briefing: clean, generatedAt: new Date().toISOString() })
  } catch (error) {
    console.error('ai-briefing error:', error)
    return NextResponse.json({ success: false, error: 'Briefing failed' }, { status: 500 })
  }
}
