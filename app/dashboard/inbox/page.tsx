import { headers } from 'next/headers'
import { canReviewMessenger } from '@/lib/messenger/review-access'
import { createClient } from '@/lib/supabase/server'
import { caseThread } from '@/lib/mega-ai/case'
import { canManageAi } from '@/lib/mega-ai/management'
import { loadDeliveryConversation } from '@/lib/inbox/delivery-conversation'
import { InboxWorkspace } from '@/components/inbox/inbox-workspace'
import { AutopilotLauncher } from '@/components/inbox/autopilot-launcher'
import { ReplyPromptLauncher } from '@/components/inbox/reply-prompt-launcher'
import { AiPulseStrip } from '@/components/inbox/ai-pulse-strip'
import Link from 'next/link'
import { Headset, PhoneCall } from 'lucide-react'

export const metadata = {
  title: 'Lead Desk | Made by Moris',
  description: 'Every Messenger, comment and WhatsApp lead. The AI answers, the team confirms what it holds and calls who went silent.',
}

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ delivery?: string | string[]; hold?: string | string[] }> }) {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  const { data: profile, error: profileError } = user ? await supabase.from('profiles').select('name, email, role, approved').eq('id', user.id).maybeSingle() : { data: null, error: null }
  const showAiManagement = !authError && !profileError && await canManageAi(user, profile)
  const viewer = user ? { id: user.id, name: profile?.name || profile?.email || user.email || 'Someone', canReviewMessenger: canReviewMessenger(profile, user.email) } : null
  const { delivery, hold } = await searchParams
  const holdThread = !delivery && showAiManagement && user && typeof hold==='string'
    ? await caseThread(user.id,hold).catch(()=>null) : null
  const deliveryConversation = typeof delivery === 'string'
    ? await loadDeliveryConversation(delivery, profile && user ? { ...profile, email: user.email } : null)
    : null
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? ''
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  const origin = host ? `${proto}://${host}` : ''
  return (
    <main className="flex flex-col">
      {/* One thin row plus the AI pulse: the conversation columns below are the work surface. */}
      <header className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2 pt-1 md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-sky-500/30 bg-sky-500/10 text-sky-300"><Headset className="h-4.5 w-4.5" aria-hidden="true" /></span>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold leading-tight">Lead Desk</h1>
            <p className="hidden truncate text-xs text-muted-foreground sm:block">
              Messenger, comments and WhatsApp across all your Pages. <span className="text-foreground/80">The AI answers</span> → <span className="text-foreground/80">you confirm what it holds</span> → <span className="text-foreground/80">you call who went silent</span>.
            </p>
          </div>
        </div>
        <div className="-mx-3 flex w-[calc(100%+1.5rem)] items-center gap-2 overflow-x-auto px-3 [scrollbar-width:none] sm:mx-0 sm:w-auto sm:flex-wrap sm:overflow-visible sm:px-0 [&>*]:shrink-0 [&::-webkit-scrollbar]:hidden">
          <Link href="/dashboard/inbox/confirmations" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-500 hover:bg-emerald-500/15">
            <PhoneCall className="h-3.5 w-3.5" aria-hidden="true" />Confirmation calls
          </Link>
          {showAiManagement && <><ReplyPromptLauncher /><AutopilotLauncher /></>}
        </div>
      </header>
      {showAiManagement && <AiPulseStrip />}
      {showAiManagement && hold && !holdThread && <p role="alert" className="px-4 text-sm">Couldn’t verify that hold. No conversation was selected from the link.</p>}
      <InboxWorkspace holdThread={holdThread} showAiManagement={showAiManagement} origin={origin} viewer={viewer} deliveryConversation={deliveryConversation} />
    </main>
  )
}
