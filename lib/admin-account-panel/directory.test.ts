import { describe, expect, it, vi } from 'vitest'
import { findAccounts, groupAccounts, groupLabels, readDirectory } from './directory'
import { ROLE_LABELS } from '@/lib/types'
import type { DirectoryPerson } from './types'

const rider: DirectoryPerson = { id: '1', name: 'Lee', email: 'lee@example.invalid', role: 'rider', approved: true }
const store: DirectoryPerson = { id: '2', name: 'Lee', email: 'stock@example.invalid', role: 'storekeeper', approved: true }
const pending: DirectoryPerson = { id: '3', name: null, email: 'new@example.invalid', role: 'rider', approved: false }

describe('role-first account directory', () => {
  it('includes all configured roles and omits empty groups', () => {
    expect(Object.keys(groupLabels).sort()).toEqual(Object.keys(ROLE_LABELS).sort())
    expect(groupAccounts([])).toEqual([])
    expect(groupAccounts([store, rider, pending])).toEqual([
      {role: 'rider', label: 'Riders', count: 2},
      {role: 'storekeeper', label: 'Storekeepers', count: 1},
    ])
  })
  it('counts a role across page boundaries without duplicating a profile', async () => {
    const read = vi.fn().mockResolvedValueOnce({people:[rider,store], hasMore:true})
      .mockResolvedValueOnce({people:[store,pending], hasMore:false})
    const directory = await readDirectory(read)
    expect(read.mock.calls).toEqual([[0],[1]])
    expect(directory).toEqual([rider,store,pending])
    expect(findAccounts(directory,'rider','')).toEqual([rider,pending])
    expect(groupAccounts(directory).map(g => g.count)).toEqual([2,1])
  })
  it('allows optional search for a person across roles or within a chosen role', () => {
    const people = [rider, store, pending]
    expect(findAccounts(people,null,' LeE ')).toEqual([rider,store])
    expect(findAccounts(people,'storekeeper','LeE')).toEqual([store])
    expect(findAccounts(people,'rider','NEW@')).toEqual([pending])
    expect(findAccounts(people,'rider','stock@')).toEqual([])
  })
  it('never presents a partial set as a completed list when a page fails', async () => {
    const read = vi.fn().mockResolvedValueOnce({people:[rider], hasMore:true}).mockRejectedValueOnce(new Error('offline'))
    await expect(readDirectory(read)).rejects.toThrow('offline')
    await expect(readDirectory(async () => ({people:[rider], hasMore:true}))).rejects.toThrow('complete account list')
  })
})
