import type { Profile } from '@/lib/types'

// Deliberate allowlist: profiles also contains authentication-related fields.
export type PanelPerson = Pick<Profile, 'id' | 'name' | 'email' | 'role' | 'approved' | 'phone' | 'created_at' | 'last_login'>
export type PanelView = { person: PanelPerson; viewId: string; mode: 'read' | 'actions'; expiresAt: number }
export type PanelDirectory = { people: PanelPerson[]; hasMore: boolean }

export type PanelWorkspace = { kind: 'rider'; home: import('@/lib/rider-home').RiderHomeData | null } | { kind: 'contractor'; home: import('@/lib/contractor-home').ContractorHomeData | null }
