'use client'

import { useRef, useState } from 'react'
import { Loader2, Send, Sparkles, X } from 'lucide-react'

export type MapAiPin = {
  id: string
  name: string
  locality: string | null
  status: string
  amount: number
  qty: number
  products: string | null
  notes: string | null
  address: string | null
  remark: string | null
  priority: string | null
  pin: string
  lat: number
  lng: number
  phone: boolean
  salesType: string | null
}

type Msg = { role: 'user' | 'assistant'; text: string }

const QUICK = [
  'Read me every note on my round',
  'Who must I call before going?',
  'Which clients have time limits today?',
  'Which pins are only the town, not the house?',
  'How much cash is left to collect?',
  'Which client should I do next from here?',
]

/**
 * The small red AI button on the left of the map, and its panel. Mapbox's
 * own AI agent (Strata) only runs inside the Mapbox console, so this is the
 * same idea on the round itself: ask in plain words, get answers from every
 * client's notes, address, remark, pin and status.
 */
export function MapAi({ pins, position }: { pins: MapAiPin[]; position: { lat: number; lng: number } | null }) {
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const withNotes = pins.filter((p) => p.notes || p.address || p.remark).length

  const ask = async (question: string) => {
    const q = question.trim()
    if (!q || busy) return
    const history = msgs
    setMsgs([...history, { role: 'user', text: q }])
    setInput('')
    setBusy(true)
    try {
      const res = await fetch('/api/delivery-map/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q, pins, position, history }),
      })
      const json = (await res.json().catch(() => ({}))) as { answer?: string; error?: string }
      setMsgs((m) => [...m, { role: 'assistant', text: json.answer || json.error || 'No answer.' }])
    } catch {
      setMsgs((m) => [...m, { role: 'assistant', text: 'No connection. Try again.' }])
    } finally {
      setBusy(false)
      requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' }))
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="absolute bottom-[13.5rem] left-3 z-20 flex h-11 w-11 items-center justify-center rounded-full bg-red-600 text-white shadow-[0_0_18px_rgba(220,38,38,0.6)] ring-2 ring-red-300/40 transition active:scale-95 md:bottom-[14.5rem]"
        aria-label="Ask the map AI about this round"
        title="Ask the AI about your round"
      >
        <Sparkles className="h-5 w-5" aria-hidden="true" />
      </button>

      {open && (
        <div className="absolute inset-0 z-[70] flex flex-col justify-end bg-black/50" onClick={() => !busy && setOpen(false)}>
          <div
            role="dialog"
            aria-label="Map AI"
            className="flex max-h-[85%] flex-col overflow-hidden rounded-t-3xl border-t border-red-400/30 bg-zinc-950 text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-red-600">
                <Sparkles className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold">Map AI</p>
                <p className="text-[11px] text-white/50">Reads your {pins.length} clients · {withNotes} with notes or address details</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-2 hover:bg-white/10" aria-label="Close">
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
              {msgs.length === 0 && (
                <div className="flex flex-wrap gap-2">
                  {QUICK.map((q) => (
                    <button key={q} type="button" onClick={() => void ask(q)} className="rounded-full border border-red-400/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-100 hover:bg-red-500/20">
                      {q}
                    </button>
                  ))}
                </div>
              )}
              {msgs.map((m, i) => (
                <div key={i} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
                  <p className={`max-w-[88%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm leading-relaxed ${m.role === 'user' ? 'bg-red-600 text-white' : 'bg-white/10 text-white/90'}`}>{m.text}</p>
                </div>
              ))}
              {busy && (
                <p className="flex items-center gap-2 text-xs text-white/50"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Reading the round…</p>
              )}
            </div>

            <form
              className="flex items-center gap-2 border-t border-white/10 p-3"
              onSubmit={(e) => { e.preventDefault(); void ask(input) }}
            >
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault()
                }}
                placeholder="Ask about your clients, notes, money…"
                aria-label="Question for the map AI"
                className="h-11 min-w-0 flex-1 rounded-xl border border-white/15 bg-white/5 px-3 text-sm outline-none placeholder:text-white/35 focus:border-red-400/60"
              />
              <button type="submit" disabled={busy || !input.trim()} className="flex h-11 w-11 items-center justify-center rounded-xl bg-red-600 disabled:opacity-40" aria-label="Send">
                <Send className="h-4 w-4" aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  )
}
