import { phoneContext } from '@/lib/admin-account-panel/server'
import type { Profile } from '@/lib/types'

// Finance also has managers. The banking shortcut is for approved admins
// using their own session, including when the URL is entered directly.
export async function canOpenMcb(profile: Pick<Profile, 'role' | 'approved'> | null) {
  return profile?.role === 'admin' && profile.approved === true && !(await phoneContext())
}
