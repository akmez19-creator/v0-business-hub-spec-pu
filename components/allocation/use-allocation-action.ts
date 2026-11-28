'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import type { AllocationResult } from '@/lib/allocation-actions'

export interface ActionMessage {
  tone: 'ok' | 'error'
  text: string
}

/** Runs a server action, refreshes the page data, and keeps the last outcome for inline feedback. */
export function useAllocationAction() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [message, setMessage] = useState<ActionMessage | null>(null)

  const run = (action: () => Promise<AllocationResult>, describe: (moved: number) => string) => {
    setMessage(null)
    startTransition(async () => {
      const result = await action()
      if (result.ok) {
        setMessage({ tone: 'ok', text: describe(result.moved) })
        router.refresh()
      } else {
        setMessage({ tone: 'error', text: result.error })
      }
    })
  }

  return { run, pending, message, clearMessage: () => setMessage(null) }
}

export const ordersWord = (n: number) => `${n} order${n === 1 ? '' : 's'}`
