'use client'

import { useEffect, useRef, useState } from 'react'
import { ClipboardPaste, Eye, EyeOff, FileUp, Gauge, ShieldCheck, Trash2 } from 'lucide-react'
import { parseCardSummary, type CardSummary } from './card-summary'

type Snapshot = { card: CardSummary; imported: number }

const fiveMinutes = 5 * 60 * 1000
const invalidRow = 'Couldn’t read one card. Copy only the currency, credit limit, utilised amount and available to spend, in that order.'
const actionStyle = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[#c9d8cf] px-3 text-sm font-medium hover:bg-[#f2f7f3] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#277858]'
const money = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

function Figures({ card }: { card: CardSummary }) {
  const over = card.available < 0
  const currency = card.currency === 'MUR' ? 'Rs' : card.currency
  const format = (cents: number) => currency + ' ' + money.format(cents / 100)
  return (
    <div className="mt-3 break-words rounded-xl border border-[#dce5dc] bg-[#f5f8f4] p-4 tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-1 text-sm text-[#53675c]">
        <span>Available to spend</span>
        <span>{card.last4 && <>•••• {card.last4} · </>}{card.currency}</span>
      </div>
      <p className={'mt-1 text-2xl font-semibold tracking-tight sm:text-3xl ' + (over ? 'text-[#a13423]' : 'text-[#184c3b]')}>{format(card.available)}</p>
      {over && <p className="mt-1 text-sm font-medium text-[#a13423]">Available credit is negative. Check your card at MCB before spending.</p>}
      <dl className="mt-4 grid gap-3 border-t border-[#dce5dc] pt-3 text-sm sm:grid-cols-2">
        <div><dt className="text-[#53675c]">Credit limit</dt><dd className="mt-0.5 font-semibold">{format(card.limit)}</dd></div>
        <div><dt className="text-[#53675c]">Amount used</dt><dd className="mt-0.5 font-semibold">{format(card.used)}</dd></div>
      </dl>
    </div>
  )
}

export function CardOverview({ onImport }: { onImport: () => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [hidden, setHidden] = useState(false)
  const [manual, setManual] = useState(false)
  const [notice, setNotice] = useState('')
  const [reading, setReading] = useState(false)
  const request = useRef(0)
  const filePicker = useRef<HTMLInputElement>(null)

  function clear() {
    request.current++
    setSnapshot(null)
    setReading(false)
    setManual(false)
    setNotice('')
  }

  useEffect(() => {
    const onHide = () => {
      if (document.hidden) setHidden(true)
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', clear)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', clear)
      request.current++
    }
  }, [])

  useEffect(() => {
    if (!snapshot) return
    const expires = snapshot.imported + fiveMinutes
    const checkExpiry = () => {
      if (Date.now() >= expires) clear()
    }
    const timer = window.setTimeout(clear, Math.max(0, expires - Date.now()))
    document.addEventListener('visibilitychange', checkExpiry)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', checkExpiry)
    }
  }, [snapshot])

  // Read only on a deliberate user gesture. Never put the source row or
  // filename in React state, form values, URLs, logs or browser storage.
  async function readRow(getText: () => Promise<string>, failure: string) {
    const id = ++request.current
    onImport()
    setReading(true)
    setSnapshot(null)
    setNotice('')
    try {
      const card = parseCardSummary(await getText())
      if (id !== request.current) return
      if (!card) {
        setNotice(invalidRow)
        setManual(true)
        return
      }
      setHidden(document.hidden)
      setManual(false)
      setSnapshot({ card, imported: Date.now() })
    } catch {
      if (id === request.current) {
        setNotice(failure)
        setManual(true)
      }
    } finally {
      if (id === request.current) setReading(false)
    }
  }

  function importClipboard() {
    void readRow(() => navigator.clipboard.readText(), 'Clipboard access is unavailable. Paste the selected row below.')
  }

  function importFile(file: File) {
    if (file.size > 32 * 1024 || !/\.(csv|tsv|txt)$/i.test(file.name)) {
      clear()
      setNotice('Choose a single-row CSV, TSV or text file up to 32 KB.')
      return
    }
    void readRow(() => file.text(), 'Couldn’t open this file. Paste the selected row below.')
  }

  return (
    <div className="p-5 sm:p-7">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Gauge className="size-5 text-[#36745a]" aria-hidden="true" /> Card overview
      </h2>
      <p className="mt-2 text-sm leading-6 text-[#53675c]">
        In MCB Pro, open <strong>Cards → Cards overview</strong>. Copy one masked card row, or just the currency and three amounts from Credit limit through Available to spend.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={importClipboard} disabled={reading}
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[#216649] px-4 text-sm font-semibold text-white hover:bg-[#174d37] disabled:opacity-60">
          <ClipboardPaste className="size-4" aria-hidden="true" />{reading ? 'Reading…' : 'Import copied row'}
        </button>
        <button type="button" className={actionStyle} aria-expanded={manual} aria-controls="mcb-manual"
          onClick={() => { setManual(value => !value); setNotice('') }}>Paste manually</button>
        <button type="button" className={actionStyle} disabled={reading} onClick={() => filePicker.current?.click()}>
          <FileUp className="size-4" aria-hidden="true" /> Import file
        </button>
        <input hidden type="file" id="mcb-row-file" aria-label="One exported card row" ref={filePicker}
          accept=".csv,.tsv,.txt" onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) importFile(file)
          }} />
      </div>
      <div role="status" aria-live="polite" className="text-sm">
        {notice && <p className="mt-3 text-[#835116]">{notice}</p>}
        {snapshot && <p className="mt-4 text-[#53675c]">Imported at {new Date(snapshot.imported).toLocaleTimeString('en-GB', { timeZone: 'Indian/Mauritius' })} Mauritius time · Snapshot only</p>}
      </div>
      <div id="mcb-manual" hidden={!manual} className="mt-3">
        <label htmlFor="mcb-row-paste" className="text-sm font-medium">Paste one row here</label>
        <textarea id="mcb-row-paste" value="" onChange={() => {}} autoComplete="off" spellCheck={false}
          autoCapitalize="off" autoCorrect="off" rows={2} placeholder="MUR  75,000.00  2,500.50  72,499.50"
          className="mt-1 block w-full resize-none rounded-lg border border-[#b9ccbf] p-3 text-base"
          onDrop={event => event.preventDefault()}
          onPaste={event => {
            event.preventDefault()
            const text = event.clipboardData.getData('text/plain')
            void readRow(async () => text, invalidRow)
          }} />
        <p className="mt-1 text-xs leading-5 text-[#53675c]">Never paste a login, verification code or full card number.</p>
      </div>
      {snapshot && <>
        {!hidden && <Figures card={snapshot.card} />}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={actionStyle} onClick={() => setHidden(value => !value)}>
            {hidden ? <Eye className="size-4" aria-hidden="true" /> : <EyeOff className="size-4" aria-hidden="true" />}
            {hidden ? 'Show figures' : 'Hide figures'}
          </button>
          <button type="button" className={actionStyle} onClick={clear}>
            <Trash2 className="size-4" aria-hidden="true" /> Clear figures
          </button>
        </div>
      </>}
      <p className="mt-3 flex items-start gap-2 text-xs leading-5 text-[#53675c]">
        <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> Figures hide when you switch tabs and clear after five minutes. Import again for an updated balance.
      </p>
    </div>
  )
}
