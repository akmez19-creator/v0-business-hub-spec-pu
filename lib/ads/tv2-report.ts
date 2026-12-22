import { SYSTEM_LIVE_FROM, mauritiusNow } from '../business-date'
import { mruToday, periodWindow } from './tv-period'
import { validDay } from './purchase-tests'

export function tvDates(period: string, now: Date) {
  const today = mruToday(now)
  const window = period === 'today' || period === 'yesterday' || period === 'last_7d' || period === 'this_month'
    ? periodWindow({ kind: period }, today)
    : validDay(period) ? { entryDate: period, entryTo: null } : null
  if (!window?.entryDate || window.entryDate > today) return null
  const since = window.entryDate < SYSTEM_LIVE_FROM ? SYSTEM_LIVE_FROM : window.entryDate
  const until = window.entryTo ?? window.entryDate
  if (since > until) return null
  const days = Math.round((Date.parse(until) - Date.parse(since)) / 86400000) + 1
  const prior = new Date(Date.parse(since) - days * 86400000).toISOString().slice(0, 10)
  const clock = mauritiusNow(now)
  return { period, today, since, until, days, prior: prior < SYSTEM_LIVE_FROM ? null : prior,
    minute: until === today ? clock.getHours() * 60 + clock.getMinutes() : 1439 }
}

export type TvDates = NonNullable<ReturnType<typeof tvDates>>
export type Sale = {
  day: string; minute: number | null; status: string; client: string | null; booked: number; paid: number
  productId: string | null; product: string; ad: string | null; rider: string | null; area: string | null
}
export type MetaCampaign = {
  id: string; name: string; account: string; spendRs: number; adIds: string[]; messages: number; status: string | null
}
export type TvFeed = { campaigns: MetaCampaign[]; asOf: string; source: 'cache' | 'meta'; warning: string | null }
export type Catalogue = Map<string, { name: string; image: string | null }>
export type Links = Map<string, string | null>

const cents = (value: number) => Math.round(value * 100)
const money = (value: number) => Math.round(value) / 100
const dayNo = (date: string, start: string) => Math.round((Date.parse(date) - Date.parse(start)) / 86400000)

function tally() {
  return { clients: new Set<string>(), lines: 0, booked: 0, paid: 0, delivered: 0, deliveredLines: 0, cms: 0, cmsValue: 0, nwd: 0 }
}
type Tally = ReturnType<typeof tally>
function count(t: Tally, row: Sale) {
  if (row.client) t.clients.add(row.client)
  t.lines++
  t.booked += cents(row.booked)
  t.paid += cents(row.paid)
  if (row.status === 'delivered') { t.delivered += cents(row.booked); t.deliveredLines++ }
  if (row.status === 'cms') { t.cms++; t.cmsValue += cents(row.booked) }
  if (row.status === 'nwd') t.nwd++
}
function total(t: Tally) {
  return { ...t, clients: t.clients.size, booked: money(t.booked), paid: money(t.paid),
    delivered: money(t.delivered), cmsValue: money(t.cmsValue) }
}
function group<K>(map: Map<K, Tally>, key: K, row: Sale) {
  let t = map.get(key)
  if (!t) { t = tally(); map.set(key, t) }
  count(t, row)
}

// The wall takes only summaries. The database supplies an opaque, query-local
// client number so no telephone or customer address is sent to the display.
export function buildTvReport(dates: TvDates, sales: Sale[], catalogue: Catalogue, links: Links | null, feed: TvFeed | null, at: string) {
  const current = tally(), previous = tally(), matched = tally()
  const byProduct = new Map<string, Tally>(), byCampaign = new Map<string, Tally>(), riders = new Map<string, Tally>()
  const byArea = new Map<string, Tally>()
  const adOwner = new Map<string, string | null>()
  const byName = new Map<string, string | null>()
  const norm = (name: string) => name.trim().toLowerCase()
  for (const [id, p] of catalogue) {
    const name = norm(p.name)
    byName.set(name, byName.has(name) ? null : id)
  }
  const distinct = new Map((feed?.campaigns ?? []).map(c => [c.id, c]))
  for (const campaign of distinct.values()) {
    for (const ad of campaign.adIds) {
      if (!/^\d{6,}$/.test(ad)) continue
      adOwner.set(ad, adOwner.has(ad) && adOwner.get(ad) !== campaign.id ? null : campaign.id)
    }
  }
  const hourly = dates.days === 1
  const points = Array.from({length: hourly ? 24 : dates.days}, (_, i) => ({
    label: hourly ? String(i).padStart(2,'0') : new Date(Date.parse(dates.since) + i * 86400000).toISOString().slice(5),
    now: 0, prior: 0,
  }))
  const names = new Map<string, {name: string; image: string | null}>()
  let noTime = 0, previousNoTime = 0, cancelled = 0, missingPhone = 0, missing = 0, labelled = 0, other = 0
  let incompleteComparison = false
  const through = hourly ? Math.floor(dates.minute / 60) : points.length - 1
  for (const row of sales) {
    if (row.day > dates.until || row.day < (dates.prior ?? dates.since)) continue
    const past = row.day < dates.since
    if (row.status === 'cancelled' || row.status === 'canceled') { if (!past) cancelled++; continue }
    const index = hourly ? (row.minute == null ? -1 : Math.floor(row.minute / 60))
      : dayNo(row.day, past ? dates.prior! : dates.since)
    if (past) {
      if (points[index]) points[index].prior += cents(row.booked)
      if (index === -1) previousNoTime++
      // Never compare a partial business day with a full one.
      if (dates.until === dates.today && dayNo(row.day, dates.prior!) === dates.days - 1) {
        // Do not silently drop undated hours from the comparison denominator.
        if (row.minute === null) incompleteComparison = true
        if (row.minute === null || row.minute > dates.minute) continue
      }
      count(previous, row)
      continue
    }
    if (row.day === dates.today && row.minute === null) incompleteComparison = true
    if (points[index]) points[index].now += cents(row.booked)
    else noTime++
    count(current, row)
    if (!row.client) missingPhone++
    const text = row.product?.trim() || 'Unspecified product'
    const id = row.productId ?? byName.get(norm(text))
    const key = id ?? 'text:' + norm(text)
    names.set(key, (id && catalogue.get(id)) || { name: text, image: null })
    group(byProduct, key, row)
    group(riders, row.rider || 'Unassigned', row)
    if (row.status === 'cms' || row.status === 'nwd') group(byArea, row.area || 'No locality', row)
    const ad = row.ad?.trim()
    if (!ad) missing++
    else if (!/^\d{6,}$/.test(ad)) labelled++
    else {
      const campaign = adOwner.get(ad)
      if (campaign) { count(matched, row); group(byCampaign, campaign, row) }
      else other++
    }
  }
  const spendByProduct = new Map<string, number>()
  let spend = 0
  const campaigns = Array.from(distinct.values()).flatMap(c => {
    const t = total(byCampaign.get(c.id) ?? tally())
    if (!t.lines && !c.spendRs && !c.messages && c.status !== 'ACTIVE') return []
    const productId = links?.get(c.id)
    const price = cents(c.spendRs)
    spend += price
    if (productId) spendByProduct.set(productId, (spendByProduct.get(productId) ?? 0) + price)
    return [{ ...t, id: c.id, name: c.name, account: c.account, status: c.status, messages: c.messages, spend: money(price),
      link: !links ? 'unknown' : !productId ? 'unlinked' : !catalogue.has(productId) ? 'unavailable' : 'linked',
      product: productId ? catalogue.get(productId)?.name ?? null : null }]
  }).sort((a,b) => b.spend - a.spend || b.booked - a.booked)
  const products = Array.from(byProduct, ([id,t]) => ({
    ...total(t), id, ...names.get(id)!, spend: links && feed ? money(spendByProduct.get(id) ?? 0) : null,
  })).sort((a,b) => b.booked - a.booked || b.clients - a.clients)
  const rank = (map: Map<string,Tally>) => Array.from(map, ([name,t]) => ({ name,...total(t) })).sort((a,b) => b.lines - a.lines)
  let sum = 0, priorSum = 0
  const series = points.map((p,i) => {
    sum += p.now
    priorSum += p.prior
    return { label:p.label, current:i > through ? null : money(sum), previous:dates.prior ? money(priorSum) : null }
  })
  return {
    at, dates, totals: total(current), previous: dates.prior && !incompleteComparison ? total(previous) : null, series, noTime, previousNoTime,
    cancelled, missingPhone, products, riders: rank(riders), areas: rank(byArea),
    ads: feed ? { asOf:feed.asOf, source:feed.source, warning:feed.warning, spend:money(spend), campaigns,
      matched: total(matched), missing, labelled, other, linksLoaded:!!links } : null,
  }
}

export type TvReport = ReturnType<typeof buildTvReport>
