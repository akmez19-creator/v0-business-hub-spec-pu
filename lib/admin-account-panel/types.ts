import type { Profile } from '@/lib/types'

// Deliberate allowlist: profiles also contains authentication-related fields.
export type PanelPerson = Pick<Profile, 'id' | 'name' | 'email' | 'role' | 'approved' | 'phone' | 'created_at' | 'last_login'>
export type PanelView = { person: PanelPerson; viewId: string; mode: 'read' | 'actions'; expiresAt: number }
export type DirectoryPerson = Pick<PanelPerson, 'id' | 'name' | 'email' | 'role' | 'approved'>
export type PanelDirectory = { people: DirectoryPerson[]; hasMore: boolean }
