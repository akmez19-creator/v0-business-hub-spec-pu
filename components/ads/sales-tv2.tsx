'use client'

import Link from 'next/link'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDownRight, ArrowRight, ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, CircleHelp,
  Maximize2, Minimize2, Pause, Play, RefreshCw, Search, X } from 'lucide-react'
import { MAURITIUS_TZ, SYSTEM_LIVE_FROM } from '@/lib/business-date'
import { mruToday, type TvPeriod } from '@/lib/ads/tv-period'
import { USD_TO_RS } from '@/lib/ads/currency'
import { KILL_SPEND_RS } from '@/lib/ads/kill-rule'
import type { TvReport } from '@/lib/ads/tv2-report'
import { ProductThumb } from '@/components/ui/product-thumb'
import s from './sales-tv2.module.css'

const tabs = ['Overview', 'Products', 'Campaigns', 'Delivery'] as const
type Tab = (typeof tabs)[number]
const periods = [['today','Today'],['yesterday','Yesterday'],['last_7d','7 days'],['this_month','This month']]
const whole = new Intl.NumberFormat('en-GB', {maximumFractionDigits:0})
const n = (x: number) => whole.format(x)
const rs = (x?: number | null) => x == null ? '—' : 'Rs ' + n(x)
const ratio = (a:number, b:number) => b > 0 ? (a / b).toFixed(2) + '×' : '—'
const fmtTime = (v: string | Date, seconds = false) => new Date(v).toLocaleTimeString('en-GB', {
  timeZone: MAURITIUS_TZ, hour:'2-digit', minute:'2-digit', ...(seconds ? {second:'2-digit'} : {}),
})
const day = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', {timeZone:'UTC', day:'numeric',month:'short'})
type Ad = NonNullable<TvReport['ads']>['campaigns'][number]
const checkSpend = (a:Ad) => a.spend >= KILL_SPEND_RS && !a.lines
const linkProblem = (a:Ad) => a.link === 'unlinked' || a.link === 'unavailable'

function useReport(period: string) {
  const [data,setData] = useState<TvReport>()
  const [error,setError] = useState('')
  const [loading,setLoading] = useState(true)
  const [generation,setGeneration] = useState(0)
  useEffect(() => {
    let stopped = false
    let inflight: AbortController | undefined
    let lastDay = mruToday()
    let lastAttempt = 0
    const load = async () => {
      if (document.hidden || stopped) return
      inflight?.abort()
      const request = new AbortController()
      inflight = request
      lastDay = mruToday()
      lastAttempt = Date.now()
      setLoading(true)
      setError('')
      const timeout = setTimeout(() => request.abort(), 22000)
      try {
        const res = await fetch('/api/ads/sales-tv?period=' + encodeURIComponent(period), { cache:'no-store', signal:request.signal })
        if (stopped || request !== inflight) return
        if (res.status === 401 || res.status === 403) {
          setData(undefined)
          setError('Sign in with an admin or manager account to view sales.')
          return
        }
        if (!res.ok) throw new Error()
        const result: TvReport = await res.json()
        if (!result?.totals || result.dates?.period !== period || result.dates.today !== mruToday()) throw new Error()
        if (!stopped && request === inflight) setData(result)
      } catch {
        if (!stopped && request === inflight) setError('Refresh failed. Check the connection and retry.')
      } finally {
        clearTimeout(timeout)
        if (!stopped && request === inflight) setLoading(false)
      }
    }
    function tick() {
      if (lastDay !== mruToday() || Date.now() - lastAttempt >= 180000) void load()
    }
    void load()
    const timer = setInterval(tick, 15000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      stopped = true
      clearInterval(timer)
      inflight?.abort()
      document.removeEventListener('visibilitychange', tick)
    }
  }, [period,generation])
  // A failed request may retain the last complete snapshot for this exact
  // period. A different period or a new Mauritius day must never inherit it.
  const active = data?.dates.period === period && data.dates.today === mruToday() ? data : null
  return { data:active, loading, error, refresh:() => setGeneration(g => g+1) }
}

function Pace({data}: {data:TvReport}) {
  const {series, dates} = data
  const max = Math.max(1, ...series.flatMap(p=>[p.current ?? 0,p.previous ?? 0]))
  const ceiling = Math.ceil(max / 4 / (max > 40000 ? 5000 : 500)) * (max > 40000 ? 5000 : 500) * 4
  const hourly = dates.days === 1
  const x = (i:number, current:boolean) => {
    const partial = current && hourly && dates.until === dates.today && i === Math.floor(dates.minute / 60)
    return 600 * (partial ? (dates.minute + 1) / 60 : i + 1) / series.length
  }
  const y = (v:number) => 156 - v * 150 / ceiling
  const path = (field:'current'|'previous') => series.reduce((d,p,i) =>
    p[field] == null ? d : d + ' L' + x(i, field === 'current') + ',' + y(p[field]), 'M0,156')
  const last = series.filter(p=>p.current != null).length - 1
  const lastX = x(last, true)
  const lastY = y(series[last]?.current ?? 0)
  const previous = dates.prior ? day(dates.prior) + (hourly ? '' : ' – ' + day(new Date(Date.parse(dates.since) - 86400000).toISOString().slice(0,10))) : ''
  const labels = hourly ? ['00h','06h','12h','18h','24h'] :
    [day(dates.since),day(dates.until)]
  return <section className={s.panel}>
    <div className={s.panelHead}><h2>Booked sales</h2><div className={s.legend}><span>{hourly ? day(dates.since) : 'Selected days'}</span>{previous && <span>{previous}</span>}</div></div>
    <div className={s.chart} role="img" aria-label={'Cumulative booked sales by ' + (hourly ? 'hour' : 'day') + ', ' + rs(series[last]?.current)}>
      <div className={s.yAxis}>{[4,3,2,1,0].map(i=><span key={i}>{n(ceiling*i/4)}</span>)}</div>
      <div className={s.plot}><svg viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="tv2fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#42e6af" stopOpacity=".29"/><stop offset="100%" stopColor="#42e6af" stopOpacity=".01"/></linearGradient></defs>
        {[0,1,2,3,4].map(i=><line key={i} x1="0" x2="600" y1={y(ceiling*i/4)} y2={y(ceiling*i/4)} stroke="#263e47" vectorEffect="non-scaling-stroke"/>)}
        {previous && <path d={path('previous')} fill="none" stroke="#8299ae" strokeWidth={2} strokeDasharray="5 5" vectorEffect="non-scaling-stroke"/>}
        <path d={path('current') + ' L' + lastX + ',156 Z'} fill="url(#tv2fill)"/>
        <path d={path('current')} stroke="#54e4b6" strokeLinejoin="round" fill="none" strokeWidth={3} vectorEffect="non-scaling-stroke"/>
      </svg>
      <span className={s.dot} style={{left:lastX/6+'%',top:lastY/1.6+'%'}} />
      <div className={s.xAxis}>{labels.map((label,i)=><span key={i}>{label}</span>)}</div>
      </div>
    </div>
    {(data.noTime + data.previousNoTime > 0) && <small>Chart excludes entries without a matching time ({data.noTime} selected, {data.previousNoTime} prior).</small>}
  </section>
}

function Delta({value,previous}:{value:number; previous?:number}) {
  if (!previous) return <span>No comparison</span>
  const pct = (value / previous - 1)*100
  return <span className={pct < 0 ? s.amber : s.green}>{pct < 0 ? <ArrowDownRight/> : <ArrowUpRight/>}{Math.abs(pct).toFixed(1)}%</span>
}

function Metrics({data}: {data:TvReport}) {
  const {totals:t, ads, previous:p, dates} = data
  const comp = !p ? '' : dates.until === dates.today ? 'vs prior at this time' : 'vs prior period'
  return <div className={s.metrics}>
    <article><span>Booked sales</span><strong>{rs(t.booked)}</strong><small><Delta value={t.booked} previous={p?.booked}/>{p?.booked ? comp : ''}</small></article>
    <article><span>Unique clients</span><strong>{n(t.clients)}</strong><small><Delta value={t.clients} previous={p?.clients}/>{n(t.lines)} sale lines</small></article>
    <article><span>Ad spend</span><strong>{rs(ads?.spend)}</strong><small>{ads ? n(ads.campaigns.filter(a=>a.spend>0).length) + ' campaigns with spend' : 'Meta data unavailable'}</small></article>
    <article><span>Cost per ad client</span><strong>{rs(ads?.matched.clients && ads.spend ? ads.spend / ads.matched.clients : null)}</strong><small>{ads ? n(ads.matched.clients) + ' matched clients' : 'Awaiting ad data'}</small></article>
    <article><span>Booked return on ads</span><strong>{ads ? ratio(ads.matched.booked,ads.spend) : '—'}</strong><small>{ads ? rs(ads.matched.booked) + ' matched' : 'Awaiting ad data'}</small></article>
  </div>
}

function Row({label, value, note, onClick}: {label:string; value:string; note?:string; onClick?:()=>void}) {
  const body = <><span>{label}{note && <small>{note}</small>}</span><b>{value}</b>{onClick && <ArrowRight/>}</>
  return onClick ? <button className={s.action} onClick={onClick}>{body}</button> : <div className={s.action}>{body}</div>
}

type Navigate = (tab:Tab, filter?:string)=>void
function Overview({data, go}:{data:TvReport;go:Navigate}) {
  const {totals:t,ads} = data
  const noOrders = ads?.campaigns.filter(checkSpend)
  const unlinked = ads?.campaigns.filter(linkProblem)
  const percent = t.lines ? Math.round(100*t.deliveredLines/t.lines) : 0
  return <div className={s.overview}>
    <Pace data={data}/>
    <section className={s.panel}>
      <div className={s.panelHead}><h2>Order outcomes</h2><button onClick={()=>go('Delivery')}>View delivery <ArrowRight/></button></div>
      <div className={s.receipts}>
        <div><span>Delivered value</span><strong>{rs(t.delivered)}</strong></div>
        <div><span>Recorded payments</span><strong>{rs(t.paid)}</strong></div>
      </div>
      <div className={s.track}><i style={{width:percent+'%'}}/></div>
      <div className={s.caption}><span>{n(t.deliveredLines)} of {n(t.lines)} lines delivered</span><b>{t.lines ? percent + '%' : '—'}</b></div>
      <small>{n(t.cms)} CMS · {n(t.nwd)} NWD · {n(data.cancelled)} cancelled lines excluded</small>
    </section>
    <section className={s.panel}>
      <div className={s.panelHead}><h2>Top products</h2><button onClick={()=>go('Products')}>All products <ArrowRight/></button></div>
      <div className={s.ranking}>
        {data.products.slice(0,5).map((p,i)=><div key={p.id} className={s.rank}>
          <span>{String(i+1).padStart(2,'0')}</span><ProductThumb src={p.image} className={s.photo}/>
          <div><b title={p.name}>{p.name}</b><div className={s.track}><i style={{width: Math.max(0,p.booked / Math.max(1,data.products[0].booked)*100)+'%'}}/></div></div>
          <span>{n(p.clients)} clients</span><strong>{rs(p.booked)}</strong>
        </div>)}
        {!data.products.length && <small>No sales entered for this period.</small>}
      </div>
    </section>
    <section className={s.panel}>
      <div className={s.panelHead}><h2>Needs attention</h2><span className={s.note}>Check before acting</span></div>
      <Row label="Spend without matched orders" note={'Campaigns at Rs '+KILL_SPEND_RS+' or more'} value={noOrders ? n(noOrders.length) : '—'} onClick={()=>go('Campaigns','spend')}/>
      <Row label="Campaign links to check" note="Unlinked or unavailable products" value={ads?.linksLoaded && unlinked ? n(unlinked.length) : '—'} onClick={()=>go('Campaigns','links')}/>
      <Row label="Sales without an ad match" note="Includes organic sales and missing tags" value={ads ? n(t.lines - ads.matched.lines) : '—'} onClick={()=>go('Campaigns','gaps')}/>
      <Row label="CMS and NWD" note="Sale lines needing follow-up" value={n(t.cms+t.nwd)} onClick={()=>go('Delivery','follow')}/>
    </section>
  </div>
}

function Table({head,children,empty}:{head:string[];children:ReactNode;empty:boolean}) {
  return <div className={s.scroll}><table className={s.table}><thead><tr>{head.map(h=><th key={h}>{h}</th>)}</tr></thead>
    <tbody>{empty ? <tr><td colSpan={head.length}>No matching rows in this period.</td></tr> : children}</tbody></table></div>
}

function Detail({tab,data,initial}:{tab:Tab;data:TvReport;initial:string}) {
  const [search,setSearch] = useState('')
  const [mode,setMode] = useState(initial)
  const [account,setAccount] = useState('')
  const [page,setPage] = useState(0)
  const ads = data.ads
  const matches = (text:string) => text.toLowerCase().includes(search.trim().toLowerCase())
  const isAd = tab==='Campaigns'
  const isProduct = tab==='Products'
  const products = data.products.filter(p => matches(p.name)).sort((a,b)=>mode==='clients' ? b.clients-a.clients : mode==='delivered' ? b.delivered-a.delivered : b.booked-a.booked)
  const adsList = (ads?.campaigns ?? []).filter(a => (!account || a.account===account) && matches(a.name+' '+(a.product||'')) &&
    (mode==='links' ? linkProblem(a) : mode==='spend' ? checkSpend(a) : true))
  const delivery = (mode==='follow' ? data.areas : data.riders).filter(r=>matches(r.name))
  const rows = isAd ? adsList : isProduct ? products : delivery
  const count = isAd ? 6 : 8
  const pages = Math.max(1,Math.ceil(rows.length/count))
  const active = Math.min(page,pages-1)
  const offset = active*count
  const options = isAd ? [['','All campaigns'],['spend','No matched orders'],['links','Link checks'],['gaps','Ad matching']]
    : isProduct ? [['','Booked sales'],['clients','Clients'],['delivered','Delivered']] : [['','By rider'],['follow','CMS & NWD by locality']]
  const gaps = isAd && mode==='gaps'
  return <section className={s.panel}>
    <div className={s.tools}>
      <div className={s.pills}>{options.map(([key,label])=><button key={key} aria-pressed={key===mode} onClick={()=>{setMode(key);setPage(0)}}>{label}</button>)}</div>
      {!gaps && <div className={s.filters}>
        {isAd && <select aria-label="Filter campaign list by account" value={account} onChange={e=>{setAccount(e.target.value);setPage(0)}}>
          <option value="">All accounts</option>{Array.from(new Set(ads?.campaigns.map(a=>a.account))).map(name=><option key={name}>{name}</option>)}
        </select>}
        <label><Search/><input aria-label={'Search '+tab} placeholder={'Find '+(isAd?'campaign':isProduct?'product':mode==='follow'?'locality':'rider')} value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/></label>
      </div>}
    </div>
    {isAd && !ads ? <p role="status">Meta spend unavailable. Sales and delivery figures are still available.</p> :
    gaps && ads ? <div className={s.gaps}>
      <div><h2>Ad matching</h2><p>One sale line can match only one campaign. Unmatched lines stay in the business total.</p></div>
      <div><Row label="Matched sale lines" value={n(ads.matched.lines)}/><Row label="No ad ID" value={n(ads.missing)}/>
        <Row label="Text label instead of an ID" value={n(ads.labelled)}/><Row label="Unknown or ambiguous ad ID" value={n(ads.other)}/></div>
    </div> : <>
      <div className={s.caption}><span>{n(rows.length)} {isAd?'campaigns':isProduct?'products':mode==='follow'?'localities':'rider groups'}
        {isAd && ' · '+rs(adsList.reduce((a,c)=>a+c.spend,0))+' shown · Headline figures cover both accounts'}
        {isProduct && ' · Spend follows the linked product. Sales follow the item ordered.'}
        {!isAd && !isProduct && ' · Outcomes of sales entered in the selected period, across delivery dates.'}
        </span>
        {isAd && <Link href="/dashboard/ads" prefetch={false}>Ads Manager <ArrowUpRight/></Link>}
        {!isAd && !isProduct && <Link href="/dashboard/admin/cms" prefetch={false}>CMS Review <ArrowUpRight/></Link>}
      </div>
      {isAd && mode==='spend' && <small>At least Rs {KILL_SPEND_RS} spent without a matched sale. Check attribution and campaign age before acting.</small>}
      {isAd && !ads?.linksLoaded && <small>Product links could not be loaded. Link checks are unavailable.</small>}
      {isAd ? <Table head={['Campaign','Account','Spend','Messages','Clients','Cost / client','Booked','Return']} empty={!rows.length}>
        {adsList.slice(offset,offset+count).map(a=><tr key={a.id}><td><b>{a.name}</b><small>{a.product || (a.link==='unknown'?'Links unavailable': a.link==='unavailable'?'Product unavailable':'Unlinked')}{a.status && ' · '+a.status}</small></td>
          <td>{a.account}</td><td>{rs(a.spend)}</td><td>{n(a.messages)}</td><td>{n(a.clients)}</td><td>{rs(a.clients && a.spend ? a.spend/a.clients : null)}</td><td>{rs(a.booked)}</td><td>{ratio(a.booked,a.spend)}</td></tr>)}
      </Table> : isProduct ? <Table head={['Product sold','Clients','Sale lines','Booked','Delivered','Payments','Ad spend']} empty={!rows.length}>
        {products.slice(offset,offset+count).map(p=><tr key={p.id}><td><div className={s.product}><ProductThumb src={p.image} className={s.photo}/>{p.name}</div></td><td>{n(p.clients)}</td><td>{n(p.lines)}</td><td>{rs(p.booked)}</td><td>{rs(p.delivered)}</td><td>{rs(p.paid)}</td><td>{rs(p.spend)}</td></tr>)}
      </Table> : <Table head={[mode==='follow'?'Locality':'Rider','Clients','Lines','CMS','NWD','Booked','Delivered','Payments']} empty={!rows.length}>
        {delivery.slice(offset,offset+count).map(r=><tr key={r.name}><td>{r.name}</td><td>{n(r.clients)}</td><td>{n(r.lines)}</td><td>{n(r.cms)}</td><td>{n(r.nwd)}</td><td>{rs(r.booked)}</td><td>{rs(r.delivered)}</td><td>{rs(r.paid)}</td></tr>)}
      </Table>}
      <div className={s.pager}><button aria-label="Previous page" disabled={!active} onClick={()=>setPage(active-1)}><ChevronLeft/></button>
        {active+1} / {pages}<button aria-label="Next page" disabled={active+1>=pages} onClick={()=>setPage(active+1)}><ChevronRight/></button></div>
    </>}
  </section>
}

export function SalesTv2({ onBack, initialPeriod }: { onBack?: () => void; initialPeriod?: TvPeriod } = {}) {
  const [period,setPeriod] = useState(initialPeriod?.kind === 'day' && initialPeriod.date >= SYSTEM_LIVE_FROM
    ? initialPeriod.date : initialPeriod && (initialPeriod.kind === 'this_month' || initialPeriod.kind === 'yesterday' ||
      initialPeriod.kind === 'last_7d') ? initialPeriod.kind : 'today')
  const [tab,setTab] = useState<Tab>('Overview')
  const [filter,setFilter] = useState('')
  const [play,setPlay] = useState(false)
  const [full,setFull] = useState(false)
  const [now,setNow] = useState<Date>()
  const [help,setHelp] = useState(false)
  const wall = useRef<HTMLDivElement>(null)
  const {data,error,loading,refresh} = useReport(period)
  const go:Navigate = (next,mode='') => {setPlay(false);setTab(next);setFilter(mode)}
  useEffect(()=>{
    const tick=()=>setNow(new Date())
    const resize=()=>setFull(!!document.fullscreenElement)
    tick()
    resize()
    const t=setInterval(tick,1000)
    document.addEventListener('fullscreenchange',resize)
    return ()=>{clearInterval(t);document.removeEventListener('fullscreenchange',resize)}
  },[])
  useEffect(()=>{
    if(!play || !data) return
    const t=setInterval(()=>{setFilter('');setTab(v=>tabs[(tabs.indexOf(v)+1)%tabs.length])},20000)
    return ()=>clearInterval(t)
  },[play,!!data])
  useEffect(()=>{
    function key(e:KeyboardEvent) {
      if (e.key !== 'Escape' || document.fullscreenElement) return
      if (help) setHelp(false)
      else if (play) setPlay(false)
      else if(tab!=='Overview') go('Overview')
      else onBack?.()
    }
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  },[help,play,tab,onBack])
  const [fullError,setFullError]=useState(false)
  async function toggleFull() {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen() }
    catch { setFullError(true) }
  }
  const date = data?.dates
  const custom = !periods.some(([key])=>key===period)
  return <div className={s.wall} ref={wall}>
    <div className={s.inner}>
      <header className={s.header}>
        {onBack ? <button className={s.brand} onClick={onBack}><ChevronLeft/> Campaign wall</button> :
        <div className={s.brand}><span>m.</span>Sales TV <b>2.0</b></div>}
        <nav className={s.tabs} aria-label="Sales TV screens">{tabs.map(name=><button key={name} aria-pressed={name===tab} onClick={()=>go(name)}>{name}</button>)}</nav>
        <div className={s.commands}>
          <button title="Rotate screens every 20 seconds" aria-label={play?'Stop rotation':'Start rotation'} aria-pressed={play} onClick={()=>{setHelp(false);setPlay(v=>!v)}}>{play?<Pause/>:<Play/>}</button>
          <button title="Refresh" aria-label="Refresh figures" disabled={loading} onClick={refresh}><RefreshCw className={loading?s.spin:''}/></button>
          <button title="Full screen" aria-label="Toggle full screen" onClick={toggleFull}>{full?<Minimize2/>:<Maximize2/>}</button>
          <button title="How figures are counted" aria-label="How figures are counted" aria-expanded={help} onClick={()=>{setPlay(false);setHelp(v=>!v)}}><CircleHelp/></button>
          <Link href="/dashboard/ads?view=tv" prefetch={false}>Classic TV</Link>
          {onBack ? <button onClick={onBack} aria-label="Close reports"><X/></button> : <Link href="/dashboard/ads" prefetch={false} aria-label="Exit to Ads Manager" title="Exit to Ads Manager"><X/></Link>}
        </div>
      </header>
      <div className={s.subhead}>
        <div className={s.pills}>
          {periods.map(([key,label])=><button key={key} aria-pressed={key===period} onClick={()=>setPeriod(key)}>{label}</button>)}
          <label className={s.calendar} data-active={custom}><CalendarDays/>{custom ? day(period) : 'Date'}<input type="date" aria-label="Choose sales date" min={SYSTEM_LIVE_FROM} max={now ? mruToday(now) : undefined} value={custom ? period : ''} onChange={e=>{if(e.target.value && e.target.validity.valid) setPeriod(e.target.value)}}/></label>
        </div>
        <div className={s.clock}>{date && <span>{day(date.since)}{date.until!==date.since && ' – '+day(date.until)}</span>}
          <i/>Mauritius <b>{now ? fmtTime(now,true) : '--:--:--'}</b></div>
      </div>
      {help && <section className={s.help}><strong>How to read this wall</strong>
        <p>Sales use the Mauritius entry date and exclude cancellations, exchanges, refunds and gift lines. CMS and NWD stay in booked value. Clients are distinct normalized phone numbers. A client can appear on several rows but counts once at the top.</p>
        <p>Delivered value and recorded payments follow those sales as their status changes. Payments include cash, bank and Juice recorded as paid. Product links allocate spend. Only exact, unambiguous ad IDs attribute sales to a campaign.</p>
        <p>Ad totals cover MBM and Destockage at the system rate of Rs {USD_TO_RS} per USD. Return compares matched bookings with spend and excludes costs and fulfilment. The previous period is the same number of days immediately before the selection. The chart shows the full earlier period. We hide comparisons when missing times make a same-time comparison unreliable.</p>
      </section>}
      {fullError && <small>Full screen is unavailable in this browser.</small>}
      {error && <p className={s.warning} role="alert">{error} {data && 'Showing the last successful update from '+fmtTime(data.at)+'.'}</p>}
      {!data ? <div className={s.center} role="status">{loading ? <><RefreshCw className={s.spin}/>Loading sales…</> : <button onClick={refresh}>Retry</button>}</div> :
        <>
          {(!data.ads || data.ads.warning || !data.ads.linksLoaded) && <div role="status" className={s.warning}>
            {!data.ads ? 'Ad data unavailable. Sales and deliveries are still shown.' : data.ads.warning || 'Campaign links unavailable. Product spend is hidden.'}
          </div>}
          <Metrics data={data}/>
          {tab==='Overview' ? <Overview data={data} go={go}/> :
            <div className={s.detail} onPointerDown={()=>setPlay(false)} onKeyDown={()=>setPlay(false)}><Detail key={tab+filter+period} tab={tab} data={data} initial={filter}/></div>}
          <footer className={s.footer}><span><i className={error?s.bad:''}/>{loading?'Refreshing':error?'Last good sales':'Sales updated'} {fmtTime(data.at)}
            {data.ads && ' · Ads '+fmtTime(data.ads.asOf)}{play && ' · Rotating every 20s'}</span>
            <span>{data.missingPhone ? n(data.missingPhone)+(data.missingPhone === 1 ? ' line' : ' lines')+' without a client number · ' : ''}All sales by entry date · MBM + DBM ads</span>
          </footer>
        </>}
    </div>
  </div>
}
