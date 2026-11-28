// pnpm exec tsx scripts/check-tv-period.ts
import { periodWindow, periodFacebookRange, periodLabel } from '../lib/ads/tv-period'

let failed = 0
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got)
  const w = JSON.stringify(want)
  if (g === w) {
    console.log(`ok   ${name}`)
  } else {
    failed++
    console.log(`FAIL ${name}\n     got  ${g}\n     want ${w}`)
  }
}

const today = '2026-10-15'

eq('today = single day', periodWindow({ kind: 'today' }, today), { entryDate: '2026-10-15', entryTo: null })
eq('yesterday', periodWindow({ kind: 'yesterday' }, today), { entryDate: '2026-10-14', entryTo: null })
eq('7 days ends today, 7 days long', periodWindow({ kind: 'last_7d' }, today), { entryDate: '2026-10-09', entryTo: '2026-10-15' })
eq('this month from the 1st', periodWindow({ kind: 'this_month' }, today), { entryDate: '2026-10-01', entryTo: '2026-10-15' })
eq('all = no bounds', periodWindow({ kind: 'all' }, today), { entryDate: null, entryTo: null })
eq('one day', periodWindow({ kind: 'day', date: '2026-09-30' }, today), { entryDate: '2026-09-30', entryTo: null })
eq('past month = whole month', periodWindow({ kind: 'month', month: '2026-09' }, today), { entryDate: '2026-09-01', entryTo: '2026-09-30' })
eq('february leap handled', periodWindow({ kind: 'month', month: '2028-02' }, '2028-03-10'), { entryDate: '2028-02-01', entryTo: '2028-02-29' })
eq('current month capped at today', periodWindow({ kind: 'month', month: '2026-10' }, today), { entryDate: '2026-10-01', entryTo: '2026-10-15' })
eq('7 days across a month edge', periodWindow({ kind: 'last_7d' }, '2026-11-02'), { entryDate: '2026-10-27', entryTo: '2026-11-02' })
eq('yesterday across new year', periodWindow({ kind: 'yesterday' }, '2027-01-01'), { entryDate: '2026-12-31', entryTo: null })

eq('facebook today = cached path', periodFacebookRange({ kind: 'today' }, today), { preset: 'today' })
eq('facebook all = lifetime', periodFacebookRange({ kind: 'all' }, today), { preset: 'lifetime' })
eq('facebook day = since=until', periodFacebookRange({ kind: 'day', date: '2026-09-30' }, today), { preset: 'custom', since: '2026-09-30', until: '2026-09-30' })
eq('facebook 7 days = same window as clients', periodFacebookRange({ kind: 'last_7d' }, today), { preset: 'custom', since: '2026-10-09', until: '2026-10-15' })

eq('label day', periodLabel({ kind: 'day', date: '2026-09-30' }), 'Wed 30 Sep')
eq('label month', periodLabel({ kind: 'month', month: '2026-09' }), 'September 2026')

console.log(failed === 0 ? '\nall checks passed' : `\n${failed} check(s) FAILED`)
process.exit(failed === 0 ? 0 : 1)
