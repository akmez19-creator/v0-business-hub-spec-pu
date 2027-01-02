'use client'

import Link from 'next/link'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, ArrowRight, BarChart3, CalendarPlus, Cat, Wallet, ChevronLeft, ChevronRight, CircleHelp, Maximize2, Minimize2, Pause, Play, RefreshCw, Search, X } from 'lucide-react'
import { TvPeriodPicker } from './tv-period-picker'
import { TvPurchaseTests } from './tv-purchase-tests'
import { TvRulesCat } from './tv-rules-cat'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { ProductThumb } from '@/components/ui/product-thumb'
import { RECOMMENDATION_STYLES, VERDICT_STYLES } from '@/lib/ads-recommendations'
import { campaignBudget } from '@/lib/ads/tv-budget'
import { TabletBudget } from './tablet-budget'
import { USD_TO_RS } from '@/lib/ads/currency'
import { MIN_EXTEND_DAYS } from '@/lib/ads/extension-plan'
import { periodLabel } from '@/lib/ads/tv-period'
import type { TvActivity, TvCampaign, TvDashboardProps, TvGroup } from './tv-dashboard'
import s from './tablet-wall.module.css'

type Zone = 'green' | 'yellow' | 'red' | 'none'
type Attribution = { revenue:number; orders:number; clients:number }
type Campaign = TvCampaign & {
  revenue:(Attribution & { perAd: (Attribution & {id:string})[] }) | null
  daysLeft:number|null
  learning:{ label:string; settled:boolean } | null
  locked:boolean
  budgetNote?:string
  capNote?:string
}
type Item = Omit<TvGroup,'campaigns'> & {
  campaigns:Campaign[]
  rank:number
  zone:Zone
  ending:number|null
  off:boolean
  priority:number
  stalled:{ hoursAgo:number; turnOff:boolean } | null
  baseline?:number|null
  edits:TvActivity[]
}
type BudgetChange = 20 | 50 | -10 | 'optimum' | 'optimum2'
type WallActions = {
  busy:boolean
  recordBudget:(id:string,note:string)=>void
  refresh:()=>void
  dialog:ReactNode
  extend:(campaign:TvCampaign)=>void
  extendEnding:()=>void
  toggle:(id:string, status:string)=>void
  boost:(id:string, value:BudgetChange)=>void
  cap:(id:string,name:string)=>void
}
type Props = {
  board:TvDashboardProps
  items:Item[]
  totalClients:number
  average:number|null
  up:number
  down:number
  zones:Record<Zone,{count:number; clients:number}>
  riders:ReactNode
  edits:ReactNode
  attribution:ReactNode
  snapshot:()=>unknown
  ending:number
  actions:WallActions
}

const zones: [Zone,string][] = [['green','≤ 50'],['yellow','51–75'],['red','> 75'],['none','No cost']]
const money = new Intl.NumberFormat('en-GB',{ maximumFractionDigits:0 })
const n = (v:number) => money.format(v)
const rs = (v:number|null|undefined) => v == null ? '—' : 'Rs ' + n(v)
const usd = (minor?:string|null) => minor == null ? '—' : '$' + (Number(minor)/100).toFixed(2)
const when = (date:string) => new Date(date).toLocaleDateString('en-GB',{ timeZone:'Indian/Mauritius',day:'numeric',month:'short' })
const budgetOptions: [BudgetChange,string,string][] = [
  [20,'+20%','Increase by 20%'],[50,'+50%','Increase by 50%'],[-10,'−10%','Reduce by 10%'],
  ['optimum','OPT · $1.25/day','Reduce to $1.25 per remaining day'],
  ['optimum2','OPT2 · $2/day','Reduce to $2 per remaining day'],
]
const readableAction = (p:Item) => {
  if (p.campaigns.every(c=>c.controlsUnavailable)) return 'View only'
  if (p.off) return 'Off'
  if (p.isUnlinked) return 'Check link'
  if (p.stalled) return p.stalled.turnOff ? 'Review pause' : 'Review cut'
  if (p.todayEdit) return p.todayEdit.direction === 'increase' ? 'Raised' : 'Reduced'
  return p.recommendation ? RECOMMENDATION_STYLES[p.recommendation.action].label : '—'
}

function CampaignCard({ c, actions, editable, add }: { c:Campaign; actions:WallActions; editable:boolean; add:(c:Campaign)=>void }) {
  const active = c.status === 'ACTIVE'
  const spend = Number(c.spend || 0)*USD_TO_RS
  const results = c.results ?? 0
  const details = c.revenue
  const lifetime = Number(c.lifetime_budget || 0)>0
  const budget=campaignBudget(c)
  const used=lifetime && c.budget_remaining != null ? Math.min(100,Math.max(0,100-100*Number(c.budget_remaining)/Number(c.lifetime_budget))) : null
  const [change,setChange] = useState<BudgetChange|'status'|null>(null)
  const question = change === 'status' ? (active ? 'Pause this campaign on Facebook?' : 'Resume this campaign and allow it to spend again?')
    : change === 'optimum' || change === 'optimum2'
    ? budgetOptions.find(([v])=>v===change)?.[2] + ' until the end date?'
    : (change === -10 ? 'Reduce' : 'Increase') + (lifetime ? ' the remaining budget' : ' the daily budget') + ' by ' + Math.abs(Number(change)) + '%?'
  function apply() {
    if (!editable || actions.busy || change===null) return
    setChange(null)
    if (change==='status') { if (!c.locked) actions.toggle(c.id,c.status) }
    else if (!c.budgetNote && budget) actions.boost(c.id,change)
  }
  return <article className={s.campaign}>
    <div className={s.line}>
      <div><h3>{c.name}</h3><small>{c.accountName} · <b data-tone={active?'green':'muted'}>{active?'Active':c.status}</b>
        {c.stop_time && ' · Ends '+when(c.stop_time)} {c.learning && <span data-tone={c.learning.settled?'green':'yellow'}> · {c.learning.label}</span>}</small></div>
      {editable && budget && <div className={s.primaryActions}>
        <button className={s.extend} disabled={actions.busy || !!c.budgetNote} onClick={()=>add(c)}><Wallet/>Add budget</button>
        {lifetime && c.daysLeft !== null && <button disabled={actions.busy || !!c.budgetNote} onClick={()=>actions.extend(c)}>
          <CalendarPlus/> Extend · +{MIN_EXTEND_DAYS} days</button>}
      </div>}
    </div>
    <div className={s.figures}>
      <span>Spend<b>{rs(spend)}</b></span>
      <span>{c.resultKind && c.resultKind !== 'none' ? ({msg:'Messages',lead:'Leads',buy:'Purchases'})[c.resultKind] : 'Results'}<b>{n(results)} {results>0 && <small>· {rs(spend/results)} each</small>}</b></span>
      <span>Ad clients<b>{details ? n(details.clients) : '—'}</b></span>
      <span>Cost / client<b>{rs(details?.clients ? spend/details.clients : null)}</b></span>
      <span>Booked<b>{rs(details?.revenue)}</b></span>
    </div>
    <details className={s.adIds}><summary>Ad IDs and orders · {c.ads?.length || c.adIds?.length || 0}</summary>
      {(c.ads?.length ? c.ads : (c.adIds||[]).map(id=>({id,postId:null}))).map(a=>{
        const row=details?.perAd.find(r=>r.id===a.id)
        return <div className={s.line} key={a.id}><code>{a.id}</code>
          <span>{row ? n(row.clients)+' clients · '+n(row.orders)+' orders · '+rs(row.revenue) : 'No matching orders'}</span>
          {a.postId && <a href={'https://www.facebook.com/'+a.postId} target="_blank" rel="noopener noreferrer">View post</a>}</div>
      })}
    </details>
    {c.controlsUnavailable && <small>View only · This campaign could not be matched to an active or paused campaign in this account.</small>}
    {editable && <>
      {c.budgetNote ? <div className={s.confirm} role="status">
        <span>{c.budgetNote}</span><button onClick={actions.refresh} disabled={actions.busy}><RefreshCw/>Refresh budget</button>
      </div> : <div className={s.budgetBar}>
        <span>{!budget ? 'Check budget in Meta' : lifetime ? 'Lifetime '+usd(c.lifetime_budget) : 'Daily '+usd(c.daily_budget)}</span>
        {used!==null && <><i><i style={{width:used+'%'}}/></i><span>{usd(c.budget_remaining)} left</span></>}
        {c.capNote && <small>{c.capNote}</small>}
      </div>}
      <div className={s.actions}>
        {budgetOptions.map(([value,label,full])=><button aria-pressed={change===value} disabled={actions.busy || !budget || !!c.budgetNote}
          title={full} key={value} onClick={()=>setChange(value)}>{label}</button>)}
        <button disabled={actions.busy} onClick={()=>{setChange(null); actions.cap(c.id,c.name)}}>Cost cap $</button>
        <button disabled={actions.busy || c.locked} aria-pressed={change==='status'} data-tone={active?'red':'green'} onClick={()=>setChange('status')}>{c.locked?'Saved':active?'Pause':'Resume'}</button>
      </div>
      {change !== null && <div className={s.confirm} role="group" aria-label="Confirm campaign change">
        <span>{question}<small>{c.name} · This changes the live campaign.</small></span>
        <button onClick={()=>setChange(null)}>Cancel</button>
        <button className={s.extend} disabled={actions.busy || (change==='status' && c.locked)} onClick={apply}>Confirm</button>
      </div>}
    </>}
  </article>
}

function ProductDetail({ item:p, actions, reportPeriod, close, blocked, add }: {
  blocked:boolean; add:(c:Campaign)=>void
  item:Item; actions:WallActions; reportPeriod?:string; close:()=>void
}) {
  const rec = p.recommendation
  return <Dialog open onOpenChange={open=>{if (!open && !actions.busy) close()}}>
    <DialogContent className={s.sheet} showCloseButton={false}>
      <header className={s.line}>
        <div><DialogTitle>{p.productName}</DialogTitle>
          <DialogDescription className={s.description}>{reportPeriod && reportPeriod+' · '}{p.campaigns.length} {p.campaigns.length===1?'campaign':'campaigns'} · {n(p.clients)} clients · {rs(p.cac)} per client · {rs(p.totalSpend*USD_TO_RS)} spent</DialogDescription></div>
        <button aria-label="Close product" onClick={close} disabled={actions.busy}><X/></button>
      </header>
      <div className={s.sheetBody}>
        {blocked ? <div className={s.confirm} role="status">Current campaign data is required to make changes.<button disabled={actions.busy} onClick={actions.refresh}>Refresh</button></div>
          : reportPeriod && <div className={s.periodNotice}><b>Live controls</b> Changes apply now. The figures below cover the selected dates.</div>}
        {rec && <p><b data-tone={p.zone}>{readableAction(p)} · </b>{rec.reason} {rec.verdict && VERDICT_STYLES[rec.verdict].label}</p>}
        {p.todayEdit && <p>Budget {p.todayEdit.direction} · {p.todayEdit.summary} {p.baseline!=null && ' · First observed '+rs(p.baseline)+' per client'}</p>}
        {p.crossSell && p.crossSell.clientCount>0 && <p>Other products bought by these clients · {p.crossSell.clientCount} clients · {p.crossSell.orderCount} orders · {rs(p.crossSell.amountRs)}</p>}
        <small>Lowest cost per result first · {n(p.totalResults ?? 0)} results · {rs(p.costPerResult)} per result</small>
        {p.campaigns.map(c=><CampaignCard key={[c.id,c.status,c.stop_time,c.lifetime_budget,c.daily_budget,blocked,c.controlsUnavailable].join(':')}
          c={c} actions={actions} editable={!blocked && !c.controlsUnavailable} add={add}/>)}
        <h3>Today’s edits</h3>
        {!p.edits.length && <small>No edits recorded today.</small>}
        {p.edits.map((e,i)=><p key={i}>{new Date(e.eventTime).toLocaleTimeString('en-GB',{timeZone:'Indian/Mauritius',hour:'2-digit',minute:'2-digit'})} · {e.actorName} · {e.changeSummary}</p>)}
      </div>
    </DialogContent>
  </Dialog>
}
function ProductRow({p,open}:{p:Item;open:()=>void}) {
  const active = p.campaigns.filter(c=>c.status==='ACTIVE' && Number(c.spend)>0)
  const liveSpend = active.reduce((sum,c)=>sum+Number(c.spend),0)*USD_TO_RS
  const delta = p.todayEdit && p.baseline && p.cac!=null ? Math.round((p.cac/p.baseline-1)*100) : null
  return <button className={s.row} data-zone={p.zone} onClick={open} aria-label={p.productName+': campaign details'}>
    <small>{p.rank}</small>
    <span className={s.product}>
      <ProductThumb src={p.productImage} className={s.image} fallback={<i className={s.image}>{p.productName[0]}</i>}/>
      <span><b>{p.productName}</b><small>{p.ending!=null && <em>{p.ending===0?'Ends today':p.ending+'d left'} · </em>}
        {p.campaigns.length} {p.campaigns.length===1?'campaign':'campaigns'}{p.crossSell?.clientCount ? ' · +'+p.crossSell.clientCount+' repeat' : ''}</small></span>
    </span>
    <span>{n(p.totalSpend*USD_TO_RS)}</span>
    <b>{n(p.clients)}</b>
    <b data-tone={p.zone}>{p.cac==null?'—':n(p.cac)}{delta!=null && <small>{delta>0?'+':''}{delta}%</small>}</b>
    <span>{active.length}/{p.campaigns.length}<small>{rs(liveSpend)}</small></span>
    <span className={s.signal} data-tone={p.off?'muted':p.stalled || p.recommendation?.action==='DECREASE'?'red':p.recommendation?.action==='INCREASE'?'green':p.todayEdit?'blue':'muted'}>
      {readableAction(p)}<ChevronRight/>
    </span>
  </button>
}

export function TabletWall({ board:b, items, totalClients, average, up, down, zones:summary,
  riders, edits, attribution, snapshot, ending, actions }:Props) {
  const [rail,setRail]=useState('Riders')
  const [filter,setFilter]=useState('all')
  const [sort,setSort]=useState('cost')
  const [search,setSearch]=useState('')
  const [page,setPage]=useState(0)
  const [expanded,setExpanded]=useState('')
  const [budget,setBudget]=useState<Campaign|null>(null)
  const [compact,setCompact]=useState(false)
  const [vision,setVision]=useState(true)
  const [guide,setGuide]=useState(false)
  const [full,setFull]=useState(false)
  const [hint,setHint]=useState('')
  const [rotate,setRotate]=useState(false)
  const [about,setAbout]=useState(false)
  const [size,setSize]=useState({cols:1,rows:7})
  const table=useRef<HTMLDivElement>(null)
  const live=b.period.kind==='today'
  const ready=!b.waiting
  const alerts=items.filter(p=>p.priority>=0).sort((a,c)=>a.priority-c.priority)
  const chosen=items.find(p=>p.key===expanded)
  const queue=items.filter(p=>filter==='all'||(filter==='alerts'?p.priority>=0:filter==='ending'?p.ending!=null:p.zone===filter))
    .filter(p=>[p.productName,...p.campaigns.map(c=>c.name)].some(x=>x.toLowerCase().includes(search.trim().toLowerCase())))
  if (filter==='alerts') queue.sort((a,c)=>a.priority-c.priority)
  else if (sort==='spend') queue.sort((a,c)=>c.totalSpend-a.totalSpend)
  else if (sort==='clients') queue.sort((a,c)=>c.clients-a.clients)
  else if (sort==='ending') queue.sort((a,c)=>(a.ending??Infinity)-(c.ending??Infinity))
  const capacity=size.cols*size.rows
  const pages=Math.max(1,Math.ceil(queue.length/capacity))
  const current=Math.min(page,pages-1)
  const rows=queue.slice(current*capacity,(current+1)*capacity)
  const chunk=Math.ceil(rows.length/size.cols)
  const booked=b.adRevenueLeftover ? Object.values(b.adRevenue||{}).reduce((sum,a)=>sum+a.revenue,0) : null
  const other=b.adRevenueLeftover ? b.adRevenueLeftover.labelledRevenue+b.adRevenueLeftover.missingRevenue : null
  function choose(key:string) {
    setFilter(key===filter?'all':key);setPage(0);setRotate(false)
  }
  function open(p:Item) { setRotate(false); setExpanded(p.key) }
  function exit() {
    if (document.fullscreenElement) void document.exitFullscreen().catch(()=>{})
    b.onExit()
  }
  useEffect(()=>{
    const el=table.current
    if (!el) return
    const observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect
      const cols=compact ? Math.max(1,Math.min(4,Math.floor(width/321))) : width>=1630?3:width>=1080?2:1
      const count=Math.max(1,Math.floor((height-32)/(compact?33:width>=1600?51:45)))
      setSize(old=>old.cols===cols && old.rows===count ? old : {cols, rows:count})
    })
    observer.observe(el)
    return ()=>observer.disconnect()
  },[compact])
  useEffect(()=>{
    const update=()=>setFull(!!document.fullscreenElement)
    update()
    document.addEventListener('fullscreenchange',update)
    return ()=>document.removeEventListener('fullscreenchange',update)
  },[])
  useEffect(()=>{
    if (!rotate || expanded || guide || about || actions.dialog || b.reportOpen) return
    const timer=setInterval(()=>{
      if (!document.hidden && !document.querySelector('[role="dialog"]')) setPage(p=>(p+1)%pages)
    },16000)
    return ()=>clearInterval(timer)
  },[rotate,expanded,guide,about,!!actions.dialog,b.reportOpen,pages])
  useEffect(()=>{
    function key(e:KeyboardEvent) {
      if (e.key!=='Escape'||e.defaultPrevented||document.fullscreenElement||b.reportOpen||guide||expanded||actions.dialog||about||document.querySelector('[role="dialog"]')) return
      if (search) {setSearch(''); setPage(0)}
      else if (filter!=='all') choose('all')
      else exit()
    }
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  })
  async function fullscreen() {
    try {
      setHint('')
      if(document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch { setHint('For full screen on this tablet, open the site from your Home Screen.') }
  }
  const period=periodLabel(b.period)
  const newPeriod=(value:typeof b.period)=>{
    setFilter('all');setSearch('');setExpanded('');setPage(0);setRotate(false);b.onPeriodChange(value)
  }
  const metric=(label:string,value:ReactNode,tone='')=><div><small>{label}</small><strong data-tone={tone}>{ready?value:'—'}</strong></div>
  return <div className={s.wall} inert={b.reportOpen || undefined} aria-label="Sales TV 2.0">
    <header className={s.header}>
      <h1><span>m.</span>Sales TV <b>2.0</b></h1>
      <TvPeriodPicker period={b.period} onChange={newPeriod}/>
      <div className={s.buttons}>
        <button onClick={b.onShowReport}><BarChart3/> Reports</button>
        <button title={'Last refresh '+b.formatLastRefresh(b.lastRefresh)+' Mauritius'} aria-label="Refresh all figures" disabled={b.refreshing} onClick={b.onRefresh}><RefreshCw className={b.refreshing?s.spin:''}/>{b.formatCountdown(b.countdown)}</button>
        <button aria-label="Toggle Vision cat" aria-pressed={vision} onClick={()=>setVision(v=>!v)}><Cat/></button>
        <button aria-label="Toggle full screen" onClick={fullscreen}>{full?<Minimize2/>:<Maximize2/>}</button>
        <button aria-label="About this wall" onClick={()=>setAbout(true)}><CircleHelp/></button>
        <button aria-label="Exit to Ads Manager" onClick={exit}><X/></button>
      </div>
    </header>
    {(b.warning || hint) && <div className={s.warning} role="status">{b.warning || hint}<button onClick={()=>{setHint('');b.onRefresh()}}>Refresh</button></div>}
    <section className={s.metrics} aria-label="Campaign totals">
      {metric('Spend · '+period,rs(b.totalSpend*USD_TO_RS),'yellow')}
      {metric('Product clients',n(totalClients),'blue')}
      {metric('Avg cost / client',rs(average),average==null?'':average<=75?'green':average<100?'yellow':'red')}
      {metric('Edited today',<><span data-tone="green">↑ {up}</span> <span data-tone="red">↓ {down}</span></>)}
      {metric('Active now',n(items.flatMap(p=>p.campaigns).filter(c=>c.status==='ACTIVE').length),'green')}
      {metric('With spend',n(b.campaignsWithSpendCount))}
      {metric('Meta due',rs(b.totalBalanceOwed*USD_TO_RS),'red')}
    </section>
    <div className={s.strip}>
      <div className={s.stripScroll}>
        <button onClick={()=>setAbout(true)}><b>{ready?items.length:'—'}</b> products · {ready?b.campaignCount:'—'} campaigns</button>
        {ready && b.pageStats?.map(p=><button key={p.page} onClick={()=>setAbout(true)}><b>{p.page}</b> {n(p.clients)} clients · {rs(p.cac)}</button>)}
        <button onClick={()=>setRail('Ad clients')}>Booked by ad <b data-tone="green">{rs(booked)}</b></button>
        <button onClick={()=>setRail('Ad clients')}>No ad ID <b data-tone="yellow">{rs(other)}</b></button>
      </div>
      <TvPurchaseTests tablet period={b.period} onChanged={b.onRefresh} readOnly={!ready || !!b.blockEdits}/>
      <button className={s.extend} onClick={actions.extendEnding} disabled={!ready || actions.busy || !ending || !!b.blockEdits}><CalendarPlus/>Extend ending · {ending}</button>
    </div>
    <main className={s.main}>
      <div className={s.league}>
        <div className={s.tools}>
          <label className={s.search}><Search/><input aria-label="Find product or campaign" type="search" placeholder="Find product or ad" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);setRotate(false)}}/></label>
          <div className={s.zones} aria-label="Filter by cost per client in Rs">
            {zones.map(([zone,label])=><button data-tone={zone} key={zone} aria-pressed={filter===zone} onClick={()=>choose(zone)}>
              <i/>{label} <b>{ready?summary[zone].count:'—'}</b></button>)}
          </div>
          <select aria-label="Rank products by" value={sort} onChange={e=>{setSort(e.target.value);setPage(0);setRotate(false)}}>
            <option value="cost">Cost / client</option><option value="clients">Most clients</option>
            <option value="spend">Most spent</option><option value="ending">Ending first</option>
          </select>
        </div>
        <div className={s.tables} data-compact={compact} ref={table}>
          {!ready || !rows.length ? <div className={s.empty} role="status">{!ready ? (b.warning?'Refresh to restore the product board.':'Loading '+period+'…') :
            <>{items.length?'No matching products':'No products for these dates'}<button onClick={()=>{setFilter('all');setSearch('');setPage(0)}}>Clear filters</button></>}</div> :
          Array.from({length:size.cols},(_,index)=>rows.slice(index*chunk,(index+1)*chunk)).filter(col=>col.length).map((col,i)=>
            <section key={i} className={s.column}><div className={s.labels}>
              <span>#</span><span>Product</span><span>{compact?'Spend':'Spend Rs'}</span><span>Clients</span><span>{compact?'Cost':'Cost Rs'}</span>
              <span>{live?'Live':'Active'} · Rs</span><span>{compact?'':'Action'}</span></div>
              {col.map(p=><ProductRow key={p.key} p={p} open={()=>open(p)}/>)}
            </section>)}
        </div>
        <footer className={s.pager}>
          <button onClick={()=>{setSearch('');setFilter('all');setPage(0)}} aria-pressed={filter==='all'&&!search}>All {ready?items.length:''}</button>
          <button onClick={()=>choose('ending')} aria-pressed={filter==='ending'}>Ending {ready?items.filter(p=>p.ending!=null).length:''}</button>
          <button aria-pressed={compact} onClick={()=>{setCompact(!compact);setPage(0)}}>Compact</button>
          <span>{ready&&queue.length?current*capacity+1:0}–{ready?current*capacity+rows.length:0} of {ready?queue.length:0}</span>
          <button aria-label={rotate?'Pause pages':'Rotate pages'} aria-pressed={rotate} disabled={pages===1} onClick={()=>setRotate(v=>!v)}>{rotate?<Pause/>:<Play/>}</button>
          <button aria-label="Previous products" disabled={!current} onClick={()=>{setPage(current-1);setRotate(false)}}><ChevronLeft/></button>
          <button aria-label="Next products" disabled={current+1>=pages} onClick={()=>{setPage(current+1);setRotate(false)}}><ChevronRight/></button>
        </footer>
      </div>
      <aside className={s.side}>
        <nav>{['Riders','Ad clients','Edits'].map(name=><button aria-pressed={rail===name} key={name} onClick={()=>setRail(name)}>{name}</button>)}</nav>
        <div className={s.rail} key={rail}>{rail==='Riders'?riders:rail==='Edits'?edits:attribution||<div className={s.empty}>No ad matches for these dates.</div>}</div>
        {rail==='Riders' && <div className={s.batch}><span>By delivery date</span><button onClick={()=>b.onRidersDateChange?.(null)}>Active batch</button></div>}
      </aside>
    </main>
    {ready && live && alerts.length>0 && <div className={s.ticker}>
      <button aria-pressed={filter==='alerts'} onClick={()=>choose('alerts')}><AlertCircle/>Review {alerts.length}</button>
      <div><div style={{animationDuration:Math.max(25,alerts.length*6)+'s'}}>{[0,1].map(copy=><div key={copy} aria-hidden={copy===1 || undefined}>{alerts.map(p=>
        <button key={p.key} tabIndex={copy?-1:0} onClick={()=>open(p)}><b>{p.productName}</b> · {p.cac===null?'No clients · '+rs(p.totalSpend*USD_TO_RS)+' spent':rs(p.cac)+'/client'} · {readableAction(p)} <ArrowRight/></button>)}</div>)}</div></div>
    </div>}
    {vision && <div className={s.dock}><TvRulesCat docked getSnapshot={ready?snapshot:undefined}
      onGuideOpenChange={setGuide} alertCount={ready && live ? alerts.length : 0} clientsToday={live && ready?totalClients:null}/></div>}
    {budget && <TabletBudget campaign={budget} current={chosen?.campaigns.find(c=>c.id===budget.id && c.accountId===budget.accountId && !c.controlsUnavailable && !c.budgetNote)}
      blocked={!!b.blockEdits || !ready || actions.busy} close={()=>setBudget(null)} record={actions.recordBudget}/>}
    {chosen && ready && !actions.dialog && !budget && <ProductDetail item={chosen} actions={actions} reportPeriod={live?undefined:period}
      blocked={!!b.blockEdits} add={setBudget} close={()=>setExpanded('')}/>}
    {actions.dialog}
    {about && <Dialog open onOpenChange={setAbout}><DialogContent className={s.sheet}>
      <DialogTitle>Sales TV 2.0 · {period}</DialogTitle>
      <DialogDescription className={s.description}>Last ad refresh at {b.formatLastRefresh(b.lastRefresh)} Mauritius · {b.accountNames?.join(' + ')}</DialogDescription>
      <div className={s.sheetBody}>
        <h3>Reading the wall</h3>
        <p>Product clients follow the original Sales TV rules. Someone who buys two different products can count once on each. Reports counts distinct phone numbers across non-cancelled sales.</p>
        <p>Spend includes paused campaigns. The live column counts active campaigns with spend and shows their share in rupees. The product cost divides spend by product clients. Page costs are estimates.</p>
        <p>Riders follow the delivery batch. Spend and product clients follow the selected sales period. Campaign controls always change current settings. You can edit from any date view.</p>
        <h3>Changing a budget</h3>
        <p>Tap a product and choose Add budget to increase one campaign by a fixed amount. Extend moves the end date and shows any extra funding needed. The percentage buttons use remaining funds for lifetime campaigns and the daily amount for daily campaigns.</p>
        <h3>Cost per client</h3>
        {zones.map(([z,label])=><div className={s.line} key={z}><b data-tone={z}>{z==='none'?label:'Rs '+label}</b><span>{summary[z].count} products · {n(summary[z].clients)} clients</span></div>)}
        <h3>Booked value</h3>
        <p>By ad ID {rs(booked)} · CRM labels {rs(b.adRevenueLeftover?.labelledRevenue)} · Missing ID {rs(b.adRevenueLeftover?.missingRevenue)}. Bookings are separate from collected payments.</p>
        <div className={s.actions}><Link href="/dashboard/ads?view=tv" prefetch={false}>Classic Sales TV</Link><Link href="/dashboard/deliveries/tv" prefetch={false}>Operations TV</Link><Link href="/dashboard/ads" prefetch={false}>Ads Manager</Link></div>
      </div>
    </DialogContent></Dialog>}
  </div>
}
