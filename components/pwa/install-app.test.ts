import { afterEach, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(() => ({ set: vi.fn(), callbacks: [] as (() => void)[] }))
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: (fn: () => void) => hooks.callbacks.push(fn),
  useState: (initial: unknown) => [initial, hooks.set],
}))
import { InstallApp } from './install-app'

afterEach(() => { vi.unstubAllGlobals(); hooks.callbacks.length = 0; hooks.set.mockReset() })

function openIosSheet() {
  const win = { matchMedia: () => ({ matches: false }), addEventListener: vi.fn(), removeEventListener: vi.fn() }
  vi.stubGlobal('window', { ...win, self: win, top: win })
  vi.stubGlobal('navigator', { userAgent: 'iPhone Safari' })
  InstallApp()
  hooks.callbacks[0]()
}

it('does not crash the iPhone browser sheet if Safari denies storage access', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new DOMException('Restricted', 'SecurityError') } })
  expect(openIosSheet).not.toThrow()
  expect(hooks.set).not.toHaveBeenCalled()
})

it('still offers installation in Safari with normal storage', () => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  openIosSheet()
  expect(hooks.set).toHaveBeenCalledWith(true)
})
