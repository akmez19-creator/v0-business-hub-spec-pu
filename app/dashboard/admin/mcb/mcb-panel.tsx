'use client'

import { useEffect, useState } from 'react'
import { ArrowUpRight, Check, Copy, CreditCard, Landmark, ShieldCheck, X } from 'lucide-react'
import { mcbAmount } from './amount'
import { CardOverview } from './card-overview'

export function McbPanel() {
  const [input, setInput] = useState('')
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'manual' | 'rejected'>('idle')
  const amount = mcbAmount(input)
  const invalid = copyState === 'rejected' || (!!input.trim() && !amount)
  const busy = copyState === 'copying'

  function dismissReceipt() {
    setCopyState(state => state === 'copied' || state === 'manual' ? 'idle' : state)
  }

  useEffect(() => {
    window.addEventListener('blur', dismissReceipt)
    return () => window.removeEventListener('blur', dismissReceipt)
  }, [])

  function edit(value: string) {
    if (/[^\d., \u00a0\u202f]/.test(value) || value.replace(/\D/g, '').length > 14 || value.length > 24) {
      setInput('')
      setCopyState('rejected')
      return
    }
    setInput(value)
    setCopyState('idle')
  }

  async function copyAmount() {
    if (!amount || busy) return
    setCopyState('copying')
    try {
      await navigator.clipboard.writeText(amount)
      setCopyState('copied')
    } catch {
      setCopyState('manual')
    }
  }

  return (
    <section aria-labelledby="mcb-heading" className="mx-auto max-w-3xl text-[#213c32]">
      <h1 id="mcb-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">MCB Internet Banking</h1>
      <p className="mt-2 text-sm leading-6 text-[#53675c]">Sign in at MCB, then bring your card figures back to this tab.</p>

      <div className="mt-6 overflow-hidden rounded-2xl border border-[#dce5dc] bg-white shadow-sm">
        <div className="flex flex-col gap-5 bg-[#184c3b] p-5 text-white sm:flex-row sm:items-center sm:justify-between sm:p-7">
          <div className="flex items-center gap-4">
            <Landmark className="size-8 shrink-0 text-[#b9ebd4]" aria-hidden="true" />
            <div>
              <h2 className="font-semibold">Mauritius Commercial Bank</h2>
              <p className="mt-1 text-sm text-[#d5e9df]">Internet Banking → Login → Register and/or Login to Internet Banking Pro</p>
            </div>
          </div>
          <a href="https://mcb.mu/" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
            aria-label="Open mcb.mu in a new tab"
            className="inline-flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-xl bg-white px-5 text-sm font-semibold text-[#184c3b] hover:bg-[#e5f7ed] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white">
            Open mcb.mu <ArrowUpRight className="size-5" aria-hidden="true" />
          </a>
        </div>

        <CardOverview onImport={dismissReceipt} />

        <div className="border-t border-[#dce5dc] p-5 sm:p-7">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <CreditCard className="size-5 text-[#36745a]" aria-hidden="true" /> Prepare an amount
          </h2>
          <p className="mt-2 text-sm leading-6 text-[#53675c]">For a card repayment or prepaid top-up, copy the amount here. Paste it into MCB and check the card, currency and amount before approving.</p>
          <label htmlFor="mcb-amount" className="mt-5 block text-sm font-medium">Amount in Mauritian rupees (MUR)</label>
          <div className="mt-2 flex flex-col gap-3 sm:flex-row">
            <div className="flex min-w-0 flex-1 items-center rounded-xl border border-[#b9ccbf] bg-white px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#277858]">
              <span aria-hidden="true" className="pr-3 text-base text-[#53675c]">Rs</span>
              <input id="mcb-amount" type="text" inputMode="decimal" autoComplete="off" spellCheck={false}
                value={input} readOnly={busy} onChange={event => edit(event.target.value)}
                onDrop={event => event.preventDefault()}
                onPaste={event => {
                  if (!mcbAmount(event.clipboardData.getData('text/plain'))) {
                    event.preventDefault()
                    setInput('')
                    setCopyState('rejected')
                  }
                }}
                aria-invalid={invalid} aria-describedby="mcb-feedback" placeholder="0.00"
                className="h-13 min-w-0 flex-1 bg-transparent text-xl font-medium tabular-nums outline-none placeholder:text-[#809187]" />
              {input && <button type="button" disabled={busy} aria-label="Clear amount" onClick={() => edit('')}
                className="flex size-11 shrink-0 items-center justify-center rounded-lg text-[#53675c] hover:bg-[#eef4ec]">
                <X className="size-4" aria-hidden="true" />
              </button>}
            </div>
            <button type="button" disabled={!amount || busy} onClick={copyAmount}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-[#216649] px-5 text-sm font-semibold text-white hover:bg-[#174d37] disabled:cursor-not-allowed disabled:bg-[#e4ebe4] disabled:text-[#52685b]">
              {copyState === 'copied' ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
              {busy ? 'Copying…' : 'Copy amount'}
            </button>
          </div>
          <div role="status" id="mcb-feedback" className="mt-2 min-h-5 text-sm tabular-nums">
            {invalid ? <span className="text-[#a13423]">Enter a positive amount with up to 12 digits and two decimal places, like 1250.50.</span>
              : copyState === 'manual' ? <span className="text-[#835116]">Copying was blocked. Select and copy this amount manually. <strong className="select-all">{amount}</strong></span>
              : copyState === 'copied' ? <span className="font-medium text-[#216649]">Copied {amount} to your clipboard. No payment has been sent.</span>
              : amount ? <span className="text-[#53675c]">Ready to copy {amount}</span> : null}
          </div>
        </div>
      </div>
      <div className="mt-5 flex items-start gap-3 text-sm leading-6 text-[#53675c]">
        <ShieldCheck className="mt-0.5 size-5 shrink-0 text-[#36745a]" aria-hidden="true" />
        <p>Sign in and approve payments only at MCB. MadeByMoris processes your selected figures in this tab without uploading or saving them.</p>
      </div>
    </section>
  )
}
