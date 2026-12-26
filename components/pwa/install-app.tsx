'use client'

import { useEffect, useState } from 'react'
import { Download, Share, SquarePlus, X } from 'lucide-react'

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

const DISMISS_KEY = 'akmez-install-dismissed-at'
const DISMISS_DAYS = 7

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
}

function isIosSafari() {
  const ua = navigator.userAgent
  const ios = /iphone|ipad|ipod/i.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1)
  return ios && !/crios|fxios|edgios/i.test(ua)
}

function recentlyDismissed() {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0)
    return at > 0 && Date.now() - at < DISMISS_DAYS * 86400000
  } catch {
    // Restricted Safari views can throw even when accessing window.localStorage.
    return true
  }
}

/** Registers the service worker and offers "Install app": Chrome / Android via its install prompt, iPhone with the Share steps. */
export function InstallApp() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null)
  const [ios, setIos] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (window.self !== window.top) return
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {})
    if (isStandalone()) return

    const onPrompt = (e: Event) => {
      e.preventDefault()
      setPrompt(e as InstallPrompt)
      if (!recentlyDismissed()) setOpen(true)
    }
    const onInstalled = () => { setPrompt(null); setOpen(false) }
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)

    if (isIosSafari() && !recentlyDismissed()) { setIos(true); setOpen(true) }

    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  if (!open || (!prompt && !ios)) return null

  const dismiss = () => {
    setOpen(false)
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())) } catch { /* This tab only. */ }
  }
  const install = async () => {
    if (!prompt) return
    await prompt.prompt()
    const { outcome } = await prompt.userChoice
    setPrompt(null)
    if (outcome === 'accepted') setOpen(false)
    else dismiss()
  }

  return (
    <div role="dialog" aria-labelledby="install-app-title" className="fixed inset-x-3 top-[calc(0.75rem+env(safe-area-inset-top))] z-[60] mx-auto max-w-md rounded-2xl border border-border bg-card p-3 text-card-foreground shadow-2xl">
      <div className="flex items-start gap-3">
        <img src="/icons/app-192.png" alt="" className="size-12 shrink-0 rounded-xl" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p id="install-app-title" className="text-sm font-semibold">Install the Made by Moris app</p>
          {ios ? (
            <p className="text-xs leading-relaxed text-muted-foreground text-pretty">
              Tap <Share className="inline size-3.5 align-text-bottom" aria-label="Share" /> Share at the bottom of Safari, then
              {' '}<SquarePlus className="inline size-3.5 align-text-bottom" aria-hidden="true" /> <span className="font-medium text-foreground">Add to Home Screen</span>.
            </p>
          ) : (
            <p className="text-xs leading-relaxed text-muted-foreground text-pretty">Opens full screen from your home screen, like a normal app.</p>
          )}
          {!ios && (
            <button
              type="button"
              onClick={install}
              className="mt-1 inline-flex w-fit items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
            >
              <Download className="size-3.5" aria-hidden="true" /> Install app
            </button>
          )}
        </div>
        <button type="button" onClick={dismiss} aria-label="Not now" className="rounded-md p-1 text-muted-foreground hover:text-foreground">
          <X className="size-4" />
        </button>
      </div>
    </div>
  )
}
