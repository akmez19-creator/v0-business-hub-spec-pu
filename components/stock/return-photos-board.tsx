import Link from 'next/link'
import { Camera, CheckCircle2, ChevronLeft, ChevronRight, CircleAlert, Clock, ImageOff } from 'lucide-react'
import { createAdminClient } from '@/lib/supabase/server'
import { SYSTEM_LIVE_FROM } from '@/lib/business-date'
import { cn } from '@/lib/utils'

const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

/**
 * RETURN PHOTOS, ALL RIDERS (owner, 17 Nov: "see all data possible regarding return pictures" on the Returns
 * overview, where only the vans still to settle were listed). Read-only board over `van_return_photos`:
 * per rider and round day - photos sent, when and by whom, the days a photo covers, the count against the
 * expected returns (manual_result: expected / seen per product, short lines and the clients they concern),
 * who checked it and when, and the note. Each cell opens that van's returns check for that day.
 */

type Line = { product: string; expected: number; seen: number; status: string; clients?: { customer?: string | null; orderCode?: string | null; qty?: number }[] }
type Manual = { lines?: Line[]; decided?: string[]; summary?: { expectedUnits?: number; seenUnits?: number; short?: number } } | null
type Photo = {
  id: string; rider_id: string; return_date: string; photo_url: string; note: string | null; created_at: string
  uploaded_by: string | null; verified_by: string | null; verified_at: string | null; verdict: string | null
  manual_result: Manual; covers_from: string | null
}

type CellState = 'none' | 'waiting' | 'counting' | 'ok' | 'short' | 'idle'
type Cell = {
  state: CellState
  photos: Photo[]
  /** Clients not reached / refused that day: what should come back. */
  returnsHint: number
  expected: number | null
  seen: number | null
  missing: number
  extra: number
  shortLines: Line[]
  decided: number
  lines: number
  checker: Photo | null
}

const STATE: Record<CellState, { label: string; tone: string }> = {
  none: { label: 'No photo', tone: 'border-red-500/40 bg-red-500/10 text-red-500' },
  waiting: { label: 'To count', tone: 'border-amber-500/40 bg-amber-500/10 text-amber-500' },
  counting: { label: 'Counting', tone: 'border-sky-500/40 bg-sky-500/10 text-sky-500' },
  ok: { label: 'Checked', tone: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-500' },
  short: { label: 'Short', tone: 'border-red-500/40 bg-red-500/10 text-red-500' },
  idle: { label: 'Nothing back', tone: 'border-border text-muted-foreground' },
}

const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const fmtShort = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' })
const fmtAt = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Indian/Mauritius', weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function buildCell(photos: Photo[], returnsHint: number): Cell {
  const base = { photos, returnsHint, expected: null, seen: null, missing: 0, extra: 0, shortLines: [], decided: 0, lines: 0, checker: null }
  if (!photos.length) return { ...base, state: returnsHint > 0 ? 'none' : 'idle' }
  // One check per rider and day: the count lives on whichever photo carries one (same rule as the van screen).
  const carrier = photos.find((p) => p.manual_result) ?? null
  if (!carrier?.manual_result) return { ...base, state: 'waiting' }
  const m = carrier.manual_result
  const lines = m.lines ?? []
  const missing = lines.reduce((n, l) => n + Math.max(0, l.expected - l.seen), 0)
  const extra = lines.reduce((n, l) => n + Math.max(0, l.seen - l.expected), 0)
  const shortLines = lines.filter((l) => l.seen < l.expected)
  const verified = photos.find((p) => p.verified_at) ?? null
  return {
    ...base,
    state: !verified ? 'counting' : missing > 0 ? 'short' : 'ok',
    expected: m.summary?.expectedUnits ?? lines.reduce((n, l) => n + l.expected, 0),
    seen: m.summary?.seenUnits ?? lines.reduce((n, l) => n + l.seen, 0),
    missing, extra, shortLines,
    decided: Math.min(lines.length, m.decided?.length ?? 0),
    lines: lines.length,
    checker: verified ?? carrier,
  }
}

export async function ReturnPhotosBoard({ today, focusDay, until: untilParam, hrefFor }: {
  today: string
  /** Day shown in detail; defaults to the newest round day. */
  focusDay?: string | null
  /** Newest day of the 6-day window (owner, 5 Dec: "I don't see the past month"); defaults to today. */
  until?: string | null
  hrefFor: (contractorId: string | null, day: string) => string
}) {
  const db = createAdminClient()
  const isDay = (d?: string | null): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d)
  // A focused day outside the window moves the window to it.
  const until = isDay(untilParam) && untilParam < today ? untilParam : isDay(focusDay) && focusDay < today ? focusDay : today
  const from = shiftDay(until, -14)

  // Round days and who worked them: orders with a result, paged (a day is ~350 rows).
  type Row = { rider_id: string; active_date: string; status: string }
  const rows: Row[] = []
  for (let a = 0; a < 20_000; a += 1000) {
    const { data, error } = await db.from('deliveries').select('rider_id, active_date, status').gte('active_date', from).lte('active_date', until)
      .not('rider_id', 'is', null).in('status', ['delivered', 'cms', 'nwd']).order('id').range(a, a + 999)
    if (error || !data) break
    rows.push(...(data as Row[]))
    if (data.length < 1000) break
  }
  const { data: photoRows } = await db.from('van_return_photos')
    .select('id, rider_id, return_date, photo_url, note, created_at, uploaded_by, verified_by, verified_at, verdict, manual_result, covers_from')
    .gte('return_date', from).lte('return_date', until).order('created_at')
  const photos = (photoRows ?? []).map((p) => ({ ...p, return_date: String(p.return_date).slice(0, 10), covers_from: p.covers_from ? String(p.covers_from).slice(0, 10) : null })) as Photo[]

  const days = [...new Set([...rows.map((r) => String(r.active_date).slice(0, 10)), ...photos.map((p) => p.return_date)])].sort().reverse().slice(0, 6)
  if (!days.length && until === today) return null
  // Default: the newest day that has photos (today's round usually has none until the evening).
  const day = focusDay && days.includes(focusDay) ? focusDay : days.find((d) => photos.some((p) => p.return_date === d)) ?? days[0] ?? until

  // Window navigation: 6 round days back / forward, or straight to a month since the system went live.
  const link = (u: string | null, d?: string) => `?${new URLSearchParams({ ...(u ? { photosUntil: u } : {}), ...(d ? { photos: d } : {}) }).toString()}`
  const oldest = days[days.length - 1] ?? until
  const earlier = oldest > SYSTEM_LIVE_FROM ? link(shiftDay(oldest, -1)) : null
  const later = until < today ? link(shiftDay(until, 14) >= today ? null : shiftDay(until, 7)) : null
  const months: { key: string; label: string; until: string | null }[] = []
  for (let m = today.slice(0, 7); m >= SYSTEM_LIVE_FROM.slice(0, 7); m = shiftDay(`${m}-01`, -1).slice(0, 7)) {
    const end = shiftDay(`${shiftDay(`${m}-28`, 7).slice(0, 7)}-01`, -1)
    months.push({ key: m, label: new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }), until: end >= today ? null : end })
  }
  const nav = (
    <nav aria-label="Days shown" className="flex flex-wrap items-center gap-1.5">
      {earlier ? <Link href={earlier} className="flex min-h-9 items-center gap-1 rounded-full border border-border px-3 text-xs"><ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />Earlier</Link> : null}
      {months.map((m) => (
        <Link key={m.key} href={link(m.until)} aria-current={until.slice(0, 7) === m.key ? 'true' : undefined} className={cn('flex min-h-9 items-center rounded-full border px-3 text-xs', until.slice(0, 7) === m.key ? 'border-sky-500 bg-sky-500/15 text-sky-500' : 'border-border text-muted-foreground')}>{m.label}</Link>
      ))}
      {later ? <Link href={later} className="flex min-h-9 items-center gap-1 rounded-full border border-border px-3 text-xs">Later<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" /></Link> : null}
      {until < today ? <Link href="?" className="flex min-h-9 items-center px-2 text-xs text-muted-foreground underline">Back to today</Link> : null}
    </nav>
  )
  if (!days.length) return (
    <section className="glass-card flex flex-col gap-3 rounded-xl p-3" aria-label="Return photos - all riders">{nav}<p className="py-4 text-center text-xs text-muted-foreground">No round in these days.</p></section>
  )

  const returnsHint = new Map<string, number>()
  const worked = new Set<string>()
  for (const r of rows) {
    const d = String(r.active_date).slice(0, 10)
    worked.add(`${r.rider_id}|${d}`)
    if (r.status !== 'delivered') returnsHint.set(`${r.rider_id}|${d}`, (returnsHint.get(`${r.rider_id}|${d}`) ?? 0) + 1)
  }
  const photosOf = new Map<string, Photo[]>()
  for (const p of photos) photosOf.set(`${p.rider_id}|${p.return_date}`, [...(photosOf.get(`${p.rider_id}|${p.return_date}`) ?? []), p])

  const riderIds = [...new Set([...rows.map((r) => r.rider_id), ...photos.map((p) => p.rider_id)])]
  const people = [...new Set(photos.flatMap((p) => [p.uploaded_by, p.verified_by]).filter(Boolean) as string[])]
  const [{ data: riders }, { data: profiles }] = await Promise.all([
    db.from('riders').select('id, name, contractor_id').in('id', riderIds),
    people.length ? db.from('profiles').select('id, name').in('id', people) : Promise.resolve({ data: [] as { id: string; name: string | null }[] }),
  ])
  const who = new Map((profiles ?? []).map((p) => [p.id as string, ((p.name as string | null) || 'someone') as string]))
  const riderList = (riders ?? [])
    .filter((r) => days.some((d) => worked.has(`${r.id}|${d}`) || photosOf.has(`${r.id}|${d}`)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))

  const cell = (riderId: string, d: string) => buildCell(photosOf.get(`${riderId}|${d}`) ?? [], returnsHint.get(`${riderId}|${d}`) ?? 0)
  const focus = riderList
    .filter((r) => worked.has(`${r.id}|${day}`) || photosOf.has(`${r.id}|${day}`))
    .map((r) => ({ rider: r, c: cell(r.id as string, day) }))
  const tally = (s: CellState) => focus.filter((f) => f.c.state === s).length
  const sum = (k: 'missing' | 'extra') => focus.reduce((n, f) => n + f.c[k], 0)
  const photoCount = focus.reduce((n, f) => n + f.c.photos.length, 0)

  return (
    <section className="glass-card space-y-3 rounded-xl p-3" aria-labelledby="return-photos-board">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="return-photos-board" className="flex items-center gap-2 text-sm font-semibold"><Camera className="h-4 w-4 text-sky-500" aria-hidden="true" />Return photos - all riders</h2>
          <p className="text-[11px] text-muted-foreground text-pretty">Who sent the picture of his returns, when, and whether it was counted against what should come back. Tap a day to open that van&apos;s check.</p>
        </div>
        <p className="text-[11px] font-medium text-muted-foreground">{fmtDay(oldest)} – {fmtDay(days[0])}</p>
      </div>
      {nav}

      {/* The focused day in figures. */}
      <dl className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
        {[
          { label: 'Photos', value: String(photoCount), sub: fmtDay(day), tone: '' },
          { label: 'Riders sent', value: `${focus.length - tally('none') - tally('idle')}/${focus.length - tally('idle')}`, sub: tally('none') ? `${tally('none')} missing` : 'all in', tone: tally('none') ? 'text-red-500' : 'text-emerald-500' },
          { label: 'To count', value: String(tally('waiting') + tally('counting')), sub: tally('counting') ? `${tally('counting')} half done` : 'not started', tone: tally('waiting') + tally('counting') ? 'text-amber-500' : '' },
          { label: 'Checked OK', value: String(tally('ok')), sub: 'count = expected', tone: 'text-emerald-500' },
          { label: 'Units short', value: String(sum('missing')), sub: `${tally('short')} rider${tally('short') === 1 ? '' : 's'}`, tone: sum('missing') ? 'text-red-500' : '' },
          { label: 'Units extra', value: String(sum('extra')), sub: 'more than expected', tone: sum('extra') ? 'text-sky-500' : '' },
        ].map((k) => (
          <div key={k.label} className="rounded-lg border border-border/60 px-2 py-1.5">
            <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{k.label}</dt>
            <dd className={cn('text-lg font-bold tabular-nums leading-tight', k.tone)}>{k.value}</dd>
            <dd className="truncate text-[10px] text-muted-foreground">{k.sub}</dd>
          </div>
        ))}
      </dl>

      {/* Rider x day: the status of every return check of the last rounds. */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[26rem] text-xs">
          <caption className="sr-only">Return photo status per rider and round day</caption>
          <thead>
            <tr className="text-[10px] uppercase tracking-wide text-muted-foreground">
              <th scope="col" className="py-1 pr-2 text-left font-medium">Rider</th>
              {days.map((d) => (
                <th key={d} scope="col" className={cn('px-0.5 py-1 text-center font-medium', d === day && 'text-sky-500')}>{fmtShort(d)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {riderList.map((r) => (
              <tr key={r.id as string} className="border-t border-border/60">
                <th scope="row" className="max-w-[7rem] truncate py-1 pr-2 text-left font-medium">{r.name as string}</th>
                {days.map((d) => {
                  const c = cell(r.id as string, d)
                  const on = worked.has(`${r.id}|${d}`) || c.photos.length > 0
                  if (!on) return <td key={d} className="px-0.5 py-1 text-center text-muted-foreground/50">-</td>
                  const s = STATE[c.state]
                  const detail = c.state === 'short' ? `-${c.missing} units`
                    : c.state === 'ok' ? `${c.seen} units`
                    : c.state === 'counting' ? `${c.decided}/${c.lines} done`
                    : c.state === 'none' ? `${c.returnsHint} clients`
                    : c.state === 'idle' ? 'all delivered'
                    : `${c.photos.length} ph`
                  return (
                    <td key={d} className="px-0.5 py-1 text-center">
                      <Link
                        href={hrefFor((r.contractor_id as string | null) ?? null, d)}
                        className={cn('inline-flex min-w-[3.5rem] flex-col items-center rounded-md border px-1 py-0.5 leading-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', s.tone)}
                        aria-label={`${r.name} ${fmtDay(d)}: ${s.label}${c.photos.length ? `, ${c.photos.length} photos` : ''}${c.missing ? `, ${c.missing} short` : ''}`}
                      >
                        <span className="text-[10px] font-semibold">{s.label}</span>
                        <span className="tabular-nums text-[10px] opacity-80">{detail}</span>
                      </Link>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1 text-[10px] text-muted-foreground">Checked = units counted · Short = units missing · Counting = products done · No photo = clients whose items should come back. Photo count and times are in the cards below.</p>
      </div>

      {/* Day chips: which day the cards below describe. */}
      <div className="flex flex-wrap gap-1" role="group" aria-label="Day shown in detail">
        {days.map((d) => (
          <Link key={d} href={link(until < today ? until : null, d)} aria-current={d === day ? 'true' : undefined} className={cn('rounded-full border px-2 py-0.5 text-[11px]', d === day ? 'border-sky-500 bg-sky-500/15 text-sky-500' : 'border-border text-muted-foreground')}>{fmtDay(d)}</Link>
        ))}
      </div>

      {/* Every rider of the focused day, in full. */}
      <ul className="grid gap-2 lg:grid-cols-2">
        {focus.sort((a, b) => order(a.c.state) - order(b.c.state) || String(a.rider.name).localeCompare(String(b.rider.name))).map(({ rider, c }) => {
          const s = STATE[c.state]
          const first = c.photos[0]
          const last = c.photos[c.photos.length - 1]
          const covers = c.photos.map((p) => p.covers_from ?? p.return_date).sort()[0]
          const uploaders = [...new Set(c.photos.map((p) => (p.uploaded_by ? who.get(p.uploaded_by) : null)).filter(Boolean))]
          return (
            <li key={rider.id as string} className="space-y-1.5 rounded-lg border border-border/60 p-2">
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 truncate text-sm font-semibold">{rider.name as string}</p>
                <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold', s.tone)}>
                  {c.state === 'ok' ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : c.state === 'none' ? <ImageOff className="h-3 w-3" aria-hidden="true" /> : c.state === 'short' ? <CircleAlert className="h-3 w-3" aria-hidden="true" /> : <Clock className="h-3 w-3" aria-hidden="true" />}
                  {s.label}{c.state === 'short' ? ` ${c.missing}` : ''}
                </span>
              </div>

              {c.photos.length > 0 ? (
                <ul className="flex gap-1.5 overflow-x-auto pb-0.5" aria-label="Photos">
                  {c.photos.slice(0, 6).map((p, i) => (
                    <li key={p.id} className="shrink-0">
                      <a href={p.photo_url} target="_blank" rel="noreferrer" className="block h-14 w-14 overflow-hidden rounded-md border border-border">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={p.photo_url} alt={`${rider.name} returns ${fmtDay(day)}, photo ${i + 1}${p.note ? ` - ${p.note}` : ''}`} className="h-full w-full object-cover" loading="lazy" />
                      </a>
                    </li>
                  ))}
                  {c.photos.length > 6 && <li className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md border border-border text-xs text-muted-foreground">+{c.photos.length - 6}</li>}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">{c.returnsHint ? `No photo yet - ${c.returnsHint} client${c.returnsHint === 1 ? '' : 's'} not reached or refused, their items should come back.` : 'Every order delivered - nothing to bring back.'}</p>
              )}

              <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px]">
                {first && <Info label="Sent" value={fmtAt(first.created_at) === fmtAt(last.created_at) ? fmtAt(first.created_at) : `${fmtAt(first.created_at)} - ${fmtAt(last.created_at).split(' ').pop()}`} />}
                {uploaders.length > 0 && <Info label="By" value={uploaders.join(', ')} />}
                {covers && covers !== day && <Info label="Covers" value={`${fmtDay(covers)} - ${fmtDay(day)}`} />}
                {c.expected != null && <Info label="Expected" value={`${c.expected} units`} />}
                {c.seen != null && <Info label="Counted" value={`${c.seen} units`} tone={c.missing ? 'text-red-500' : 'text-emerald-500'} />}
                {c.state === 'counting' && <Info label="Progress" value={`${c.decided} of ${c.lines} products`} tone="text-sky-500" />}
                {c.extra > 0 && <Info label="Extra" value={`${c.extra} units`} tone="text-sky-500" />}
                {c.checker?.verified_at && <Info label="Checked" value={`${fmtAt(c.checker.verified_at)}${c.checker.verified_by && who.get(c.checker.verified_by) ? ` · ${who.get(c.checker.verified_by)}` : ''}`} />}
                {c.returnsHint > 0 && <Info label="Not reached / refused" value={`${c.returnsHint} clients`} />}
              </dl>

              {c.shortLines.length > 0 && (
                <ul className="space-y-0.5 rounded-md border border-red-500/30 bg-red-500/5 p-1.5 text-[11px]" aria-label="Short products">
                  {c.shortLines.slice(0, 5).map((l) => (
                    <li key={l.product} className="flex justify-between gap-2">
                      <span className="min-w-0 truncate">{l.product}{l.clients?.length ? <span className="text-muted-foreground"> · {l.clients.filter((x) => (x.qty ?? 1) > 0).map((x) => x.customer || x.orderCode).filter(Boolean).slice(0, 2).join(', ')}</span> : null}</span>
                      <span className="shrink-0 font-semibold tabular-nums text-red-500">{l.seen} of {l.expected}</span>
                    </li>
                  ))}
                  {c.shortLines.length > 5 && <li className="text-muted-foreground">+{c.shortLines.length - 5} more products short</li>}
                </ul>
              )}
              {(c.checker?.verdict || c.photos.some((p) => p.note)) && (
                <p className="text-[11px] text-muted-foreground">
                  {c.checker?.verdict ? <>Note: <span className="text-foreground">{c.checker.verdict}</span></> : null}
                  {c.photos.filter((p) => p.note).map((p) => <span key={p.id} className="block">Photo note: {p.note}</span>)}
                </p>
              )}
              <Link href={hrefFor((rider.contractor_id as string | null) ?? null, day)} className="inline-block text-[11px] font-medium text-sky-500 underline-offset-2 hover:underline">
                {c.state === 'waiting' || c.state === 'counting' ? 'Count it now' : c.state === 'none' ? 'Add his photo' : 'Open the check'}
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

const ORDER: CellState[] = ['short', 'none', 'waiting', 'counting', 'ok', 'idle']
const order = (s: CellState) => ORDER.indexOf(s)

function Info({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex min-w-0 gap-1">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0 truncate font-medium tabular-nums', tone)}>{value}</dd>
    </div>
  )
}
