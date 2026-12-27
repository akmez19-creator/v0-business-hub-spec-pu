import type { Desk } from '@/lib/recruitment/contract'

// A read must never replace an editor, overtake a save or roll back a
// newer revision. The caller also cancels an in-flight read on navigation.
export function listReader(current: () => boolean, accept: (desk: Desk) => void,
  expired: () => void, stale: () => void) {
  let active: AbortController | undefined
  function cancel() {
    active?.abort()
    active = undefined
  }
  async function refresh() {
    if (active || !current()) return
    const controller = new AbortController()
    active = controller
    const fresh = () => active === controller && !controller.signal.aborted && current()
    try {
      const response = await fetch('/api/recruitment', { cache: 'no-store', signal: controller.signal })
      if (!fresh()) return
      if (response.status === 401 || response.status === 403) return expired()
      if (!response.ok) return stale()
      const data = await response.json()
      if (!fresh()) return
      if (!data?.role || !Number.isInteger(data.revision) || !Array.isArray(data.applicants)) return stale()
      accept(data)
    } catch {
      if (fresh()) stale()
    } finally {
      if (active === controller) active = undefined
    }
  }
  return { cancel, refresh }
}
