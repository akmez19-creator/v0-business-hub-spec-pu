'use client'

import { useState } from 'react'
import { Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { AGENT_CHANNELS, AGENT_MODES, AI_AGENT_BUSINESSES, CONFIG_LIMITS, UNLIMITED, type AgentConfig, type AgentMode, type BusinessCode, type ConfigPatch, type ThreadControl } from '@/lib/inbox-ai-agent/contract'
import { cn } from '@/lib/utils'
import { CHANNEL_LABELS, MODE_HELP, MODE_LABELS, timeAgo } from './vocabulary'

function ModeSwitch({ value, onChange, business }: { value: AgentMode; onChange: (mode: AgentMode) => void; business: string }) {
  return (
    <div role="radiogroup" aria-label={`${business} mode`} className="grid grid-cols-3 rounded-md border border-border bg-muted/40 p-0.5">
      {AGENT_MODES.map((mode) => {
        const active = value === mode
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(mode)}
            className={cn(
              'h-8 rounded-[5px] text-xs font-semibold transition-colors',
              active
                ? mode === 'live' ? 'bg-emerald-500 text-white shadow-sm' : mode === 'watch' ? 'bg-sky-500 text-white shadow-sm' : 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {MODE_LABELS[mode]}
          </button>
        )
      })}
    </div>
  )
}

function NumberField({ id, label, value, limits, suffix, onCommit }: { id: string; label: string; value: number; limits: readonly [number, number]; suffix: string; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(String(value))
  const [editing, setEditing] = useState(false)
  const shown = editing ? draft : String(value)
  const commit = () => {
    setEditing(false)
    const n = Number(draft)
    if (Number.isInteger(n) && n >= limits[0] && n <= limits[1] && n !== value) onCommit(n)
    else setDraft(String(value))
  }
  return (
    <div className="flex items-center justify-between gap-3">
      <Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>
      <div className="flex items-center gap-1.5">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={limits[0]}
          max={limits[1]}
          value={shown}
          onFocus={() => { setDraft(String(value)); setEditing(true) }}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
          className="h-8 w-20 text-right text-sm tabular-nums"
        />
        <span className="w-10 text-xs text-muted-foreground">{suffix}</span>
      </div>
    </div>
  )
}

function BusinessCard({ config, name, onSave }: { config: AgentConfig; name: string; onSave: (patch: ConfigPatch) => Promise<void> }) {
  const [confirmLive, setConfirmLive] = useState(false)
  const setMode = (mode: AgentMode) => {
    if (mode === config.mode) return
    if (mode === 'live') { setConfirmLive(true); return }
    void onSave({ mode })
  }
  return (
    <div className="space-y-4 rounded-lg border border-border bg-card p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">{config.business} <span className="font-normal text-muted-foreground">· {name}</span></h3>
        {config.updatedAt ? <span className="text-[11px] text-muted-foreground">changed {timeAgo(config.updatedAt, Date.now())}</span> : null}
      </div>

      <div className="space-y-1.5">
        <ModeSwitch value={config.mode} onChange={setMode} business={config.business} />
        <p className="text-xs text-muted-foreground text-pretty">{MODE_HELP[config.mode]}</p>
      </div>

      <fieldset className="space-y-2" disabled={config.mode === 'off'}>
        <legend className="sr-only">Channels</legend>
        {AGENT_CHANNELS.map((channel) => {
          const id = `${config.business}-${channel}`
          return (
            <div key={channel} className="flex items-center justify-between gap-3">
              <Label htmlFor={id} className={cn('text-xs', config.mode === 'off' ? 'text-muted-foreground/60' : 'text-muted-foreground')}>{CHANNEL_LABELS[channel]}</Label>
              <Switch id={id} checked={config.channels[channel]} onCheckedChange={(checked) => void onSave({ channels: { ...config.channels, [channel]: checked } })} aria-label={`${CHANNEL_LABELS[channel]} on ${config.business}`} />
            </div>
          )
        })}
        <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2">
          <div className="min-w-0">
            <Label htmlFor={`${config.business}-orders`} className={cn('text-xs', config.mode === 'off' ? 'text-muted-foreground/60' : 'text-foreground')}>Create orders</Label>
            <p className="text-[11px] text-muted-foreground text-pretty">Off: confirmations are held for the team even when every field is known.</p>
          </div>
          <Switch id={`${config.business}-orders`} checked={config.orders} onCheckedChange={(checked) => void onSave({ orders: checked })} aria-label={`Create orders on ${config.business}`} />
        </div>
      </fieldset>

      <fieldset className="space-y-2 border-t border-border/60 pt-3" disabled={config.mode === 'off'}>
        <legend className="sr-only">Limits</legend>
            <NumberField id={`${config.business}-hour`} label="AI drafts per hour (0 = unlimited)" value={config.maxPerHour} limits={CONFIG_LIMITS.maxPerHour} suffix={config.maxPerHour === UNLIMITED ? 'unlimited' : '/ h'} onCommit={(v) => void onSave({ maxPerHour: v })} />
            <NumberField id={`${config.business}-day`} label="AI drafts per day (0 = unlimited)" value={config.maxPerDay} limits={CONFIG_LIMITS.maxPerDay} suffix={config.maxPerDay === UNLIMITED ? 'unlimited' : '/ day'} onCommit={(v) => void onSave({ maxPerDay: v })} />
        <NumberField id={`${config.business}-hands`} label="Hands off after an agent" value={config.handsOffMinutes} limits={CONFIG_LIMITS.handsOffMinutes} suffix="min" onCommit={(v) => void onSave({ handsOffMinutes: v })} />
      </fieldset>

      <AlertDialog open={confirmLive} onOpenChange={setConfirmLive}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Go live on {config.business}?</AlertDialogTitle>
            <AlertDialogDescription>
              The AI will send replies to {name} customers by itself on {AGENT_CHANNELS.filter((c) => config.channels[c]).map((c) => CHANNEL_LABELS[c]).join(', ') || 'no channel'}{config.maxPerHour === UNLIMITED ? ', with no hourly limit' : `, up to ${config.maxPerHour} an hour`}.
              {config.orders ? ' It will also create orders when a confirmation is complete.' : ' Orders stay with the team until you switch "Create orders" on.'}
              {' '}Anything it is not sure of is held with the reason, and &quot;Stop everything&quot; turns it all off at once.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not yet</AlertDialogCancel>
            <AlertDialogAction onClick={() => void onSave({ mode: 'live' })} className="bg-emerald-600 text-white hover:bg-emerald-600/90">Go live</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

export function Controls({ configs, controls, now, onSave, onResume }: {
  configs: Record<BusinessCode, AgentConfig> | null
  controls: ThreadControl[]
  now: number
  onSave: (business: BusinessCode, patch: ConfigPatch) => Promise<void>
  onResume: (threadKey: string) => Promise<void>
}) {
  return (
    <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start" aria-label="Controls">
      {configs ? AI_AGENT_BUSINESSES.map((b) => (
        <BusinessCard key={b.code} config={configs[b.code]} name={b.name} onSave={(patch) => onSave(b.code, patch)} />
      )) : (
        <>
          <div className="h-[380px] animate-pulse rounded-lg border border-border bg-card" />
          <div className="h-[380px] animate-pulse rounded-lg border border-border bg-card" />
        </>
      )}

      <div className="rounded-lg border border-border bg-card p-4">
        <h3 className="text-sm font-semibold text-foreground">Left to the team</h3>
        <p className="mt-1 text-xs text-muted-foreground text-pretty">Customers the AI does not touch: a decision marked wrong, or a thread an agent paused from the inbox.</p>
        {controls.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">None right now.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border/60">
            {controls.slice(0, 20).map((c) => (
              <li key={c.threadKey} className="flex items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="truncate text-xs text-foreground" title={c.threadKey}>{c.note ?? c.threadKey}</p>
                  <p className="text-[11px] text-muted-foreground">{c.pausedByName ? `${c.pausedByName} · ` : ''}{timeAgo(c.pausedAt, now)}</p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => void onResume(c.threadKey)} aria-label="Let the AI resume on this thread"><Undo2 className="h-3.5 w-3.5" aria-hidden="true" />Resume</Button>
              </li>
            ))}
            {controls.length > 20 ? <li className="py-2 text-[11px] text-muted-foreground">and {controls.length - 20} more</li> : null}
          </ul>
        )}
      </div>
    </aside>
  )
}
