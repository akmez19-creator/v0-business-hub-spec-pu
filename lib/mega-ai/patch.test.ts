import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { buildPatch } from './patch'
import { suggestions } from './suggestions'
import { approved, type Area } from './wording'

// Exercise earlier approvals without writing to the actual manifest.
vi.mock('./wording', async original => ({
  ...await original<typeof import('./wording')>(),
  approved: { sales: [] as string[], rider: [] as string[] },
}))

function line(area: Area) {
  return '  ' + area + ': ' + JSON.stringify(approved[area]) + ','
}

it('generates a single reviewable hunk that applies cleanly to a copy, preserves both lists and refuses stale context', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbm-wording-'))
  const file = 'lib/mega-ai/wording.ts'
  const target = join(root, file)
  const update = (area: Area, terms: string[]) => {
    const before = readFileSync(target, 'utf8')
    const old = line(area)
    const diff = buildPatch(area, terms)
    const apply = (...options: string[]) => execFileSync('git', ['apply', '--whitespace=error', ...options, '-'], {
      cwd: root, input: diff, stdio: 'pipe',
      env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CEILING_DIRECTORIES: tmpdir() },
    })
    expect(diff.split('\n').filter(row => row.startsWith('+  '))).toHaveLength(1)
    apply('--check')
    apply()
    expect(() => apply('--check')).toThrow()
    approved[area] = [...new Set([...approved[area], ...terms])]
    expect(readFileSync(target, 'utf8')).toBe(before.replace(old, line(area)))
  }
  try {
    mkdirSync(join(root, 'lib/mega-ai'), { recursive: true })
    const original = readFileSync(file, 'utf8')
    writeFileSync(target, original.replace(/^  (sales|rider): \[.*\],$/gm, (_, key: Area) => line(key)))
    update('sales', ['can i buy one', 'can i buy one'])
    update('rider', ['je voudrais être coursier', 'how do i become a courier'])
    update('sales', ['can i buy one', 'can i buy two'])
    expect(() => buildPatch('sales', ['can i buy two'])).toThrow('No new wording')
    expect(readFileSync(file, 'utf8')).toBe(original)
  } finally {
    approved.sales = []
    approved.rider = []
    rmSync(root, { recursive: true, force: true })
  }
})

it('allows the reviewed suggestions as canonical batches in their own area only', () => {
  for (const { area, phrases } of suggestions) {
    expect(buildPatch(area, phrases)).toContain(JSON.stringify(phrases))
    expect(() => buildPatch(area === 'sales' ? 'rider' : 'sales', phrases)).toThrow()
  }
})

it('rejects arbitrary phrases, invalid area, malformed, empty and oversized batches', () => {
  for (const phrases of [[], ['can i buy one', 'free delivery'], ['can i buy 20'], ['Can I Buy One?'],
    ['can i buy one\n+export const x=1'], ['../etc'], Array(13).fill('can i buy one')]) {
    expect(() => buildPatch('sales', phrases)).toThrow(TypeError)
  }
  expect(() => buildPatch('__proto__' as Area, ['can i buy one'])).toThrow(TypeError)
})
