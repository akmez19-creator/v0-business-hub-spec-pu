import type { UserRole } from '@/lib/types'
import type { DirectoryPerson, PanelDirectory } from './types'

export const groupLabels: Record<UserRole, string> = {
  rider: 'Riders',
  storekeeper: 'Storekeepers',
  contractor: 'Contractors',
  marketing_agent: 'Marketing agents',
  marketing_front_office: 'Marketing front office',
  marketing_back_office: 'Marketing back office',
  supplier: 'Suppliers',
  manager: 'Managers',
  admin: 'Admins',
}

const roleOrder = Object.keys(groupLabels) as UserRole[]

// Build one ordered directory before counting. A role can span multiple pages.
export async function readDirectory(readPage: (page: number) => Promise<PanelDirectory>) {
  const people = new Map<string, DirectoryPerson>()
  for (let page = 0; ; page++) {
    const batch = await readPage(page)
    const before = people.size
    for (const person of batch.people) people.set(person.id, person)
    if (!batch.hasMore) return [...people.values()]
    if (people.size === before) throw new Error('Could not load the complete account list.')
  }
}

export function groupAccounts(people: DirectoryPerson[]) {
  const counts = new Map<UserRole, number>()
  for (const { role } of people) counts.set(role, (counts.get(role) ?? 0) + 1)
  return roleOrder.filter(role => counts.has(role)).map(role => ({
    role, label: groupLabels[role], count: counts.get(role)!,
  }))
}

export function findAccounts(people: DirectoryPerson[], role: UserRole | null, query: string) {
  const term = query.trim().toLowerCase()
  return people.filter(person =>
    (!role || person.role === role) &&
    (!term || person.name?.toLowerCase().includes(term) || person.email?.toLowerCase().includes(term))
  )
}
