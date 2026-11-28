'use client'

import { useState } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SPEC_TOPIC_LABEL, type SpecGap, type SpecSuggestion } from '@/lib/inbox/product-facts'

type FactsResponse = { success?: boolean; error?: string; facts?: string[]; cached?: boolean; fact?: string; suggestions?: SpecSuggestion[]; sources?: string[] }

/**
 * Shown under the AI draft when the customer asked for a specification that
 * nothing on file answers. The draft already says the team will check; this
 * is how the agent puts the answer on file once so every next customer gets
 * it in the draft: ask the AI what the product's own name, ad text and photo
 * say (suggestions to save or ignore - a photo can suggest a material, never
 * a size), read the supplier's 1688 listing, or type what they know. Either
 * way the reply is redrafted straight after a save.
 */
export function SpecGapActions({ gap, onResolved }: { gap: SpecGap; onResolved: () => void }) {
  const [fact, setFact] = useState('')
  const [busy, setBusy] = useState<'lookup' | 'save' | 'suggest' | number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<SpecSuggestion[] | null>(null)
  const [sources, setSources] = useState<string[]>([])
  const [saved, setSaved] = useState<Set<number>>(new Set())

  const post = async (payload: Record<string, string>) => {
    const res = await fetch('/api/inbox/product-facts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: gap.productId, ...payload }) })
    const json = (await res.json().catch(() => null)) as FactsResponse | null
    if (!res.ok || !json?.success) throw new Error(json?.error || 'Could not update the product facts. Retry.')
    return json
  }

  const lookup = async () => {
    setBusy('lookup')
    setError(null)
    try {
      const json = await post({ action: 'lookup' })
      setDone(`${json.facts?.length ?? 0} attributes saved from the supplier listing. Redrafting…`)
      onResolved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Lookup failed')
    } finally {
      setBusy(null)
    }
  }

  const suggest = async () => {
    setBusy('suggest')
    setError(null)
    try {
      const json = await post({ action: 'suggest' })
      setSuggestions(json.suggestions ?? [])
      setSources(json.sources ?? [])
      setSaved(new Set())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the product')
    } finally {
      setBusy(null)
    }
  }

  const save = async (text: string, ref?: string, index?: number) => {
    if (!text.trim()) return
    setBusy(index ?? 'save')
    setError(null)
    try {
      const json = await post({ action: 'save', fact: text, ...(ref ? { ref } : {}) })
      setDone(`Saved on ${gap.productName}: "${json.fact}". Redrafting…`)
      if (index !== undefined) setSaved((prev) => new Set(prev).add(index))
      else setFact('')
      onResolved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setBusy(null)
    }
  }

  const topic = SPEC_TOPIC_LABEL[gap.topic]
  const topicFirst = suggestions ? [...suggestions].sort((a, b) => Number(b.topic === gap.topic) - Number(a.topic === gap.topic)) : null
  return (
    <div role="status" className="flex flex-col gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-xs">
      <p>
        Asks the {topic} of <span className="font-medium">{gap.productName}</span> — nothing on file, so the draft says the team will check. Put the answer on file once and every next customer gets it in the draft.
      </p>
      {gap.unverified.length ? (
        <p className="text-amber-500">
          Unverified numbers earlier AI drafts already sent to customers: {gap.unverified.join(', ')}. Check the product before saving one.
        </p>
      ) : null}
      {done ? <p className="text-emerald-500">{done}</p> : null}
      {error ? <p className="text-amber-500">{error}</p> : null}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 text-xs" onClick={suggest} disabled={busy !== null} title="The AI reads this product's own name, our ad text, the supplier listing on file and the product photo, and proposes facts to save. A photo can suggest a material, never a size.">
          {busy === 'suggest' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
          Suggest from the product
        </Button>
        {gap.canLookup ? (
          <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 text-xs" onClick={lookup} disabled={busy !== null} title="Reads the size, material and other attributes from the supplier's 1688 listing we bought this product from. One lookup per product; the result is kept.">
            {busy === 'lookup' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
            Look up supplier listing
          </Button>
        ) : null}
        <form
          className="flex min-w-0 flex-1 items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            void save(fact)
          }}
        >
          <label htmlFor={`spec-fact-${gap.productId}`} className="sr-only">
            {topic} of {gap.productName}
          </label>
          <Input id={`spec-fact-${gap.productId}`} value={fact} onChange={(e) => setFact(e.target.value)} placeholder={gap.topic === 'size' ? 'e.g. Pastry mat 40 x 60 cm' : `e.g. the ${topic} as you would tell the customer`} className="h-8 text-xs" maxLength={300} disabled={busy !== null} />
          <Button type="submit" size="sm" className="h-8 shrink-0 text-xs" disabled={busy !== null || !fact.trim()}>
            {busy === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
            Save fact
          </Button>
        </form>
      </div>
      {topicFirst ? (
        <div className="flex flex-col gap-1.5 border-t border-amber-500/20 pt-2">
          <p className="text-muted-foreground">
            {topicFirst.length ? `Read from the product (${sources.join(', ')}). Save what you can vouch for; a photo reading is a likelihood, not a measurement.` : `Nothing beyond the name could be read from the product (${sources.join(', ')}). Type the ${topic} if you know it.`}
          </p>
          <ul className="flex flex-col gap-1">
            {topicFirst.map((s, i) => {
              const key = `${s.topic}:${s.fact}`
              const index = suggestions!.indexOf(s)
              const isSaved = saved.has(index)
              return (
                <li key={key} className="flex items-start gap-2 rounded border border-border/60 bg-background/60 px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className={s.topic === gap.topic ? 'font-medium' : ''}>{s.fact}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {s.basis === 'photo' ? <span className="text-amber-500">Seen on the photo — not verified</span> : <span>From our {s.basis}{s.quote ? `: “${s.quote}”` : ''}</span>}
                    </p>
                  </div>
                  <Button type="button" size="sm" variant={isSaved ? 'ghost' : 'secondary'} className="h-7 shrink-0 text-xs" onClick={() => void save(s.fact, `suggested:${s.basis}`, index)} disabled={busy !== null || isSaved}>
                    {busy === index ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                    {isSaved ? 'Saved' : 'Save'}
                  </Button>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </div>
  )
}
