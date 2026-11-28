'use client'

import { useTransition } from 'react'
import useSWR from 'swr'
import { ArrowLeftRight } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { switchToLinkedAccount, type LinkedAccount } from '@/lib/account-switch-actions'
import { toast } from 'sonner'

const fetcher = (url: string) => fetch(url).then((r) => (r.ok ? r.json() : { linked: null }))

/**
 * The twin login, if this person has one. Shared by the desktop menu and the
 * contractor sheet. `scope` is the signed-in account (id or email): the switch
 * redirects client-side, so without it SWR would keep serving the previous
 * login's answer and offer "Switch to Contractor" to the contractor.
 */
export function useLinkedAccount(scope: string) {
  const { data } = useSWR<{ linked: LinkedAccount | null }>(`/api/account/linked?for=${encodeURIComponent(scope)}`, fetcher, { revalidateOnFocus: false, dedupingInterval: 60_000 })
  const [pending, startTransition] = useTransition()
  const linked = data?.linked ?? null
  const label = linked ? `Switch to ${linked.roleLabel}` : ''
  const run = () =>
    startTransition(async () => {
      const result = await switchToLinkedAccount()
      if (result && 'error' in result) toast.error(result.error)
    })
  return { linked, label, pending, run }
}

/** Entry for the desktop account dropdown (DashboardWorkspace). */
export function SwitchAccountMenuItem({ scope }: { scope: string }) {
  const { linked, label, pending, run } = useLinkedAccount(scope)
  if (!linked) return null
  return (
    <>
      <DropdownMenuItem onSelect={(event) => { event.preventDefault(); run() }} disabled={pending}>
        <ArrowLeftRight aria-hidden="true" />
        <span className="flex flex-col">
          <span>{pending ? 'Switching…' : label}</span>
          <span className="text-xs text-muted-foreground">{linked.email}</span>
        </span>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  )
}

/** Button for the contractor / rider mobile profile sheet. */
export function SwitchAccountButton({ scope }: { scope: string }) {
  const { linked, label, pending, run } = useLinkedAccount(scope)
  if (!linked) return null
  return (
    <button
      type="button"
      onClick={run}
      disabled={pending}
      className="flex items-center gap-3 w-full p-3 rounded-xl bg-primary/10 hover:bg-primary/20 text-primary transition-colors disabled:opacity-60"
    >
      <ArrowLeftRight className="w-5 h-5" />
      <span className="flex flex-col items-start text-left">
        <span className="text-sm">{pending ? 'Switching…' : label}</span>
        <span className="text-xs text-muted-foreground">{linked.email}</span>
      </span>
    </button>
  )
}
