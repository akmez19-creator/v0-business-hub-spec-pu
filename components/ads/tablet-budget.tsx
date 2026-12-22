'use client'

import { useRef, useState } from 'react'
import { ArrowRight, CalendarCheck, Check, Wallet, X } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { USD_TO_RS } from '@/lib/ads/currency'
import { budgetPreview, campaignBudget, type BudgetCurrency } from '@/lib/ads/tv-budget'
import type { TvCampaign } from './tv-dashboard'
import s from './tablet-wall.module.css'

const dollars = (cents:number) => '$' + (cents/100).toFixed(2)
const local = (cents:number) => '≈ Rs ' + (cents*USD_TO_RS/100).toLocaleString('en-GB',{maximumFractionDigits:2})
const verify = 'Check this campaign in Meta before adding more. The new budget could not be verified.'

export function TabletBudget({ campaign, current, blocked, close, record }: {
  campaign:TvCampaign
  current?:TvCampaign
  blocked:boolean
  close:()=>void
  record:(id:string,note:string)=>void
}) {
  const [currency,setCurrency]=useState<BudgetCurrency>('USD')
  const [input,setInput]=useState('')
  const [step,setStep]=useState<'edit'|'review'|'learning'|'saved'|'verify'>('edit')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const posting=useRef(false)
  const original=campaignBudget(campaign)
  const latest=current && campaignBudget(current)
  const plan=budgetPreview(campaign,input,currency)
  const daily=original?.field==='daily_budget'
  const suffix=daily?' / day':''
  const changed=!latest || !original || original.field!==latest.field || original.expectedCents!==latest.expectedCents
    || current?.status!==campaign.status || current?.stop_time!==campaign.stop_time
  const finished=step==='saved'||step==='verify'
  const editing=step==='edit'
  const until=campaign.stop_time ? new Date(campaign.stop_time).toLocaleDateString('en-GB',{
    timeZone:'Indian/Mauritius',day:'numeric',month:'short',year:'numeric'
  }) : null
  function lock(message:string) {
    setError(message)
    setStep('verify')
    record(campaign.id,message)
  }
  async function apply() {
    if (!plan || posting.current || blocked || changed || (step!=='review' && step!=='learning')) return
    posting.current=true
    setBusy(true)
    setError('')
    try {
      const {field, expectedCents, amountCents, nextCents}=plan
      const response=await fetch('/api/ads/sales-tv/budget',{
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({campaignId:campaign.id,field,expectedCents,amountCents,force:step==='learning'}),
      })
      const result=await response.json()
      if (response.status===409 && result.code==='still_learning') {
        setStep('learning')
        setError('Meta is still learning from a recent edit. Changing the budget now can restart learning.' +
          (result.settlesAt ? ' Consider waiting until '+new Date(result.settlesAt).toLocaleString('en-GB',{
            timeZone:'Indian/Mauritius',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'
          })+' Mauritius time.' : ''))
      } else if (result.code==='budget_changed') {
        lock('The live budget has changed. Refresh the wall and review the new figures.')
      } else if (response.ok && result.success===true && result.nextCents===nextCents && result.field===field) {
        record(campaign.id,'Meta confirmed '+dollars(nextCents)+suffix)
        setStep('saved')
      } else if (response.ok || result.code==='verify_budget' || !result.code && response.status>=500) {
        lock(verify)
      } else {
        setError(result.error || 'Could not add this amount.')
        setStep('edit')
      }
    } catch { lock(verify) }
    finally { posting.current=false; setBusy(false) }
  }
  return <Dialog open onOpenChange={open=>{if(!open && !posting.current) close()}}>
    <DialogContent className={s.sheet+' '+s.budgetSheet} showCloseButton={false}>
      <header className={s.line}>
        <div><DialogTitle>{step==='saved'?'Budget updated':step==='verify'?'Check budget':editing?'Add budget':'Review budget increase'}</DialogTitle>
          <DialogDescription className={s.description}>{campaign.accountName} · {campaign.name}</DialogDescription></div>
        <button disabled={busy} aria-label="Close budget" onClick={close}><X/></button>
      </header>
      <div className={s.sheetBody}>
        <div className={s.budgetMeta}><span><Wallet/>{daily?'Daily budget':'Lifetime budget'}</span>
          <span><CalendarCheck/>{until?'End unchanged · '+until:'No end date'}</span></div>
        {editing && <>
          <div className={s.line}>
            <label htmlFor="tv-add-amount">Amount to add{daily?' each day':''}</label>
            <div className={s.units}>{(['USD','Rs'] as const).map(unit=>
              <button key={unit} aria-pressed={currency===unit} onClick={()=>{if(unit!==currency){setInput('');setCurrency(unit);setError('')}}}>{unit}</button>)}</div>
          </div>
          <div className={s.amount}><span>{currency==='USD'?'$':'Rs'}</span>
            <input id="tv-add-amount" type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" maxLength={12}
              value={input} onChange={e=>{setInput(e.target.value);setError('')}} aria-invalid={!!input&&!plan}/>
            <small>{plan?(currency==='USD'?local(plan.amountCents):dollars(plan.amountCents))+suffix:daily?'per day':'one increase'}</small></div>
          <div className={s.presets}>{(currency==='USD'?[2,5,10,20]:[100,250,500,1000]).map(value=>
            <button key={value} aria-pressed={input===String(value)} onClick={()=>{setInput(String(value));setError('')}}>{currency==='USD'?'$':'Rs '}{value}</button>)}</div>
          {input && !plan && <p data-tone="yellow" role="alert">Enter a positive amount with up to two decimals, worth at least one US cent.</p>}
        </>}
        <div className={s.comparison} aria-live="polite">
          <div><small>{step==='saved'?'Previous':'Current'}</small><b>{original?dollars(original.expectedCents):'—'}{suffix}</b>
            <small>{original && local(original.expectedCents)}</small></div><ArrowRight/>
          <div><small>{step==='saved'?'Confirmed':daily?'New daily budget':'New lifetime budget'}</small>
            <b data-tone="green">{plan?dollars(plan.nextCents)+suffix:'—'}</b>
            <small>{plan?local(plan.nextCents):'Enter an amount'}</small></div>
        </div>
        {!editing && plan && <p className={s.increment}>{step==='saved'?'Added':'Increase'} · {dollars(plan.amountCents)}{suffix} ({local(plan.amountCents)})</p>}
        <small>Meta uses USD. Rupee estimates use Rs {USD_TO_RS} per dollar and round to the nearest US cent.</small>
        {daily && <p data-tone="yellow">This increases the budget every day until you change it or the campaign stops.</p>}
        {campaign.status!=='ACTIVE' && <p>Adding budget leaves this campaign {campaign.status.toLowerCase()}.</p>}
        {error && <p className={s.confirm} role="alert">{error}</p>}
        {!finished && (changed || blocked) && <p data-tone="yellow" role="alert">{changed?'Campaign details changed. Reopen this campaign to check them.':'Waiting for current campaign data. Refresh the wall before making changes.'}</p>}
      </div>
      <footer className={s.line}>
        {!finished && <button disabled={busy} onClick={()=>{if(editing) close();else {setStep('edit');setError('')}}}>{editing?'Cancel':'Edit amount'}</button>}
        {finished ? <button className={s.extend} onClick={close}><Check/> Back to campaign</button> :
          editing ? <button className={s.extend} disabled={!plan || blocked || changed} onClick={()=>{setError('');setStep('review')}}>Review increase <ArrowRight/></button> :
          <button className={s.extend} disabled={busy || !plan || blocked || changed} onClick={apply}>{busy?'Checking Meta…':(step==='learning'?'Add anyway · ':'Confirm +')+(plan?dollars(plan.amountCents)+suffix:'')}</button>}
      </footer>
    </DialogContent>
  </Dialog>
}
