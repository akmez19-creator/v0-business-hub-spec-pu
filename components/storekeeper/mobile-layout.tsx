'use client'


import React, { useState, useEffect, useRef } from 'react'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from '@/components/ui/dialog'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'
import {
  LayoutDashboard,
  Banknote,
  Package,
  History,
  Settings,
  LogOut,
  User,
  Maximize,
  Minimize,
  Menu,
  Calculator,
  RotateCcw,
  Sparkles,
  Loader2,
  Truck,
  UserCheck,
  UserRoundPlus,
  Clock,
  Wallet,
  CreditCard,
  Wine,
  ClipboardList,
  HandCoins,
  Tv,
  PhoneCall,
  AlertTriangle,
  ClipboardCheck,
} from 'lucide-react'
import Image from 'next/image'
import { createClient } from '@/lib/supabase/client'
import { signOut } from '@/lib/auth-actions'
import { NotificationBell } from '@/components/ui/notification-panel'

const root = '/dashboard/storekeeper'
type StoreLink = { href: string; label: string; icon: typeof Truck }
const page = (path: string, label: string, icon: typeof Truck): StoreLink => ({ href: root + path, label, icon })
const primary = [
  page('', 'Home', LayoutDashboard), page('/stock-out', 'Stock out', Truck),
  page('/stock-in', 'Returns', Package), page('/cash-collection', 'Cash', Banknote),
]
const groups = [
  { title: 'Prepare and dispatch', pages: [
    page('/open-orders', 'Calls', PhoneCall), page('/assign-day', 'Assign riders', UserCheck),
    page('/time-windows', 'Time slots', Clock), page('/opening-stock', 'Opening stock', ClipboardList),
    primary[1], { href: '/dashboard/deliveries/tv', label: 'Operations TV', icon: Tv },
  ] },
  { title: 'Close the round', pages: [
    page('/round', 'Rounds', ClipboardCheck), primary[2], primary[3], page('/juice-collection', 'Juice', Wine),
    page('/shortages', 'Shortages', AlertTriangle), page('/differences', 'Differences', RotateCcw),
  ] },
  { title: 'Stock and accounts', pages: [
    page('/stock-count', 'Stock count', ClipboardList), page('/daily-summary', 'Daily log', Calculator),
    page('/balance', 'Balance', Wallet), page('/payments', 'Payments', CreditCard),
    page('/rider-pay', 'Rider pay', HandCoins), page('/history', 'History', History), primary[0],
  ] },
  { title: 'Team', pages: [page('/recruitment', 'Recruitment', UserRoundPlus)] },
]

interface StorekeeperLayoutProps {
  children: React.ReactNode
  profile: {
    id: string
    name?: string
    email: string
    avatarUrl?: string | null
  }
}

export function StorekeeperMobileLayout({
  children,
  profile,
}: StorekeeperLayoutProps) {
  const pathname = usePathname()
  const [menuOpen, setMenuOpen] = useState(false)
  const main = useRef<HTMLElement>(null)
  const [showProfileMenu, setShowProfileMenu] = useState(false)
  useEffect(() => {
    setMenuOpen(false)
    setShowProfileMenu(false)
    main.current?.scrollTo(0, 0)
  }, [pathname])
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [avatarUrl, setAvatarUrl] = useState<string | null>(profile.avatarUrl || null)
  const [generatingAvatar, setGeneratingAvatar] = useState(false)

  const generateAvatar = async () => {
    setGeneratingAvatar(true)
    try {
      const res = await fetch('/api/generate-avatar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: profile.name || 'Store Keeper', style: 'professional' })
      })
      const data = await res.json()
      if (data.url) {
        setAvatarUrl(data.url)
        // Save to profile
        const supabase = createClient()
        await supabase.from('profiles').update({ avatar_url: data.url }).eq('id', profile.id)
      } else if (data.error) {
        console.error('Avatar generation failed:', data.error)
      }
    } catch (e) {
      console.error('Failed to generate avatar:', e)
    }
    setGeneratingAvatar(false)
  }

  const toggleFullscreen = async () => {
    const elem = document.documentElement as any
    if (!isFullscreen) {
      // Try different fullscreen APIs for cross-browser/mobile support
      try {
        if (elem.requestFullscreen) {
          await elem.requestFullscreen()
        } else if (elem.webkitRequestFullscreen) {
          await elem.webkitRequestFullscreen() // Safari/iOS
        } else if (elem.msRequestFullscreen) {
          await elem.msRequestFullscreen() // IE/Edge
        }
      } catch (e) {
        setIsFullscreen(false)
      }
    } else {
      setIsFullscreen(false)
      const doc = document as any
      try {
        if (doc.exitFullscreen) {
          await doc.exitFullscreen()
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen()
        } else if (doc.msExitFullscreen) {
          await doc.msExitFullscreen()
        }
      } catch (e) {
        console.log('[v0] Exit fullscreen error')
      }
    }
  }

  useEffect(() => {
    const doc = document as any
    const onFsChange = () => {
      const fsElement = doc.fullscreenElement || doc.webkitFullscreenElement || doc.msFullscreenElement
      setIsFullscreen(!!fsElement)
    }
    onFsChange()
    document.addEventListener('fullscreenchange', onFsChange)
    document.addEventListener('webkitfullscreenchange', onFsChange)
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange)
      document.removeEventListener('webkitfullscreenchange', onFsChange)
    }
  }, [])


  const active = (href: string) => pathname === href || (href !== root && pathname.startsWith(href + '/'))
  const current = groups.flatMap(group => group.pages).find(page => active(page.href))
  const navLink = ({ href, label, icon: Icon }: StoreLink) => (
    <Link key={href} href={href} prefetch={false} aria-current={active(href) ? 'page' : undefined}
      onClick={() => setMenuOpen(false)}
      className={cn('flex min-h-11 items-center justify-center gap-1 rounded-xl px-1 text-xs font-medium transition-colors md:gap-2 md:px-3 md:text-sm',
        active(href) ? 'bg-[#a7edd1] text-[#11382e]' : 'text-[#c4d7db] hover:bg-[#243c45]')}>
      <Icon size={18} aria-hidden="true" />{label}
    </Link>
  )

  return (
    <div className="flex h-dvh flex-col bg-[#0c161c] text-foreground print:block print:h-auto" data-store-workspace>
      <header className="shrink-0 border-b border-[#29424b] bg-[#112229] pt-[env(safe-area-inset-top)] print:hidden">
        <div className="mx-auto flex max-w-[1500px] items-center gap-2 px-3 py-2 md:px-6">
          <Link href={root} prefetch={false} className="mr-auto flex min-w-0 items-center gap-2">
            <img src="/brand/mark.svg" alt="Made by Moris" width="36" height="36" />
            <div className="min-w-0"><strong className="block truncate text-sm">Store operations</strong>
              <span className="block truncate text-xs text-[#a9c5cc]">{current?.label ?? 'Contractor settlement'}</span>
            </div>
          </Link>
          <Link href="/dashboard/deliveries/tv" prefetch={false} aria-label="Open Operations TV" className="flex min-h-11 shrink-0 items-center gap-2 rounded-xl bg-[#a7edd1] px-3 text-sm font-semibold text-[#11382e]">
            <Tv size={18} aria-hidden="true" /><span className="hidden sm:inline">Operations</span> TV
          </Link>
          <button type="button" className="hidden size-11 items-center justify-center rounded-xl hover:bg-white/10 sm:flex" onClick={toggleFullscreen} aria-label={isFullscreen ? 'Leave full screen' : 'Full screen'}>
            {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
          </button>
          <NotificationBell className="rounded-xl hover:bg-white/10" />
          <Dialog open={showProfileMenu} onOpenChange={setShowProfileMenu}>
            <DialogTrigger asChild><button type="button" aria-label="Storekeeper account" className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#243c45]">
              {avatarUrl ? <Image src={avatarUrl} alt="" width={36} height={36} className="size-9 rounded-xl object-cover" /> : <User size={20} />}
            </button></DialogTrigger>
            <DialogContent className="max-h-[90dvh] overflow-y-auto">
              <DialogTitle>Account</DialogTitle><DialogDescription className="sr-only">Profile and sign out</DialogDescription>
                <div className="flex items-center gap-3 mb-5">
                  <div className="relative shrink-0">
                    {avatarUrl ? (
                      <Image src={avatarUrl} alt={profile.name || 'Avatar'} width={48} height={48} className="w-12 h-12 rounded-xl object-cover" />
                    ) : (
                      <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-orange-500 to-amber-600 flex items-center justify-center text-white font-bold text-lg">
                        {profile.name?.charAt(0) || 'S'}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={generateAvatar}
                      disabled={generatingAvatar}
                      className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-accent flex items-center justify-center text-white hover:bg-accent/80 transition-colors disabled:opacity-50"
                      title="Generate AI Avatar"
                    >
                      {generatingAvatar ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                    </button>
                  </div>
                  <div className="min-w-0">
                    <p className="font-semibold text-foreground text-sm truncate">{profile.name || 'Store Keeper'}</p>
                    <p className="text-xs text-muted-foreground truncate">{profile.email}</p>
                  </div>
                </div>

                <div className="space-y-2">
                  <Link
                    href="/dashboard/storekeeper/settings"
                    onClick={() => setShowProfileMenu(false)}
                    className="flex items-center gap-3 w-full p-3 rounded-xl hover:bg-muted transition-colors"
                  >
                    <Settings className="w-5 h-5 text-muted-foreground" />
                    <span className="text-sm">Settings</span>
                  </Link>
                  <form data-account-sign-out action={signOut} className="w-full">
                    <button
                      type="submit"
                      className="flex items-center gap-3 w-full p-3 rounded-xl bg-destructive/10 hover:bg-destructive/20 text-destructive transition-colors"
                    >
                      <LogOut className="w-5 h-5" />
                      <span className="text-sm">Sign Out</span>
                    </button>
                  </form>
                </div>

            </DialogContent>
          </Dialog>
        </div>
      </header>
      <nav aria-label="Store navigation" className="order-last grid shrink-0 grid-cols-5 gap-1 border-t border-[#29424b] bg-[#112229] px-2 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom))] max-md:[&>a]:flex-col md:order-none md:flex md:justify-center md:gap-3 md:border-t-0 md:border-b md:py-1.5 print:hidden">
        {primary.map(navLink)}
        <Dialog open={menuOpen} onOpenChange={setMenuOpen}>
          <DialogTrigger asChild>
            <button className={cn('flex min-h-11 flex-col items-center justify-center gap-1 rounded-xl text-xs font-medium md:flex-row md:gap-2 md:px-4 md:text-sm', !primary.some(item => active(item.href)) && 'bg-[#274b49] text-[#adf4da]')}><Menu size={18} />Menu</button>
          </DialogTrigger>
          <DialogContent className="max-h-[90dvh] gap-4 overflow-y-auto border-[#334e58] bg-[#112229] p-4 sm:max-w-2xl">
            <DialogTitle>Store menu</DialogTitle>
            <DialogDescription className="sr-only">Choose a store task</DialogDescription>
            {groups.map(group => <section key={group.title}>
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-[#a7edd1]">{group.title}</h3>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 [&>a]:justify-start [&>a]:bg-white/5 [&>a]:px-2 [&>a[aria-current]]:bg-[#a7edd1]">{group.pages.map(navLink)}</div>
            </section>)}
          </DialogContent>
        </Dialog>
      </nav>
      <main ref={main} className="min-h-0 flex-1 overflow-y-auto overscroll-contain print:overflow-visible">
        <div className="mx-auto max-w-[1440px] px-1 py-4 md:px-6">{children}</div>
      </main>
    </div>
  )
}
