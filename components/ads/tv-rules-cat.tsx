'use client'

import Image from 'next/image'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { X, ChevronLeft, ChevronRight } from 'lucide-react'
import dock from './tv-vision-dock.module.css'

// ============================================================================
// VISION 2030 cat: free-standing mascot (no circle), always playing.
// It cycles through 10 idle animations - batting a ball, juggling, chasing
// its tail, pouncing, snoozing... Click it to open the full-screen VISION
// 2030 guide where the cat explains every rule of the wall, navigable with
// arrows, dots, keyboard (left/right/Esc).
// ============================================================================

// The idle playlist: each entry = cat animation class + which props to show
// Odie plays along: every cat beat names what the dog does at the same time.
//   trot     bouncy jog on the spot, ears flapping
//   fetch    dashes at the cat's ball (forward in depth) and bounds back
//   lick     leans in and licks Garfield's ear while he grooms
//   playbow  front down, rear up, tail going - "come on, play"
//   zoomies  a full 3D spin with hops, pure dog joy
//   flop     out cold on his side next to the napping cat
//   sit      sits straight and watches (on duty)   bark - alarm hops
type OdieMode = 'trot' | 'fetch' | 'lick' | 'playbow' | 'zoomies' | 'flop' | 'sit' | 'bark'
type IdleMode = {
  cat: string
  odie: OdieMode
  balls?: ('cyan' | 'orange' | 'violet')[]
  zzz?: boolean
}
const IDLE_MODES: IdleMode[] = [
  { cat: 'cat-anim-bob', odie: 'trot' }, // 1. gentle breathing sway
  { cat: 'cat-anim-slowblink', odie: 'sit' }, // 2. contented slow blink (real cat trust signal)
  { cat: 'cat-anim-bat', odie: 'fetch', balls: ['cyan'] }, // 3. batting a rolling ball
  { cat: 'cat-anim-groom', odie: 'lick' }, // 4. grooming - rhythmic head-down licks
  { cat: 'cat-anim-tilt', odie: 'playbow' }, // 5. curious head tilt
  { cat: 'cat-anim-earflick', odie: 'zoomies' }, // 6. quick ear-flick shiver
  { cat: 'cat-anim-bounce', odie: 'fetch', balls: ['orange'] }, // 7. hopping with a bouncing ball
  { cat: 'cat-anim-tailchase', odie: 'zoomies' }, // 8. chasing its tail
  { cat: 'cat-anim-stalk', odie: 'sit' }, // 9. low crouch-stalk creep
  { cat: 'cat-anim-juggle', odie: 'sit' }, // 10. juggling three balls
  { cat: 'cat-anim-stretch', odie: 'playbow' }, // 11. big cat stretch
  { cat: 'cat-anim-knead', odie: 'lick' }, // 12. happy kneading (making biscuits)
  { cat: 'cat-anim-pounce', odie: 'fetch', balls: ['violet'] }, // 13. pouncing on a ball
  { cat: 'cat-anim-wiggle', odie: 'zoomies' }, // 14. happy wiggle
  { cat: 'cat-anim-snooze', odie: 'flop', zzz: true }, // 15. quick snooze
]

// ON-DUTY playlist: while ACTION NEEDED has items the cat stops playing and
// works the news line - pacing, pointing at the ticker below, sounding the
// alarm. Same rotation logic as the idle playlist, different energy.
// Odie sits and watches; he only joins in on the alarm.
const ALERT_MODES: IdleMode[] = [
  { cat: 'cat-anim-alarm', odie: 'bark' }, // 1. urgent alarm hop
  { cat: 'cat-anim-pointdown', odie: 'sit' }, // 2. dipping toward the ticker below
  { cat: 'cat-anim-pace', odie: 'sit' }, // 3. anxious quick pacing
  { cat: 'cat-anim-crouch', odie: 'sit' }, // 4. tense low crouch, ready to strike
  { cat: 'cat-anim-headshake', odie: 'sit' }, // 5. disapproving head shake
  { cat: 'cat-anim-alarm', odie: 'bark' }, // 6. alarm again - it IS urgent
  { cat: 'cat-anim-pointdown', odie: 'sit' }, // 7. back to pointing at the queue
]

const BALL_COLORS: Record<string, string> = {
  cyan: 'bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.9)]',
  orange: 'bg-orange-400 shadow-[0_0_10px_rgba(251,146,60,0.9)]',
  violet: 'bg-violet-400 shadow-[0_0_10px_rgba(167,139,250,0.9)]',
}

// What /api/ads/agent-activity returns: the live pulse plus the day ledger
type AgentFeed = {
  totalEntries: number
  agents: {
    agent: string
    entries: number
    entriesLive: number
    amountRs: number
    products: string[]
    lastEntryAt: string
  }[]
  day: {
    entries: number
    amountRs: number
    fromAds: number
    additions: number
    lastHour: number
    lastEntryMinutesAgo: number | null
    lastEntryAt?: string | null
    firstEntryAt: string | null
    busiestHour: { hour: number; entries: number } | null
    hours: { hour: number; entries: number; amountRs: number }[]
    products: { product: string; entries: number; amountRs: number }[]
    yesterdaySameTime: { entries: number; amountRs: number }
    yesterdayFull: { entries: number; amountRs: number }
    hourly: { hour: number; today: number; yesterday: number; avg30: number; record: number; recordDate: string | null }[]
    recordDay: { date: string; entries: number; atThisHour: number } | null
    bestWindow: { from: number; to: number; avgEntries: number } | null
    currentHour: { hour: number; today: number; record: number; recordDate: string | null; breaking: boolean } | null
  } | null
}

const fmtRs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`
const fmtHour = (h: number) => `${String(h).padStart(2, '0')}h`
const fmtDay = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const pct = (now: number, ref: number) => (ref > 0 ? Math.round(((now - ref) / ref) * 100) : null)
const signed = (n: number | null) => (n === null ? '' : `${n > 0 ? '+' : ''}${n}%`)
const muHourNow = () => (new Date().getUTCHours() + 4) % 24

// The "Today by hour" tab of the overlay: every hour of the day against
// yesterday, the 30-day average and the record for that hour, so a slow or
// breaking day is visible row by row, not guessed from one total.
function TodayByHour({
  day,
  vsYesterday,
  vsRecordDay,
  docked,
}: {
  day: AgentFeed['day']
  vsYesterday: number | null
  vsRecordDay: number | null
  docked?: boolean
}) {
  if (!day) {
    return (
      <div className="mt-5 flex flex-1 items-center justify-center text-sm text-cyan-200/70">
        Reading the day{'\u2026'}
      </div>
    )
  }
  const nowH = muHourNow()
  const rows = day.hourly.filter((h) => h.hour >= 6 && h.hour <= 22)
  const max = Math.max(1, ...rows.map((h) => Math.max(h.record, h.today, h.yesterday)))
  const stat = (label: string, value: string, tone = 'text-cyan-50') => (
    <div className="rounded-xl border border-cyan-400/15 bg-cyan-400/5 px-3 py-2">
      <p className="font-mono text-[9px] uppercase tracking-[0.25em] text-cyan-200/60">{label}</p>
      <p className={`mt-0.5 font-mono text-lg font-black tabular-nums ${tone}`}>{value}</p>
    </div>
  )
  return (
    <div className={docked ? dock.hours : 'mt-5 flex flex-1 flex-col gap-4'}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {stat('Entries today', `${day.entries}`, 'text-cyan-50')}
        {stat(
          `vs yesterday ${fmtHour(nowH)}`,
          `${day.yesterdaySameTime.entries} ${signed(vsYesterday)}`,
          vsYesterday !== null && vsYesterday < 0 ? 'text-amber-300' : 'text-emerald-300',
        )}
        {stat(
          day.recordDay ? `record ${fmtDay(day.recordDay.date)}` : 'record',
          day.recordDay ? `${day.recordDay.atThisHour} ${signed(vsRecordDay)}` : '\u2014',
          vsRecordDay !== null && vsRecordDay >= 0 ? 'text-emerald-300' : 'text-cyan-50',
        )}
        {stat(
          'best window',
          day.bestWindow ? `${fmtHour(day.bestWindow.from)}-${fmtHour(day.bestWindow.to)}` : '\u2014',
          'text-cyan-50',
        )}
      </div>

      <div className="grid grid-cols-[2.5rem_1fr_3rem_3rem_3rem_4.5rem] items-center gap-x-3 font-mono text-[10px] uppercase tracking-wider text-cyan-200/60">
        <span>Hour</span>
        <span>Today vs record</span>
        <span className="text-right">Now</span>
        <span className="text-right">Yday</span>
        <span className="text-right">Avg</span>
        <span className="text-right">Record</span>
      </div>
      <div className="-mt-2 flex-1 space-y-1 overflow-y-auto pr-1">
        {rows.map((h, i) => {
          const isNow = h.hour === nowH
          const past = h.hour < nowH
          const breaking = h.today > h.record && h.record > 0
          const under = past && h.today < h.yesterday
          return (
            <div
              key={h.hour}
              className={`guide-line grid grid-cols-[2.5rem_1fr_3rem_3rem_3rem_4.5rem] items-center gap-x-3 rounded-lg px-1 py-0.5 font-mono text-[12px] tabular-nums ${
                isNow ? 'bg-cyan-400/10 ring-1 ring-cyan-400/30' : ''
              } ${h.hour > nowH ? 'opacity-40' : ''}`}
              style={{ animationDelay: `${i * 0.03}s` }}
            >
              <span className={`font-bold ${isNow ? 'text-cyan-200' : 'text-cyan-100/80'}`}>{fmtHour(h.hour)}</span>
              <span className="relative h-3 overflow-hidden rounded-sm bg-white/5">
                <span className="absolute inset-y-0 left-0 bg-white/15" style={{ width: `${(h.record / max) * 100}%` }} />
                <span className="absolute inset-y-0 left-0 border-r border-amber-300/70" style={{ width: `${(h.yesterday / max) * 100}%` }} />
                <span
                  className={`absolute inset-y-0 left-0 rounded-sm ${breaking ? 'bg-emerald-400' : under ? 'bg-amber-400/80' : 'bg-cyan-400'}`}
                  style={{ width: `${(h.today / max) * 100}%` }}
                />
              </span>
              <span className={`text-right font-black ${breaking ? 'text-emerald-300' : under ? 'text-amber-300' : 'text-cyan-50'}`}>
                {h.hour <= nowH ? h.today : '\u00b7'}
              </span>
              <span className="text-right text-cyan-100/70">{h.yesterday}</span>
              <span className="text-right text-cyan-100/70">{h.avg30}</span>
              <span className="text-right text-cyan-100/70" title={h.recordDate ? fmtDay(h.recordDate) : undefined}>
                {h.record}
                {breaking ? ' \u2191' : ''}
              </span>
            </div>
          )
        })}
      </div>
      <p className="font-mono text-[9px] uppercase tracking-wider text-cyan-200/50">
        bar = today · grey = record for that hour · amber tick = yesterday · green = record broken · now highlighted
      </p>
    </div>
  )
}

// The guide slides: the cat explains every rule and indicator on the wall
const GUIDE_SLIDES: { title: string; icon: string; lines: string[] }[] = [
  {
    title: 'Cost / Client Zones',
    icon: '\u25cf',
    lines: [
      'GREEN Rs 0-50: winning ads. Leave them alone, or +20% once, early.',
      'YELLOW Rs 51-75: healthy. Watch them, no edit.',
      'RED above Rs 75 for 3 days: turn it off. One red morning is not red.',
      'Every product row carries its zone color bar on the left.',
    ],
  },
  {
    title: 'Action Arrows',
    icon: '\u2191\u2193',
    lines: [
      'Green \u2191 = recommendation to INCREASE budget.',
      'Red \u2193 = recommendation to DECREASE budget.',
      'Pulsing arrow = already actioned today - the edit was detected.',
      'A dot \u00b7 means watch: no action needed yet.',
    ],
  },
  {
    title: 'Edit Improvement Chip',
    icon: '\u25bc%',
    lines: [
      'Products edited today show a chip next to their cost.',
      'Green \u25bc = cost per client DROPPED since the edit. It is working.',
      'Red \u25b2 = cost got WORSE since the edit.',
      'Gray = means no change yet. Hover for the full Rs journey.',
    ],
  },
  {
    title: 'Breaking News Ticker',
    icon: '\u25a0',
    lines: [
      'The red band at the bottom is the action queue.',
      'Priority order: stalled edits first, then NO CLIENTS spenders,',
      'then DECREASE candidates, then INCREASE winners.',
      'When a product is actioned it leaves the ticker automatically.',
    ],
  },
  {
    title: 'Learning Restart',
    icon: '\u23f1',
    lines: [
      'A budget change of 20% or more restarts Meta learning.',
      'The row says "edited Nh ago" (amber) for 24 h: costs are inflated.',
      '"settled Nd" (grey) means it has recovered. Judge THOSE.',
      'One edit per ad per day. Twice = you pay the restart twice.',
    ],
  },
  {
    title: 'Lifetime Budgets',
    icon: '\u221e',
    lines: [
      'Every campaign is a LIFETIME budget spread over the days left.',
      '-10% changes today by almost nothing. It only resets learning.',
      'The only same-day brake is \u23fb TURN OFF.',
      'An ending ad: BUDGET FIRST, then the date. The wall does both.',
    ],
  },
  {
    title: 'The Cheap Hours',
    icon: '\u263e',
    lines: [
      'Messages cost $0.69 from 18:00 to 21:00 - a third of the day.',
      'Mornings cost up to double ($1.46 at 07:00). That is NORMAL.',
      'Edits made at midday reset the ad right before its best hours.',
      'Judge after 21:00, better on 3 full days.',
    ],
  },
  {
    title: 'ON / OFF Logic',
    icon: '\u23fb',
    lines: [
      'Turning an ad OFF is the real brake: spend stops within the hour.',
      'Spend shown after OFF is Meta reporting lag, not new money.',
      'Turning ON asks for a confirmation and is locked 8 s after a flip.',
      'OFF products show a red OFF badge and dim out.',
    ],
  },
  {
    title: 'Product Drill-Down',
    icon: '\u25b8',
    lines: [
      'Click any product row to expand it.',
      'You see every ad campaign it concerns: status, name, spend.',
      'Below: every edit those campaigns received today, timed.',
      '\u00d7N chip = the product runs N campaigns.',
    ],
  },
  {
    title: 'Riders & Targets',
    icon: '\u2691',
    lines: [
      'Each rider shows clients/target: blue on track, amber at 80%,',
      'green when the target is met.',
      'Toggle REGIONS for locality coverage and \u2212/+ target controls.',
      'Targets sync live with the Regions admin module.',
    ],
  },
]

// Parse the AI briefing plain-text protocol ("[emoji] TITLE" header lines
// followed by body lines, blank line between sections) into cards. Falls
// back to a single untitled section for free-form text, and strips any
// stray markdown so asterisks never reach the screen.
function parseBriefing(text: string): { icon: string; title: string; lines: string[] }[] {
  const cleaned = text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#{1,4}\s*/gm, '')
  const blocks = cleaned.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean)
  const sections: { icon: string; title: string; lines: string[] }[] = []
  // Header = optional emoji(s) + a SHORT mostly-uppercase title on its own line
  const headerRe = /^(\p{Extended_Pictographic}[\uFE0F\u200D\p{Extended_Pictographic}]*)?\s*([A-Z][A-Z0-9 /&'!-]{1,28})$/u
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean)
    const m = lines[0]?.match(headerRe)
    if (m && lines.length > 0) {
      sections.push({ icon: m[1] || '', title: m[2].trim(), lines: lines.slice(1) })
    } else if (sections.length > 0 && sections[sections.length - 1].lines.length === 0) {
      sections[sections.length - 1].lines = lines
    } else {
      sections.push({ icon: '', title: '', lines })
    }
  }
  return sections.length > 0 ? sections : [{ icon: '', title: '', lines: [cleaned] }]
}

type VisionView = 'briefing' | 'guide' | 'today' | 'agents'

function VisionLayer({ docked, close, children }: { docked: boolean; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    el.showModal()
    return () => el.close()
  }, [])
  // The native modal traps focus and stays above the wall in browser fullscreen.
  if (docked) return (
    <dialog ref={dialog} className={dock.modal} aria-label="Vision guide"
      onCancel={e => { e.preventDefault(); close() }}
      onClick={e => { if (e.target === e.currentTarget) close() }}>
      {children}
    </dialog>
  )
  return <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/85 backdrop-blur-md"
    onClick={close} role="dialog" aria-modal="true" aria-label="Vision guide">{children}</div>
}

function VisionDock({ mode, alertCount, feed, failed, fresh, last, open, rotation }: {
  mode: IdleMode; alertCount: number; feed: AgentFeed | null; failed: boolean; fresh: boolean
  last: string | null; open: (view: VisionView) => void; rotation: number
}) {
  const day = feed?.day
  const messages = [
    alertCount ? `${alertCount} ${alertCount === 1 ? 'alert needs' : 'alerts need'} a look. Check the list above.` : null,
    day?.currentHour?.breaking ? `New record this hour! ${day.currentHour.today} entries so far.` : null,
    day ? `${day.entries} entries today. Yesterday at this time we had ${day.yesterdaySameTime.entries}.` : null,
    day?.bestWindow ? `Our busiest window is usually ${fmtHour(day.bestWindow.from)} to ${fmtHour(day.bestWindow.to)}.` : null,
    day ? `${day.lastHour} entries in the last hour. Tap the chart to see the day.` : null,
  ].filter(Boolean)
  const line = failed ? 'The entry feed is unavailable. I’ll retry shortly.' :
    messages.length ? messages[rotation % messages.length] : 'Tap Vision for the rules or an AI update.'
  const hours = day?.hourly.filter(h => h.hour >= 6 && h.hour <= 22) ?? []
  const peak = Math.max(1, ...hours.map(h => Math.max(h.today, h.record)))
  const empty = failed ? 'Unavailable' : 'Loading…'
  return (
    <section className={dock.band} aria-label="Vision and live entries">
      <button className={dock.speaker} type="button" onClick={() => open('briefing')} aria-label="Open Vision guide and AI update">
        <span className={dock.stage} data-duty={alertCount > 0}>
          <span className={mode.cat} key={mode.cat}>
            <Image src="/images/tv-cat-v3.png" alt="" fill sizes="84px" className="object-contain object-bottom" />
          </span>
          {alertCount > 0 && <b>{alertCount}</b>}
        </span>
        <span className={dock.copy}>
          <strong>Vision <ChevronRight aria-hidden="true" />{fresh && <span>New update</span>}</strong>
          <span>{line}</span>
        </span>
      </button>
      <button className={dock.pulse} type="button" onClick={() => open('today')} aria-label="See today’s entries by hour">
        <span className={dock.metric}>
          <span>Entries today</span>
          <strong>{day?.entries ?? '—'}</strong>
          <span>{feed ? `+${feed.totalEntries} in 10 min` : empty}</span>
        </span>
        <span className={dock.trend}>
          <span>{day?.currentHour ? `${day.currentHour.today} this hour` : 'By hour'}</span>
          <span className={dock.bars} aria-hidden="true">{hours.map(h => (
            <i key={h.hour} style={{ height: Math.max(2, Math.max(h.record, h.today) / peak * 100) + '%' }}>
              <i style={{ height: h.today / Math.max(h.record, h.today, 1) * 100 + '%' }} />
            </i>
          ))}</span>
          <span>{last ? `Last entry ${last} ago` : 'Today by hour'}</span>
        </span>
      </button>
      <button className={dock.agents} type="button" onClick={() => open('agents')} aria-label="View all agents and products">
        <strong>Agents <ChevronRight aria-hidden="true" /></strong>
        {feed?.agents.length ? feed.agents.slice(0, 3).map(a => (
          <span key={a.agent}><span>{a.agent}</span><b>{a.entries}</b>{a.entriesLive > 0 && <em>+{a.entriesLive}</em>}</span>
        )) : <span>{feed ? 'No entries yet' : empty}</span>}
      </button>
    </section>
  )
}

export function TvRulesCat({
  getSnapshot,
  alertCount = 0,
  clientsToday = null,
  docked = false,
  onGuideOpenChange,
}: {
  getSnapshot?: () => unknown
  docked?: boolean
  onGuideOpenChange?: (open: boolean) => void
  // Live ACTION NEEDED count from the breaking-news ticker. > 0 flips the
  // cat into on-duty mode: red glow, urgent animations, count badge, and it
  // rides the ticker's top edge. 0 = playtime.
  alertCount?: number
  // The header's CLIENTS · TODAY figure (distinct phones on the wall's
  // products, entry_date = today). The cat counts ENTRIES (every row typed
  // today, additions included), so the two can legitimately differ; the
  // cat shows both so nobody reads one as the other. null = header is on
  // another period.
  clientsToday?: number | null
}) {
  const [modeIdx, setModeIdx] = useState(0)
  const [guideOpen, setGuideOpen] = useState(false)
  const [slide, setSlide] = useState(0)
  const onDuty = alertCount > 0
  // Overlay view: the AI briefing is the default, rules guide one tab away
  const [view, setView] = useState<VisionView>('briefing')
  const [autoBrief, setAutoBrief] = useState(false)
  const [briefingFailed, setBriefingFailed] = useState(false)
  const [feedFailed, setFeedFailed] = useState(false)
  const requesting = useRef(false)
  const setGuide = (open: boolean) => {
    if (!open && docked && view === 'briefing') setHasFresh(false)
    setGuideOpen(open)
    onGuideOpenChange?.(open)
  }

  // ---- The cat's AI briefing: a ChatGPT-written paragraph (with emojis)
  // covering everything on the wall. Refreshed on click and every 30 min.
  const [briefing, setBriefing] = useState<string | null>(null)
  const [briefingAt, setBriefingAt] = useState<Date | null>(null)
  const [briefingLoading, setBriefingLoading] = useState(false)
  const [hasFresh, setHasFresh] = useState(false)
  // Latest day ledger, readable from the briefing callback without re-binding it
  const agentFeedRef = useRef<AgentFeed | null>(null)

  // Pointer parallax: the cat leans a few degrees toward the mouse, written
  // straight to CSS variables (no React re-render per mouse move). A TV with
  // no pointer simply keeps the idle sway.
  const stageRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (docked) return
    let raf = 0
    const onMove = (e: PointerEvent) => {
      if (e.pointerType && e.pointerType !== 'mouse') return
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const el = stageRef.current
        if (!el) return
        const r = el.getBoundingClientRect()
        const dx = (e.clientX - (r.left + r.width / 2)) / window.innerWidth
        const dy = (e.clientY - (r.top + r.height / 2)) / window.innerHeight
        el.style.setProperty('--px', `${(dx * 6).toFixed(2)}deg`)
        el.style.setProperty('--py', `${(-dy * 4).toFixed(2)}deg`)
      })
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onMove)
    }
  }, [docked])

  const fetchBriefing = useCallback(async () => {
    if (!getSnapshot || (docked && requesting.current)) return
    requesting.current = true
    setBriefingLoading(true)
    const controller = docked ? new AbortController() : null
    const timeout = controller ? setTimeout(() => controller.abort(), 60_000) : undefined
    try {
      const snapshot = getSnapshot()
      if (docked && (!snapshot || typeof snapshot !== 'object' || !agentFeedRef.current?.day)) {
        throw new Error('Waiting for the wall data')
      }
      const res = await fetch('/api/ads/ai-briefing', {
        method: 'POST',
        signal: controller?.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(snapshot as Record<string, unknown>),
          entriesToday: agentFeedRef.current?.day ?? null,
        }),
      })
      const json = await res.json()
      if (docked && (!res.ok || !json.success || typeof json.briefing !== 'string' || !json.briefing.trim())) {
        throw new Error('No briefing returned')
      }
      if (json.success && json.briefing) {
        setBriefing(json.briefing)
        setBriefingAt(new Date())
        setHasFresh(true)
        setBriefingFailed(false)
      }
    } catch {
      if (docked) {
        setBriefingFailed(true)
        setHasFresh(false)
      }
    } finally {
      clearTimeout(timeout)
      requesting.current = false
      setBriefingLoading(false)
    }
  }, [getSnapshot, docked])

  // A changing snapshot must not restart a tablet's half-hour schedule.
  const latestBriefing = useRef(fetchBriefing)
  useEffect(() => { latestBriefing.current = fetchBriefing }, [fetchBriefing])
  useEffect(() => {
    if (!docked || !autoBrief) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void latestBriefing.current()
    }, 30 * 60_000)
    return () => clearInterval(timer)
  }, [docked, autoBrief, briefingAt])

  // Auto-brief: first one shortly after mount (lets wall data load), then
  // every 30 minutes so the wall always carries a current AI read
  useEffect(() => {
    if (docked || !getSnapshot) return
    const first = setTimeout(fetchBriefing, 20_000)
    const loop = setInterval(fetchBriefing, 30 * 60 * 1000)
    return () => {
      clearTimeout(first)
      clearInterval(loop)
    }
  }, [fetchBriefing, getSnapshot, docked])

  // ---- The day's entry ledger: who is logging right now (last 10 min) AND
  // the whole day in Mauritius time - count, Rs, pace per hour, products,
  // yesterday at the same hour. Polled every 15 s (the route caches its
  // 30-day history, so each poll is one indexed query on today's rows) and
  // again the moment the tab regains focus, so a new entry shows within
  // seconds, not a minute. A 1 s clock re-renders the "last entry Xs ago".
  const [agentFeed, setAgentFeed] = useState<AgentFeed | null>(null)
  const [, setClockTick] = useState(0)

  useEffect(() => {
    let alive = true
    let inFlight = false
    let controller: AbortController | undefined
    const load = async () => {
      if (!alive || inFlight || (docked && document.visibilityState === 'hidden')) return
      inFlight = true
      controller = docked ? new AbortController() : undefined
      const timeout = docked ? setTimeout(() => controller?.abort(), 12_000) : undefined
      try {
        const res = await fetch('/api/ads/agent-activity', { cache: 'no-store', signal: controller?.signal })
        const json = await res.json()
        if (docked && (!res.ok || !json.success || !Array.isArray(json.agents) ||
          !json.agents.every((a: AgentFeed['agents'][number]) => typeof a?.agent === 'string' && Array.isArray(a.products)
            && Number.isFinite(a.entries) && Number.isFinite(a.entriesLive)) ||
          !Number.isFinite(json.totalEntries) || !Number.isFinite(json.day?.entries) ||
          !Number.isFinite(json.day?.lastHour) || !Number.isFinite(json.day?.yesterdaySameTime?.entries) ||
          !Array.isArray(json.day?.hourly))) {
          throw new Error('Incomplete activity feed')
        }
        if (alive && json.success) {
          const feed: AgentFeed = { totalEntries: json.totalEntries, agents: json.agents, day: json.day }
          agentFeedRef.current = feed
          setAgentFeed(feed)
          if (docked) setFeedFailed(false)
        }
      } catch {
        if (alive && docked) {
          agentFeedRef.current = null
          setAgentFeed(null)
          setFeedFailed(true)
        }
      } finally {
        clearTimeout(timeout)
        inFlight = false
      }
    }
    if (docked) queueMicrotask(load)
    else void load()
    const t = setInterval(load, 15_000)
    const clock = setInterval(() => setClockTick((n) => n + 1), 1000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') load()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      alive = false
      controller?.abort()
      clearInterval(t)
      clearInterval(clock)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [docked])

  // "last entry 42s ago" / "3m ago" - from the entry's own timestamp, so it
  // keeps counting between polls
  const lastEntryAgo = (() => {
    const at = agentFeed?.day?.lastEntryAt
    if (!at) return null
    const s = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 1000))
    if (s < 60) return `${s}s`
    const m = Math.round(s / 60)
    if (m < 60) return `${m}m`
    return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
  })()

  // Rotate the active playlist (idle when clear, alert when on duty) -
  // urgent moves rotate faster. Paused while the overlay is open. Each
  // sentence stays long enough to be read twice from across the room.
  useEffect(() => {
    if (guideOpen) return
    const playlist = onDuty ? ALERT_MODES : IDLE_MODES
    const t = setInterval(() => setModeIdx((i) => (i + 1) % playlist.length), onDuty ? 7000 : 10000)
    return () => clearInterval(t)
  }, [guideOpen, onDuty])

  // Restart the rotation cleanly whenever duty state flips
  useEffect(() => {
    setModeIdx(0)
  }, [onDuty])

  // Keyboard navigation for the guide: left/right arrows + Escape
  const onKey = useCallback(
    (e: KeyboardEvent) => {
      if (!guideOpen) return
      if (e.key === 'Escape') {
        if (docked) {
          e.preventDefault()
          e.stopImmediatePropagation()
          if (view === 'briefing') setHasFresh(false)
          onGuideOpenChange?.(false)
        }
        setGuideOpen(false)
      }
      if (view !== 'guide') return // arrows only page the rules slides
      if (e.key === 'ArrowRight') setSlide((s) => (s + 1) % GUIDE_SLIDES.length)
      if (e.key === 'ArrowLeft') setSlide((s) => (s - 1 + GUIDE_SLIDES.length) % GUIDE_SLIDES.length)
    },
    [guideOpen, view, docked, onGuideOpenChange],
  )
  useEffect(() => {
    window.addEventListener('keydown', onKey, docked)
    return () => window.removeEventListener('keydown', onKey, docked)
  }, [onKey, docked])

  const playlist = onDuty ? ALERT_MODES : IDLE_MODES
  const mode = playlist[modeIdx % playlist.length]
  const current = GUIDE_SLIDES[slide]

  // Day ledger comparisons shown in the terminal and the Today tab
  const day = agentFeed?.day ?? null
  const vsYesterday = day ? pct(day.entries, day.yesterdaySameTime.entries) : null
  const vsRecordDay = day?.recordDay ? pct(day.entries, day.recordDay.atThisHour) : null

  // ---- The cat's VOICE: every animation mode has a matching status line,
  // so the comms box always narrates exactly what the cat is doing. The
  // typewriter re-runs on each mode change (keyed by modeIdx).
  // One full sentence per beat, in the cat's own lazy voice. Read from
  // across the room: the owner's eyes need a whole thought in one line,
  // never a chopped fragment.
  const CAT_LINES: Record<string, string> = {
    // on-duty narration - tied to the ACTION NEEDED queue
    'cat-anim-alarm': `Fine, I'm up. ${alertCount} ad${alertCount === 1 ? '' : 's'} need${alertCount === 1 ? 's' : ''} your hand, the red bar below has the list.`,
    'cat-anim-pointdown': 'Look down, the ticker has every ad that needs a decision tonight, I just point.',
    'cat-anim-pace': 'Pacing, because one budget edit per ad per day is the rule and I am counting.',
    'cat-anim-crouch': "Locked on. Turning an ad off is the only brake that works today, a cut just moves tomorrow's money.",
    'cat-anim-headshake': 'Three red days make a bad ad, one red hour makes a Tuesday morning. Relax.',
    // playtime narration - wall is clean
    'cat-anim-bob': 'All clear, the wall is purring and nobody needs to touch a budget right now.',
    'cat-anim-slowblink': 'Slow blink. The settled ads are learning, let them run and keep your hands in your pockets.',
    'cat-anim-bat': 'Batting practice. Odie fetches, I supervise. Zero alerts, the cheapest hours of the day are still coming.',
    'cat-anim-groom': 'Grooming, and Odie is licking my ear again. Morning cost per client is always higher, it is normal.',
    'cat-anim-earflick': 'Ear flick, just static on the line, no alerts, nothing to fix.',
    'cat-anim-stalk': 'Stalking the evening. Eighteen to twenty-one is where a third of our conversations arrive, cheapest too.',
    'cat-anim-knead': 'Making biscuits, profits are rising, which is exactly when people break things by editing.',
    'cat-anim-tilt': 'Odie wants to play. I am scanning the wall, nothing suspicious, I will tell you the second that changes.',
    'cat-anim-bounce': 'Bounce check done, every active ad is green, go eat something.',
    'cat-anim-tailchase': 'Odie has the zoomies, I am chasing my tail, nobody is chasing budgets, which is correct at noon.',
    'cat-anim-juggle': 'Juggling, hands busy, which is the point: hands off the budgets until the three-day read.',
    'cat-anim-stretch': 'Big stretch. Judge an ad on three days, not on the hour you happened to look.',
    'cat-anim-pounce': 'Pounce drill, staying sharp, the wall is quiet and that is good news.',
    'cat-anim-wiggle': 'Happy wiggle, the numbers look good tonight and I had nothing to do with it.',
    'cat-anim-snooze': 'Power nap, Odie too. Wake us after nine, the evening window takes care of itself.',
  }
  // Every other beat the cat reads the ledger aloud instead of narrating the
  // move: the record broken, the hour ahead of yesterday, or the gap.
  const ledgerLines: string[] = []
  if (day) {
    if (day.currentHour?.breaking) {
      ledgerLines.push(
        `Record broken this hour: ${day.currentHour.today} entries since ${fmtHour(day.currentHour.hour)}, the old record for this hour was ${day.currentHour.record}.`,
      )
    }
    const beaten = day.hourly.filter((h) => h.hour < muHourNow() && h.record > 0 && h.today > h.record)
    if (beaten.length) {
      ledgerLines.push(
        `${beaten.map((h) => fmtHour(h.hour)).join(', ')} ${beaten.length === 1 ? 'beat its' : 'all beat their'} 30-day record today, not bad for a Friday.`,
      )
    }
    if (vsYesterday !== null) {
      const gap = Math.abs(day.entries - day.yesterdaySameTime.entries)
      ledgerLines.push(
        vsYesterday >= 0
          ? `${day.entries} entries recorded today, ${gap} more than yesterday at this hour, which was ${day.yesterdaySameTime.entries}.`
          : `${day.entries} entries recorded today, ${gap} behind yesterday at this hour, which had ${day.yesterdaySameTime.entries}.`,
      )
    }
    if (day.recordDay && vsRecordDay !== null) {
      ledgerLines.push(
        `The record day is ${fmtDay(day.recordDay.date)} with ${day.recordDay.entries}: it had ${day.recordDay.atThisHour} by now, we have ${day.entries}.`,
      )
    }
    if (clientsToday !== null && clientsToday !== day.entries) {
      const diff = day.entries - clientsToday
      ledgerLines.push(
        diff > 0
          ? `${day.entries} entries but ${clientsToday} clients up top: ${day.additions} ${day.additions === 1 ? 'is an addition' : 'are additions'} to an open order, the rest are repeat phones or products off the wall. Same day, two counts.`
          : `${clientsToday} clients up top against ${day.entries} entries: the header counts distinct phones on wall products, I count every row typed today.`,
      )
    }
    if (day.bestWindow) {
      const h = muHourNow()
      ledgerLines.push(
        h < day.bestWindow.from
          ? `The best window is ${fmtHour(day.bestWindow.from)} to ${fmtHour(day.bestWindow.to)}, about ${day.bestWindow.avgEntries} entries in three hours, and it is still ahead of us.`
          : h < day.bestWindow.to
            ? `We are inside the best window, ${fmtHour(day.bestWindow.from)} to ${fmtHour(day.bestWindow.to)}: ${day.lastHour} entries in the last hour.`
            : `The best window has passed, ${day.lastHour} entries in the last hour, the rest of the night is a slow drip.`,
      )
    }
  }
  const ledgerLine = ledgerLines.length ? ledgerLines[Math.floor(modeIdx / 2) % ledgerLines.length] : null
  const catLine =
    ledgerLine && modeIdx % 2 === 1
      ? ledgerLine
      : (CAT_LINES[mode.cat] ?? (onDuty ? 'On duty, watching the red bar.' : 'On patrol, the wall is quiet.'))
  const isSnoozing = mode.cat === 'cat-anim-snooze'
  const isAlarming = mode.cat === 'cat-anim-alarm'

  return (
    <>
      {/* ================= The cat, one system with breaking news =========
          CLEAR wall: playtime - slow stroll, balls, cyan glow.
          ACTION NEEDED: on duty - it rides the ticker's top edge, glows the
          ticker's red, paces faster, points at the queue, and wears the same
          alert count the red bar shows. The rail is click-through; only the
          cat is interactive. Clicking it opens the AI briefing. */}
      {docked ? (
        <VisionDock mode={mode} alertCount={alertCount} feed={agentFeed} failed={feedFailed}
          fresh={hasFresh} last={lastEntryAgo} rotation={modeIdx}
          open={next => {
            setView(next)
            if (next === 'briefing') setHasFresh(false)
            setGuide(true)
          }} />
      ) : (
      <div
        className={`${onDuty ? 'cat-wander-duty bottom-9' : 'cat-wander bottom-2'} pointer-events-none fixed left-[7.5rem] z-[60] select-none transition-[bottom] duration-700 [perspective:1100px]`}
      >
        {/* 3D stage: the turnaround is a real rotateY through edge-on, the
            walk carries a slight lean into the direction of travel, and the
            whole cat sways on two axes and follows the pointer a little */}
        <div className={`${onDuty ? 'cat-face-duty' : 'cat-face'} pointer-events-auto [transform-style:preserve-3d]`}>
        <div
          ref={stageRef}
          className="cat-stage h-full w-full [transform-style:preserve-3d]"
          style={{ ['--px' as string]: '0deg', ['--py' as string]: '0deg' }}
        >
        <button
          type="button"
          onClick={() => {
            setView('briefing')
            setHasFresh(false)
            setGuideOpen(true)
            // Refresh if we have nothing yet or the last brief is >10 min old
            if (!briefing || (briefingAt && Date.now() - briefingAt.getTime() > 10 * 60 * 1000)) {
              fetchBriefing()
            }
          }}
          aria-label="Open the AI wall briefing"
          className="relative block h-40 w-44 cursor-pointer bg-transparent outline-none"
          title="Click me - AI update on the whole wall"
        >
          {/* Fresh-briefing ping: a soft pulse until the update is read */}
          {hasFresh && !onDuty && (
            <span className="absolute right-6 top-1 z-10 flex h-5 w-5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-cyan-400 opacity-60" />
              <span className="relative inline-flex h-5 w-5 rounded-full bg-cyan-400" />
            </span>
          )}
          {/* On duty: the cat wears the SAME count as the ACTION NEEDED bar,
              in the same red, flip-proof so it never mirrors while walking */}
          {onDuty && (
            <span className="cat-badge-upright absolute right-3 top-0 z-10 flex min-w-9 items-center justify-center rounded-full bg-red-600 px-2.5 py-1 text-lg font-black tabular-nums text-white shadow-[0_0_14px_rgba(220,38,38,0.8)]">
              {alertCount}
            </span>
          )}
          {/* The cat itself: free, no circle, glow via drop-shadow - cyan at
              play, breaking-news red while on duty */}
          <div key={`${onDuty}-${modeIdx}`} className={`relative h-full w-full ${mode.cat}`}>
            <Image
              src="/images/tv-cat-v3.png"
              alt=""
              fill
              sizes="176px"
              className={`object-contain object-bottom transition-[filter] duration-700 ${
                onDuty
                  ? '[filter:drop-shadow(0_0_22px_rgba(239,68,68,0.6))]'
                  : '[filter:drop-shadow(0_0_18px_rgba(34,211,238,0.4))]'
              }`}
            />
            {/* Visor light sweep across the glasses - red and twice as frequent on duty */}
            <div className="pointer-events-none absolute inset-x-[42%] top-[9%] h-2.5 overflow-hidden rounded-full">
              <div
                className={`absolute -left-full h-full w-full blur-sm ${
                  onDuty ? 'cat-blink-bar-duty bg-red-400/60' : 'cat-blink-bar bg-cyan-200/50'
                }`}
              />
            </div>
            {/* Duty siren: a soft red pulse ring off the visor */}
            {onDuty && (
              <span className="cat-siren pointer-events-none absolute left-[62%] top-[10%] h-10 w-10 -translate-x-1/2 rounded-full border-2 border-red-500/70" />
            )}
          </div>

          {/* Play balls, per mode */}
          {mode.balls?.map((color, i) => (
            <span
              key={`${modeIdx}-${color}`}
              className={`cat-ball absolute h-3.5 w-3.5 rounded-full ${BALL_COLORS[color]} ${
                mode.cat === 'cat-anim-bat'
                  ? 'cat-ball-roll bottom-0 left-0'
                  : mode.cat === 'cat-anim-bounce'
                    ? 'cat-ball-bounce bottom-0 right-1'
                    : mode.cat === 'cat-anim-pounce'
                      ? 'cat-ball-flee bottom-0 left-2'
                      : 'cat-ball-juggle bottom-8 left-1/2'
              }`}
              style={{ ['--i' as string]: i, animationDelay: mode.cat === 'cat-anim-juggle' ? `${i * 0.33}s` : undefined }}
            />
          ))}

          {/* Snooze Zzz */}
          {mode.zzz && (
            <span className="pointer-events-none absolute right-4 top-0 font-mono text-xl font-bold text-cyan-300/90">
              <span className="cat-zzz inline-block">z</span>
              <span className="cat-zzz inline-block text-2xl" style={{ animationDelay: '0.4s' }}>z</span>
              <span className="cat-zzz inline-block text-3xl" style={{ animationDelay: '0.8s' }}>Z</span>
            </span>
          )}
        </button>

        {/* Breathing ground shadow - matches the mood */}
        <div
          className={`cat-shadow mx-auto -mt-3 h-3 w-32 rounded-full blur-md transition-colors duration-700 ${
            onDuty ? 'bg-red-950/80' : 'bg-cyan-950/70'
          }`}
        />
        </div>
        </div>

        {/* ===== ODIE: Garfield's dog, always on the cat's LEFT (behind him
            on the way out, leading on the way back). He sits OUTSIDE the
            cat's flipping wrapper so he never mirrors through the comms
            panel, and turns on his own identical 3D timeline so the two
            always face the same way. His move is paired to the cat's beat. */}
        <div
          aria-hidden
          className={`${onDuty ? 'cat-face-duty' : 'cat-face'} pointer-events-none absolute bottom-0 -left-[7.5rem] h-28 w-28 [transform-style:preserve-3d]`}
        >
          <div className="cat-stage h-full w-full [transform-style:preserve-3d]" style={{ ['--px' as string]: '0deg', ['--py' as string]: '0deg' }}>
            <div key={`odie-${onDuty}-${modeIdx}`} className={`relative h-full w-full odie-anim-${mode.odie}`}>
              <Image
                src="/images/tv-odie-v1.png"
                alt=""
                fill
                sizes="112px"
                className={`object-contain object-bottom transition-[filter] duration-700 ${
                  onDuty
                    ? '[filter:drop-shadow(0_0_16px_rgba(239,68,68,0.5))]'
                    : '[filter:drop-shadow(0_0_14px_rgba(251,191,36,0.45))]'
                }`}
              />
              {/* fetch: the ball he brings back, shown on the return leg */}
              {mode.odie === 'fetch' && (
                <span className="odie-ball absolute bottom-7 right-1 h-3 w-3 rounded-full bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.9)]" />
              )}
              {/* flop: his own little snore */}
              {mode.odie === 'flop' && (
                <span className="pointer-events-none absolute left-2 top-6 font-mono text-base font-bold text-amber-300/90">
                  <span className="cat-zzz inline-block">z</span>
                  <span className="cat-zzz inline-block text-lg" style={{ animationDelay: '0.6s' }}>z</span>
                </span>
              )}
            </div>
            <div className={`cat-shadow mx-auto -mt-2 h-2.5 w-20 rounded-full blur-md transition-colors duration-700 ${onDuty ? 'bg-red-950/80' : 'bg-amber-950/70'}`} />
          </div>
        </div>

        {/* ===== CAT COMMS: the cat's voice panel. Anchored to the cat's
            BODY (vertically centered on it, tail meeting its shoulder), it
            sits outside the flipping wrapper so text never mirrors. Built
            for eyes that blur small print: one full sentence per beat on a
            single wide line, 20px+ type, high contrast, nothing under 14px.
            Synchronized with the cat's state machine:
            - speaks the exact animation playing (typewriter per mode)
            - mirrors the mood (cyan play / red duty, 700ms cross-fade)
            - shakes WITH the alarm hop, dims WITH the snooze
            - shows the day ledger and the live agents in big figures */}
        <div
          className={`cat-comms absolute bottom-2 left-full ml-3 w-[40rem] max-w-[calc(100vw-16rem)] rounded-2xl border-2 shadow-2xl backdrop-blur-md transition-colors duration-700 ${
            onDuty
              ? 'border-red-500/40 bg-red-950/80 shadow-red-950/60'
              : 'border-cyan-400/40 bg-[#07141c]/90 shadow-cyan-950/60'
          } ${isAlarming ? 'comms-shake' : ''} ${isSnoozing ? 'opacity-70' : 'opacity-100'} transition-opacity`}
        >
          {/* speech tail - vertically centered, meets the cat's shoulder */}
          <span
            className={`cat-comms-tail absolute -left-[11px] bottom-20 h-5 w-5 rotate-45 border-b-2 border-l-2 transition-colors duration-700 ${
              onDuty ? 'border-red-500/40 bg-red-950/80' : 'border-cyan-400/40 bg-[#07141c]/90'
            }`}
          />

          {/* ROW 1 - the cat SPEAKS: one whole sentence, the biggest text
              in the panel. It fades in whole and then holds still for the
              full beat: no typing, no reflow, nothing to chase with the eye */}
          <div className={`border-b-2 px-5 py-3 transition-colors duration-700 ${onDuty ? 'border-red-500/25' : 'border-cyan-400/20'}`}>
            <p
              key={`${onDuty}-${modeIdx}`}
              className={`comms-type text-pretty text-[20px] font-bold leading-snug tracking-tight transition-colors duration-700 ${
                onDuty ? 'text-red-100' : 'text-cyan-50'
              }`}
              title={catLine}
            >
              {catLine}
            </p>
          </div>

          {/* ROW 2 - the day in big figures: entries today, vs yesterday at
              this hour, the record day, this hour vs its record */}
          {day && (
            <div className={`grid grid-cols-4 divide-x-2 border-b-2 ${onDuty ? 'divide-red-500/20 border-red-500/25' : 'divide-cyan-400/15 border-cyan-400/20'}`}>
              <div className="px-4 py-2.5">
                <p className="text-[13px] font-semibold uppercase tracking-wider text-white/55">Entries today</p>
                <p className="mt-0.5 text-[26px] font-black leading-none tabular-nums text-white">
                  {day.entries}
                  <span className="mt-1.5 block text-[13px] font-bold text-white/60">
                    {clientsToday !== null ? (
                      <>
                        <span className="text-violet-300">{clientsToday} clients</span> · {fmtRs(day.amountRs)}
                      </>
                    ) : (
                      fmtRs(day.amountRs)
                    )}
                  </span>
                </p>
              </div>
              <div className="px-4 py-2.5">
                <p className="text-[13px] font-semibold uppercase tracking-wider text-white/55">Yday by {fmtHour(muHourNow())}</p>
                <p className={`mt-0.5 text-[26px] font-black leading-none tabular-nums ${vsYesterday !== null && vsYesterday < 0 ? 'text-amber-300' : 'text-emerald-300'}`}>
                  {day.yesterdaySameTime.entries}
                  <span className="mt-1.5 block text-[13px] font-bold">{signed(vsYesterday)}</span>
                </p>
              </div>
              <div className="px-4 py-2.5">
                <p className="text-[13px] font-semibold uppercase tracking-wider text-white/55">
                  Record {day.recordDay ? fmtDay(day.recordDay.date).replace(/^\w+ /, '') : '\u2014'}
                </p>
                <p className={`mt-0.5 text-[26px] font-black leading-none tabular-nums ${vsRecordDay !== null && vsRecordDay >= 0 ? 'text-emerald-300' : 'text-white'}`}>
                  {day.recordDay ? day.recordDay.atThisHour : '\u2014'}
                  {day.recordDay && <span className="mt-1.5 block text-[13px] font-bold text-white/60">by now {signed(vsRecordDay)}</span>}
                </p>
              </div>
              <div className="px-4 py-2.5">
                <p className="text-[13px] font-semibold uppercase tracking-wider text-white/55">
                  {day.currentHour ? `This hour ${fmtHour(day.currentHour.hour)}` : 'This hour'}
                </p>
                <p className={`mt-0.5 text-[26px] font-black leading-none tabular-nums ${day.currentHour?.breaking ? 'text-emerald-300' : 'text-white'}`}>
                  {day.currentHour ? day.currentHour.today : '\u2014'}
                  {day.currentHour && (
                    <span className="mt-1.5 block text-[13px] font-bold text-white/60">
                      {day.currentHour.breaking ? 'RECORD' : `rec ${day.currentHour.record}`}
                    </span>
                  )}
                </p>
              </div>
            </div>
          )}

          {/* ROW 3 - hour bars (today over the record, 06-22h) with a big
              best-window note, and the live pulse on the right */}
          {day && (
            <div className={`flex items-center gap-4 border-b-2 px-4 py-2 ${onDuty ? 'border-red-500/25' : 'border-cyan-400/20'}`}>
              <div className="flex h-8 flex-1 items-stretch gap-[3px]" aria-label="Entries per hour today against the record">
                {day.hourly.slice(6, 23).map((h) => {
                  const max = Math.max(1, ...day.hourly.slice(6, 23).map((x) => x.record))
                  const isNow = h.hour === muHourNow()
                  return (
                    <span key={h.hour} className="relative flex-1" title={`${fmtHour(h.hour)}: ${h.today} today · ${h.yesterday} yday · rec ${h.record}`}>
                      <span className="absolute inset-x-0 bottom-0 rounded-sm bg-white/10" style={{ height: `${(h.record / max) * 100}%` }} />
                      <span
                        className={`absolute inset-x-0 bottom-0 rounded-sm ${
                          h.today > h.record && h.record > 0 ? 'bg-emerald-400' : isNow ? (onDuty ? 'bg-red-400' : 'bg-cyan-300') : 'bg-cyan-400/70'
                        }`}
                        style={{ height: `${(Math.min(h.today, max) / max) * 100}%` }}
                      />
                    </span>
                  )
                })}
              </div>
              {day.bestWindow && (
                <p className="shrink-0 text-[15px] font-bold text-white/70">
                  Best {fmtHour(day.bestWindow.from)}-{fmtHour(day.bestWindow.to)}
                  <span className="ml-2 font-semibold text-white/50">{day.bestWindow.avgEntries} per 3h</span>
                </p>
              )}
              {/* the pulse: entries recorded in the last 10 minutes and how
                  long since the newest one - not a client count */}
              <p
                className="flex shrink-0 items-center gap-2 text-[15px] font-bold tabular-nums text-emerald-300"
                title="Orders recorded in the last 10 minutes · time since the newest order was recorded"
              >
                <span
                  className={`h-3 w-3 rounded-full ${
                    isSnoozing
                      ? 'bg-slate-500'
                      : isAlarming
                        ? 'animate-ping bg-red-400 shadow-[0_0_6px_rgba(248,113,113,0.9)]'
                        : 'animate-pulse bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]'
                  }`}
                />
                {agentFeed ? `+${agentFeed.totalEntries} in 10 min${lastEntryAgo ? ` \u00b7 last ${lastEntryAgo} ago` : ''}` : '\u2014'}
              </p>
            </div>
          )}

          {/* ROW 4 - live agents on the line, big names and big counts */}
          <div className="flex items-stretch divide-x-2 divide-white/10 px-2 py-1">
            {agentFeed && agentFeed.agents.length > 0 ? (
              agentFeed.agents.slice(0, 3).map((a) => (
                <div key={a.agent} className="min-w-0 flex-1 px-3 py-1.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-lg font-bold text-white">{a.agent}</span>
                    <span className={`shrink-0 text-lg font-black tabular-nums ${onDuty ? 'text-red-200' : 'text-cyan-200'}`}>
                      {a.entries}
                      {a.entriesLive > 0 && <span className="ml-1.5 text-sm font-bold text-emerald-300">+{a.entriesLive} live</span>}
                    </span>
                  </div>
                  <p className="truncate text-sm font-medium text-white/55" title={a.products.join(', ')}>
                    {a.products.join(' \u00b7 ') || 'logging\u2026'}
                  </p>
                </div>
              ))
            ) : (
              <p className="px-3 py-2 text-base font-semibold text-white/55">No agents on the line</p>
            )}
          </div>
        </div>
      </div>
      )}

      {/* ================= Full-screen VISION 2030 guide ================= */}
      {guideOpen && (
        <VisionLayer docked={docked} close={() => setGuide(false)}>
          {/* Grid backdrop for the 2030 feel */}
          <div className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:linear-gradient(rgba(34,211,238,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(34,211,238,0.6)_1px,transparent_1px)] [background-size:48px_48px]" />

          <div
            className="guide-enter relative mx-4 flex w-full max-w-5xl items-stretch gap-0 overflow-hidden rounded-2xl border border-cyan-400/30 bg-[#070b16] shadow-[0_0_80px_rgba(34,211,238,0.15)]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Left: the cat presenting */}
            <div className={docked ? dock.presenter : 'relative hidden w-80 shrink-0 flex-col items-center justify-end overflow-hidden border-r border-cyan-400/15 pb-8 sm:flex'}>
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_70%,rgba(34,211,238,0.14),transparent_65%)]" />
              <div className="guide-cat relative h-60 w-[18rem]">
                <Image
                  src="/images/tv-cat-v3.png"
                  alt="The Vision cat presenter"
                  fill
                  sizes="352px"
                  className="object-contain object-bottom [filter:drop-shadow(0_0_24px_rgba(34,211,238,0.5))]"
                />
              </div>
              <div className="cat-shadow mx-auto h-3 w-56 rounded-full bg-cyan-950 blur-md" />
              <p className="mt-4 text-lg font-semibold text-cyan-100/70">
                {view === 'briefing' ? 'Your AI wall update' : view === 'today' ? 'The day, hour by hour' : view === 'agents' ? 'Agent activity' : 'The wall, explained'}
              </p>
            </div>

            {/* Right: AI briefing (default) or the rules guide */}
            <div className={docked ? dock.content : 'flex min-h-[380px] flex-1 flex-col p-6 sm:p-8'}>
              <div className={docked ? dock.tabs : 'flex items-start justify-between gap-4'}>
                {/* View tabs */}
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => { setView('briefing'); if (docked) setHasFresh(false) }}
                    aria-pressed={docked ? view === 'briefing' : undefined}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wider transition-colors ${
                      view === 'briefing'
                        ? 'bg-cyan-400 text-cyan-950'
                        : 'border border-cyan-400/25 text-cyan-200/70 hover:bg-cyan-400/10'
                    }`}
                  >
                    AI Update
                  </button>
                  <button
                    onClick={() => setView('guide')}
                    aria-pressed={docked ? view === 'guide' : undefined}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wider transition-colors ${
                      view === 'guide'
                        ? 'bg-cyan-400 text-cyan-950'
                        : 'border border-cyan-400/25 text-cyan-200/70 hover:bg-cyan-400/10'
                    }`}
                  >
                    The Rules
                  </button>
                  <button
                    onClick={() => setView('today')}
                    aria-pressed={docked ? view === 'today' : undefined}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wider transition-colors ${
                      view === 'today'
                        ? 'bg-cyan-400 text-cyan-950'
                        : 'border border-cyan-400/25 text-cyan-200/70 hover:bg-cyan-400/10'
                    }`}
                  >
                    Today by hour
                  </button>
                  {docked && <button type="button" aria-pressed={view === 'agents'} onClick={() => setView('agents')}>Agents</button>}
                </div>
                <button
                  onClick={() => setGuide(false)}
                  aria-label="Close"
                  className="rounded-lg border border-cyan-400/20 p-2 text-cyan-200/70 transition-colors hover:bg-cyan-400/10 hover:text-cyan-100"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {view === 'briefing' ? (
                <>
                  {/* ---- The AI paragraph, refreshed on demand / every 30 min ---- */}
                  <div className={docked ? dock.brief : 'mt-5 flex-1 overflow-y-auto'}>
                    {docked && briefingFailed && (
                      <p role="alert" className={dock.warning}>
                        {briefing ? 'Refresh failed. The previous update is shown below.' : 'AI update unavailable. Try again once sales and entry data have loaded.'}
                      </p>
                    )}
                    {briefingLoading && !briefing ? (
                      <div className="flex h-full flex-col items-center justify-center gap-3 text-cyan-200/70">
                        <span className="h-8 w-8 animate-spin rounded-full border-2 border-cyan-400/30 border-t-cyan-400" />
                        <p className="text-sm">Reading the whole wall{'\u2026'}</p>
                      </div>
                    ) : briefing ? (
                      /* Structured section cards: emoji + title header, short
                         lines beneath - scannable from across the room */
                      <div key={briefingAt?.getTime()} className="space-y-3">
                        {parseBriefing(briefing).map((section, i) => (
                          <div
                            key={i}
                            className="guide-line rounded-xl border border-cyan-400/15 bg-cyan-400/[0.04] p-4"
                            style={{ animationDelay: `${0.08 + i * 0.12}s` }}
                          >
                            {section.title && (
                              <p className="mb-2 flex items-center gap-2 font-mono text-xs font-black uppercase tracking-[0.25em] text-cyan-400">
                                {section.icon && <span className="text-base tracking-normal">{section.icon}</span>}
                                {section.title}
                              </p>
                            )}
                            <div className="space-y-1.5">
                              {section.lines.map((line, j) => (
                                <p key={j} className="text-base leading-relaxed text-cyan-50/95">
                                  {line}
                                </p>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : docked ? (
                      !briefingFailed && <div className={dock.intro}>
                        <h2>Ask Vision about today’s sales</h2>
                        <p>Get an AI summary of sales, ad costs and the team’s pace.</p>
                        {!getSnapshot && <p role="status">A current sales snapshot is required for AI updates.</p>}
                        {!agentFeed && <p role="status">{feedFailed ? 'Entry feed unavailable. Retrying shortly.' : 'Loading the entry feed…'}</p>}
                      </div>
                    ) : (
                      <div className="flex h-full items-center justify-center">
                        <p className="text-sm text-cyan-200/60">
                          No update yet {'\u2014'} hit Refresh and I{'\u2019'}ll read the wall for you.
                        </p>
                      </div>
                    )}
                  </div>
                  <div className={docked ? dock.briefControls : 'mt-5 flex items-center justify-between gap-3'}>
                    {docked ? <div>
                      <label>
                        <input type="checkbox" checked={autoBrief} disabled={!getSnapshot}
                          onChange={event => setAutoBrief(event.target.checked)} />
                        Auto-update every 30 min
                      </label>
                      <p>{briefingAt ? 'Updated ' + briefingAt.toLocaleString('en-GB', {
                        timeZone: 'Indian/Mauritius', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                      }) + ' MU' : 'Each update uses OpenAI credit.'}</p>
                    </div> : <p className="text-[11px] text-cyan-100/40">
                      {briefingAt
                        ? `Updated ${briefingAt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })} \u00b7 auto every 30 min`
                        : 'Auto-updates every 30 min'}
                    </p>}
                    <button
                      onClick={fetchBriefing}
                      disabled={briefingLoading || (docked && (!getSnapshot || !day))}
                      className="flex h-10 items-center gap-2 rounded-lg bg-cyan-400 px-4 text-sm font-bold text-cyan-950 transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {briefingLoading && (
                        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-cyan-950/30 border-t-cyan-950" />
                      )}
                      {docked && !briefing ? 'Get AI update' : 'Refresh'}
                    </button>
                  </div>
                </>
              ) : view === 'agents' ? (
                <div className={dock.agentList}>
                  <h2>Entries by agent today</h2>
                  {!agentFeed ? <p role="status">{feedFailed ? 'Entry feed unavailable. Retrying shortly.' : 'Loading activity…'}</p> : <>
                    <p>{agentFeed.totalEntries} in the last 10 minutes{lastEntryAgo && ' · Last entry ' + lastEntryAgo + ' ago'}</p>
                    {agentFeed.agents.length === 0 && <p>No entries yet today.</p>}
                    {agentFeed.agents.map(a => <article key={a.agent}>
                      <div><strong>{a.agent}</strong><span>{a.entries} today · {a.entriesLive} in 10 min</span></div>
                      <p>{a.products.join(' · ')}</p>
                    </article>)}
                  </>}
                </div>
              ) : view === 'today' ? (
                docked && (feedFailed || (day && !day.hourly.length))
                  ? <p className={dock.warning} role="status">Hourly data unavailable. Retrying shortly.</p>
                  : <TodayByHour docked={docked} day={day} vsYesterday={vsYesterday} vsRecordDay={vsRecordDay} />
              ) : (
                <>
                  <div className="mt-5">
                    <p className="font-mono text-[11px] font-bold uppercase tracking-[0.3em] text-cyan-400/70">
                      Rule {slide + 1} / {GUIDE_SLIDES.length}
                    </p>
                    <h2 key={`t-${slide}`} className="guide-line mt-1 text-balance text-2xl font-black text-cyan-50 sm:text-3xl">
                      <span className="mr-2 text-cyan-400">{current.icon}</span>
                      {current.title}
                    </h2>
                  </div>

                  {/* The cat's speech: lines animate in one after the other */}
                  <div key={`s-${slide}`} className="mt-6 flex-1 space-y-3">
                    {current.lines.map((line, i) => (
                      <p
                        key={i}
                        className="guide-line flex items-start gap-2.5 text-base leading-relaxed text-cyan-100/90 sm:text-lg"
                        style={{ animationDelay: `${0.12 + i * 0.14}s` }}
                      >
                        <span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-400" />
                        {line}
                      </p>
                    ))}
                  </div>

                  {/* Navigation: prev / dots / next - plus arrow keys and Esc */}
                  <div className={docked ? dock.ruleControls : 'mt-6 flex items-center justify-between gap-3'}>
                    <button
                      onClick={() => setSlide((s) => (s - 1 + GUIDE_SLIDES.length) % GUIDE_SLIDES.length)}
                      aria-label="Previous rule"
                      className="flex h-10 items-center gap-1 rounded-lg border border-cyan-400/25 px-3 text-sm font-semibold text-cyan-200 transition-colors hover:bg-cyan-400/10"
                    >
                      <ChevronLeft className="h-4 w-4" />
                      Prev
                    </button>
                    <div className="flex items-center gap-1.5">
                      {GUIDE_SLIDES.map((_, i) => (
                        <button
                          key={i}
                          onClick={() => setSlide(i)}
                          aria-label={`Go to rule ${i + 1}`}
                          aria-pressed={docked ? i === slide : undefined}
                          className={`h-2 rounded-full transition-all ${
                            i === slide ? 'w-6 bg-cyan-400' : 'w-2 bg-cyan-400/25 hover:bg-cyan-400/50'
                          }`}
                        />
                      ))}
                    </div>
                    <button
                      onClick={() => setSlide((s) => (s + 1) % GUIDE_SLIDES.length)}
                      aria-label="Next rule"
                      className="flex h-10 items-center gap-1 rounded-lg bg-cyan-400 px-3 text-sm font-bold text-cyan-950 transition-opacity hover:opacity-90"
                    >
                      Next
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                  <p className="mt-3 text-center text-[10px] uppercase tracking-widest text-cyan-100/30">
                    {'\u2190'} {'\u2192'} arrow keys {'\u00b7'} Esc to close
                  </p>
                </>
              )}
            </div>
          </div>
        </VisionLayer>
      )}

      <style>{`
        /* ---------- the wall stroll ----------
           The cat owns the full width of the TV: it slowly walks from the
           left edge to the right edge and back (90s round trip), flipping
           to face its walking direction exactly at the turnaround points. */
        /* The far end of the walk is clamped so the 40rem comms panel on the
           cat's right (Odie 7.5rem + cat 11rem + gap 0.75rem + panel 40rem +
           2rem edge = 62rem) stays fully on screen: a slow 3-minute stroll
           across about half a 1920 TV, a short one on a laptop. */
        .cat-wander { animation: catWander 180s linear infinite; }
        @keyframes catWander {
          0% { transform: translateX(0); }
          50% { transform: translateX(max(2vw, calc(100vw - 62rem))); }
          100% { transform: translateX(0); }
        }
        /* Facing: a real 3D turn (through edge-on) at each end of the walk,
           with a 10deg lean into the direction of travel in between.
           350deg == -10deg so the loop is seamless. */
        .cat-face { animation: catFace 180s ease-in-out infinite; }
        @keyframes catFace {
          0%, 48% { transform: rotateY(-6deg); }
          50%, 98% { transform: rotateY(186deg); }
          100% { transform: rotateY(354deg); }
        }
        /* idle sway on two axes + pointer parallax (--px/--py set by JS):
           a slow breath, barely there, so the eye can rest on the text */
        .cat-stage { animation: catSway 11s ease-in-out infinite; }
        @keyframes catSway {
          0%, 100% { transform: rotateX(calc(1deg + var(--py))) rotateY(calc(-1.5deg + var(--px))) translateZ(0); }
          50% { transform: rotateX(calc(-1deg + var(--py))) rotateY(calc(1.5deg + var(--px))) translateZ(6px); }
        }

        /* ---------- ON DUTY: riding the breaking-news line ----------
           The ticker scrolls its stories leftward; the on-duty cat patrols
           the same line on a faster 40s beat, facing its walking direction,
           like an anchor pacing the newsroom. */
        .cat-wander-duty { animation: catWanderDuty 40s linear infinite; }
        @keyframes catWanderDuty {
          0% { transform: translateX(max(2vw, calc(100vw - 62rem))); }
          50% { transform: translateX(0); }
          100% { transform: translateX(max(2vw, calc(100vw - 62rem))); }
        }
        .cat-face-duty { animation: catFaceDuty 40s ease-in-out infinite; }
        @keyframes catFaceDuty {
          0%, 48% { transform: rotateY(186deg); }
          50%, 98% { transform: rotateY(354deg); }
          100% { transform: rotateY(546deg); }
        }
        /* Counter-turn so the count badge reads correctly in both directions */
        .cat-face-duty .cat-badge-upright { animation: catBadgeFlip 40s ease-in-out infinite; }
        @keyframes catBadgeFlip {
          0%, 48% { transform: rotateY(-186deg); }
          50%, 98% { transform: rotateY(-354deg); }
          100% { transform: rotateY(-546deg); }
        }

        /* ---------- on-duty playlist ---------- */
        /* All moves are slow and small on purpose: the cat is big and sits
           next to the text the owner reads, so he breathes and leans, he
           never twitches. */
        .cat-anim-alarm { animation: catAlarm 1.8s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catAlarm {
          0%, 100% { transform: translateY(0) rotate(0); }
          30% { transform: translateY(-4px) rotate(-1.5deg); }
          60% { transform: translateY(0) rotate(1deg); }
        }
        .cat-anim-pointdown { animation: catPointDown 3.2s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catPointDown {
          0%, 100% { transform: translateY(0) rotate(0) scale(1); }
          40% { transform: translateY(3px) rotate(5deg) scale(1.02, 0.97); }
          60% { transform: translateY(3px) rotate(6deg) scale(1.02, 0.97); }
        }
        .cat-anim-pace { animation: catPace 3s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catPace {
          0%, 100% { transform: translateX(-6px) skewX(1deg); }
          50% { transform: translateX(6px) skewX(-1deg); }
        }
        .cat-anim-headshake { animation: catHeadshake 3s ease-in-out infinite; transform-origin: 50% 85%; }
        @keyframes catHeadshake {
          0%, 100% { transform: rotate(0); }
          25% { transform: rotate(-4deg); }
          50% { transform: rotate(3deg); }
          75% { transform: rotate(-2deg); }
        }
        .cat-blink-bar-duty { animation: catBlinkSweepDuty 2.2s ease-in-out infinite; }
        @keyframes catBlinkSweepDuty { 0%, 70%, 100% { left: -100%; } 85% { left: 100%; } }
        .cat-siren { animation: catSiren 1.4s ease-out infinite; }
        @keyframes catSiren {
          0% { opacity: 0.8; transform: translateX(-50%) scale(0.5); }
          100% { opacity: 0; transform: translateX(-50%) scale(2.2); }
        }

        /* ---------- realistic cat motions ---------- */
        /* Slow blink: a real cat's trust signal - long, lazy eyelid squash */
        .cat-anim-slowblink { animation: catSlowBlink 4.5s ease-in-out infinite; transform-origin: 50% 85%; }
        @keyframes catSlowBlink {
          0%, 38%, 62%, 100% { transform: scaleY(1); }
          46%, 54% { transform: scaleY(0.94) translateY(2px); }
          50% { transform: scaleY(0.90) translateY(3px); }
        }
        /* Grooming: rhythmic head-dip licks toward a raised paw */
        .cat-anim-groom { animation: catGroom 3.6s ease-in-out infinite; transform-origin: 50% 90%; }
        @keyframes catGroom {
          0%, 100% { transform: rotate(0deg) translateY(0); }
          25% { transform: rotate(-4deg) translateY(2px) scaleY(0.98); }
          40% { transform: rotate(-2deg) translateY(1px); }
          60% { transform: rotate(-4deg) translateY(2px) scaleY(0.98); }
          75% { transform: rotate(-2deg) translateY(1px); }
        }
        /* Ear flick: sudden tiny shiver from the head, body barely moves */
        .cat-anim-earflick { animation: catEarflick 2.8s ease-in-out infinite; transform-origin: 55% 20%; }
        @keyframes catEarflick {
          0%, 74%, 100% { transform: rotate(0deg); }
          76% { transform: rotate(2.5deg); }
          79% { transform: rotate(-2deg); }
          82% { transform: rotate(1.2deg); }
          85% { transform: rotate(0deg); }
        }
        /* Crouch-stalk: dropped low, slow forward creep with frozen pauses */
        .cat-anim-stalk { animation: catStalk 3.6s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catStalk {
          0%, 100% { transform: translateX(0) scaleY(1); }
          20% { transform: translateX(2px) scaleY(0.94) translateY(3px); }
          40% { transform: translateX(4px) scaleY(0.94) translateY(3px); }
          55% { transform: translateX(4px) scaleY(0.93) translateY(3px); } /* freeze */
          75% { transform: translateX(7px) scaleY(0.95) translateY(2px); }
          90% { transform: translateX(2px) scaleY(0.99) translateY(1px); }
        }
        /* Kneading: alternating gentle left-right press, "making biscuits" */
        .cat-anim-knead { animation: catKnead 2.2s ease-in-out infinite; transform-origin: 50% 95%; }
        @keyframes catKnead {
          0%, 100% { transform: rotate(-1deg) translateY(1px) scaleY(0.99); }
          50% { transform: rotate(1deg) translateY(1px) scaleY(0.99); }
        }
        /* Tense crouch (on duty): low, coiled, micro-trembling with intent */
        .cat-anim-crouch { animation: catCrouch 2.4s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catCrouch {
          0%, 100% { transform: scaleY(0.88) translateY(5px); }
          10% { transform: scaleY(0.87) translateY(5px) translateX(-1px); }
          20% { transform: scaleY(0.88) translateY(5px) translateX(1px); }
          30% { transform: scaleY(0.87) translateY(5px) translateX(-1px); }
          40% { transform: scaleY(0.88) translateY(5px); }
          70% { transform: scaleY(0.86) translateY(6px); } /* deepest coil */
          85% { transform: scaleY(0.90) translateY(4px); }
        }

        /* ---------- comms box, synced to the cat ---------- */
        /* The sentence fades in whole (a typewriter on wrapped text reflows
           every word and is unreadable), then holds still for the beat */
        .comms-type { animation: commsType 0.5s ease-out both; }
        @keyframes commsType { 0% { opacity: 0; transform: translateY(4px); } 100% { opacity: 1; transform: none; } }
        /* Alarm: a soft red pulse on the border instead of a rattle - the
           box is where the owner reads, it must never jitter */
        .comms-shake { animation: commsPulse 1.1s ease-in-out infinite; }
        @keyframes commsPulse {
          0%, 100% { box-shadow: 0 0 0 0 rgba(239,68,68,0); }
          50% { box-shadow: 0 0 0 4px rgba(239,68,68,0.35); }
        }

        /* ---------- idle playlist (10 animations) ---------- */
        .cat-anim-bob { animation: catBob 5s ease-in-out infinite; }
        @keyframes catBob { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-5px); } }

        .cat-anim-tilt { animation: catTilt 6s ease-in-out infinite; transform-origin: 50% 85%; }
        @keyframes catTilt {
          0%, 55%, 100% { transform: rotate(0); }
          68% { transform: rotate(-4deg); } 82% { transform: rotate(3deg); }
        }

        .cat-anim-bat { animation: catBat 3s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catBat {
          0%, 100% { transform: rotate(0); }
          25% { transform: rotate(-3deg) translateX(-3px); }
          75% { transform: rotate(3deg) translateX(3px); }
        }
        .cat-ball-roll { animation: ballRoll 3s ease-in-out infinite; }
        @keyframes ballRoll {
          0%, 100% { transform: translateX(0) rotate(0); }
          50% { transform: translateX(104px) rotate(360deg); }
        }

        .cat-anim-bounce { animation: catHop 2.4s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catHop {
          0%, 100% { transform: translateY(0) scale(1); }
          40% { transform: translateY(-5px) scale(1.01,0.99); }
          70% { transform: translateY(0) scale(0.99,1.01); }
        }
        .cat-ball-bounce { animation: ballBounce 1.2s cubic-bezier(0.5,0,0.7,0.3) infinite alternate; }
        @keyframes ballBounce {
          0% { transform: translateY(-56px) scale(1); }
          90% { transform: translateY(0) scale(1); }
          100% { transform: translateY(0) scale(1.3,0.7); }
        }

        /* tail chase: a glance over the shoulder, not a full spin */
        .cat-anim-tailchase { animation: catTailChase 4s ease-in-out infinite; transform-origin: 50% 90%; }
        @keyframes catTailChase {
          0%, 100% { transform: rotate(0) scale(1); }
          35% { transform: rotate(-6deg) scale(0.98); }
          65% { transform: rotate(5deg) scale(0.98); }
        }

        .cat-anim-juggle { animation: catJuggleSway 2s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catJuggleSway {
          0%, 100% { transform: rotate(-1.5deg); } 50% { transform: rotate(1.5deg); }
        }
        .cat-ball-juggle { animation: ballJuggle 2s ease-in-out infinite; }
        @keyframes ballJuggle {
          0%, 100% { transform: translate(-28px, 0); }
          25% { transform: translate(0, -46px) scale(1.1); }
          50% { transform: translate(24px, 0); }
          75% { transform: translate(0, -46px) scale(1.1); }
        }

        .cat-anim-stretch { animation: catStretch 6s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catStretch {
          0%, 20%, 80%, 100% { transform: scale(1,1); }
          35% { transform: scale(1.04, 0.92); }
          55% { transform: scale(0.97, 1.06) translateY(-3px); }
        }

        .cat-anim-pounce { animation: catPounce 4.4s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catPounce {
          0%, 100% { transform: translate(8px, 0) scale(1); }
          30% { transform: translate(8px, 0) scale(1.02, 0.94); }
          50% { transform: translate(-8px, -8px) scale(0.98, 1.04) rotate(-3deg); }
          65% { transform: translate(-12px, 0) scale(1.02, 0.98); }
          85% { transform: translate(-3px, 0) scale(1); }
        }
        .cat-ball-flee { animation: ballFlee 4.4s ease-in-out infinite; }
        @keyframes ballFlee {
          0%, 40% { transform: translateX(0); opacity: 1; }
          60% { transform: translateX(-34px); opacity: 1; }
          75%, 100% { transform: translateX(-60px); opacity: 0; }
        }

        .cat-anim-wiggle { animation: catWiggle 3s ease-in-out infinite; transform-origin: 50% 85%; }
        @keyframes catWiggle {
          0%, 100% { transform: rotate(0); }
          30% { transform: rotate(-4deg) scale(1.02); }
          65% { transform: rotate(3deg) scale(1.03); }
        }

        .cat-anim-snooze { animation: catSnooze 3.6s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes catSnooze {
          0%, 100% { transform: scale(1, 1) rotate(2deg); }
          50% { transform: scale(1.03, 0.96) rotate(2deg); }
        }
        .cat-zzz { animation: zzzFloat 1.8s ease-out infinite; }
        @keyframes zzzFloat {
          0% { opacity: 0; transform: translate(0, 4px) scale(0.7); }
          30% { opacity: 1; }
          100% { opacity: 0; transform: translate(10px, -16px) scale(1.15); }
        }

        /* ---------- ODIE: seven moves, all in 3D (translateZ / rotateY) so
           he reads as a solid toy next to the cat, not a sticker. Same slow
           cadence as the cat (3-4.4 s loops) so the pair never looks busy. */
        .odie-anim-trot { animation: odieTrot 1.1s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes odieTrot {
          0%, 100% { transform: translateY(0) rotate(0); }
          25% { transform: translateY(-5px) rotate(-2deg) translateZ(4px); }
          50% { transform: translateY(0) rotate(0); }
          75% { transform: translateY(-5px) rotate(2deg) translateZ(-4px); }
        }
        .odie-anim-fetch { animation: odieFetch 4.4s cubic-bezier(0.4,0,0.2,1) infinite; transform-origin: 50% 100%; }
        @keyframes odieFetch {
          0%, 8% { transform: translateX(0) translateZ(0) translateY(0); }
          20% { transform: translateX(2.4rem) translateZ(30px) translateY(-10px) rotate(-4deg); }
          34% { transform: translateX(5rem) translateZ(50px) translateY(0) rotate(0); }
          44% { transform: translateX(5.2rem) translateZ(50px) translateY(0) rotate(10deg) scale(1.02, 0.95); }
          58% { transform: translateX(3rem) translateZ(28px) translateY(-12px) rotate(-3deg); }
          74% { transform: translateX(0.6rem) translateZ(4px) translateY(0) rotate(0); }
          84%, 100% { transform: translateX(0) translateZ(0) translateY(0); }
        }
        .odie-ball { animation: odieBall 4.4s ease-in-out infinite; }
        @keyframes odieBall {
          0%, 44% { opacity: 0; transform: translateY(0); }
          50%, 80% { opacity: 1; transform: translateY(0); }
          92%, 100% { opacity: 0; transform: translateY(6px); }
        }
        .odie-anim-lick { animation: odieLick 3.6s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes odieLick {
          0%, 100% { transform: translateX(0) rotate(0); }
          25% { transform: translateX(1.7rem) translateZ(16px) rotate(6deg); }
          35% { transform: translateX(1.9rem) translateZ(18px) rotate(11deg); }
          45% { transform: translateX(1.7rem) translateZ(16px) rotate(6deg); }
          55% { transform: translateX(1.9rem) translateZ(18px) rotate(11deg); }
          65% { transform: translateX(1.6rem) translateZ(14px) rotate(5deg); }
          85% { transform: translateX(0) rotate(0); }
        }
        .odie-anim-playbow { animation: odiePlaybow 3.6s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes odiePlaybow {
          0%, 100% { transform: rotate(0) translateY(0); }
          30% { transform: rotate(13deg) translateY(3px) scale(1.02, 0.97); }
          40% { transform: rotate(14deg) translateY(3px) scaleX(1.03); }
          50% { transform: rotate(12deg) translateY(3px) scaleX(1.01); }
          60% { transform: rotate(14deg) translateY(3px) scaleX(1.03); }
          70% { transform: rotate(12deg) translateY(3px); }
          85% { transform: rotate(0) translateY(-6px); }
        }
        .odie-anim-zoomies { animation: odieZoomies 3.6s ease-in-out infinite; transform-origin: 50% 90%; }
        @keyframes odieZoomies {
          0%, 12% { transform: rotateY(0) translateZ(0) translateY(0); }
          30% { transform: rotateY(90deg) translateZ(44px) translateY(-8px); }
          48% { transform: rotateY(180deg) translateZ(0) translateY(0); }
          66% { transform: rotateY(270deg) translateZ(-44px) translateY(-8px); }
          82% { transform: rotateY(360deg) translateZ(0) translateY(0); }
          88% { transform: rotateY(360deg) translateY(-6px); }
          94%, 100% { transform: rotateY(360deg) translateY(0); }
        }
        .odie-anim-flop { animation: odieFlop 3.6s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes odieFlop {
          0%, 100% { transform: rotate(-84deg) translate(-16%, 12%) scale(1, 1); }
          50% { transform: rotate(-84deg) translate(-16%, 12%) scale(1.03, 0.97); }
        }
        .odie-anim-sit { animation: odieSit 3s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes odieSit {
          0%, 100% { transform: scale(0.97, 1.04) translateY(0); }
          50% { transform: scale(0.98, 1.03) translateY(0); }
          88% { transform: scale(0.97, 1.04) translateY(-3px); }
        }
        .odie-anim-bark { animation: odieBark 2.2s ease-in-out infinite; transform-origin: 50% 100%; }
        @keyframes odieBark {
          0%, 60%, 100% { transform: translateY(0) rotate(0); }
          12% { transform: translateY(-11px) rotate(-7deg) translateZ(10px); }
          24% { transform: translateY(0) rotate(0); }
          36% { transform: translateY(-11px) rotate(-7deg) translateZ(10px); }
          48% { transform: translateY(0) rotate(0); }
        }

        /* ---------- shared bits ---------- */
        .cat-blink-bar { animation: catBlinkSweep 5s ease-in-out infinite; }
        @keyframes catBlinkSweep { 0%, 86%, 100% { left: -100%; } 92% { left: 100%; } }
        .cat-shadow { animation: catShadow 3.2s ease-in-out infinite; }
        @keyframes catShadow { 0%,100% { transform: scaleX(1); opacity: 0.7; } 50% { transform: scaleX(0.72); opacity: 0.4; } }
        .cat-tag { animation: catTagGlow 3.2s ease-in-out infinite; text-shadow: 0 0 8px rgb(34 211 238 / 0.6); }
        @keyframes catTagGlow { 0%,100% { opacity: 0.75; } 50% { opacity: 1; } }

        /* ---------- guide ---------- */
        .guide-enter { animation: guideIn 0.35s cubic-bezier(0.16,1,0.3,1); }
        @keyframes guideIn { from { opacity: 0; transform: translateY(24px) scale(0.97); } to { opacity: 1; transform: translateY(0) scale(1); } }
        .guide-cat { animation: catBob 3.2s ease-in-out infinite; }
        .guide-line { animation: lineIn 0.5s cubic-bezier(0.16,1,0.3,1) both; }
        @keyframes lineIn { from { opacity: 0; transform: translateX(16px); } to { opacity: 1; transform: translateX(0); } }
      `}</style>
    </>
  )
}
