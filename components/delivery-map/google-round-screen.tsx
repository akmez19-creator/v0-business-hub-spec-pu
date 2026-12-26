'use client'

import { Component, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { googleDeliveryStops } from '@/lib/google-delivery-stops'
import { googleSearchUrl } from './google-maps-client'
import { GoogleRound } from './google-round'

type Props = Omit<ComponentProps<typeof GoogleRound>, 'stops' | 'orderSource' | 'onRetry'> & {
  groups: Parameters<typeof googleDeliveryStops>[0]
  rows: Parameters<typeof googleDeliveryStops>[1]
  order: Parameters<typeof googleDeliveryStops>[2]
}

// Isolate both the round projection and Google SDK effects from the active editor.
class GoogleBoundary extends Component<{
  children: ReactNode
  onClose: () => void
  onRetry: () => void
  pinMode?: boolean
  locality?: string | null
}> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="fixed inset-0 z-[10000] grid place-content-center gap-4 bg-white p-6 text-center text-slate-900">
        <h2 role="alert" className="font-semibold">Google Maps couldn’t open here.</h2>
        <button className="rounded-xl bg-teal-800 p-3 font-semibold text-white" onClick={this.props.onClose}>
          {this.props.pinMode ? 'Back to pin' : 'Back to deliveries'}
        </button>
        <button className="p-2" onClick={this.props.onRetry}>Try again</button>
        <a className="p-2 underline" href={googleSearchUrl([this.props.locality, 'Mauritius'].filter(Boolean).join(', '))} target="_blank" rel="noopener noreferrer">Open Google Maps externally</a>
      </div>
    )
  }
}

function Round({ groups, rows, order, ...props }: Props & { onRetry: () => void }) {
  const stops = useMemo(() => googleDeliveryStops(groups, rows, order), [groups, rows, order])
  return <GoogleRound {...props} stops={stops} orderSource={order?.source} />
}

export function GoogleRoundScreen(props: Props) {
  const [attempt, setAttempt] = useState(0)
  const retry = () => setAttempt(value => value + 1)
  const locality = props.initialStopId ? props.rows.find(row => row.id === props.initialStopId)?.locality : null
  return (
    <GoogleBoundary key={attempt} pinMode={props.pinMode} onClose={props.onClose} onRetry={retry} locality={locality}>
      <Round {...props} onRetry={retry} />
    </GoogleBoundary>
  )
}

// An iOS home-screen app sends target=_blank into a separate Safari context.
// Open a full-screen dialog instead. The editor stays mounted and inert until Back.
export function GoogleRoundDialog(props: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (!el.open) {
      try { el.showModal() } catch { el.open = true }
    }
    return () => { if (el.open) el.close?.() }
  }, [])
  return (
    <dialog ref={ref} aria-label="Google Maps for this delivery" onCancel={event => { event.preventDefault(); props.onClose() }}
      className="fixed inset-0 z-[10000] m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-white p-0 backdrop:bg-black">
      <GoogleRoundScreen {...props} />
    </dialog>
  )
}
