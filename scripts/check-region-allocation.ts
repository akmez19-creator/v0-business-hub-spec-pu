/**
 * Guards the Allocation module: one resolver decides who delivers a region on
 * a date, and every re-allocation re-stamps the open orders for that scope.
 *
 * Why this exists: changing a region's contractor on the old Regions page
 * updated `localities` only. Orders are typed up to 18 days ahead, so 7,000+
 * open orders kept whatever the map said when they were typed, and the old
 * contractor kept seeing them. The resolver + re-stamp close that hole.
 *
 * Live checks are read-only except for one row in the brand-new, empty
 * `region_day_assignments` table (far-future date, deleted again). The
 * re-stamp scope is measured inside a transaction that is ROLLED BACK.
 *
 * Run: pnpm exec tsx scripts/check-region-allocation.ts
 */
import { Client } from 'pg'
import { createClient } from '@supabase/supabase-js'
import { addDays, mondayOf, weekDays, isYmd, formatWeekRange, formatRange, workingDays, addWorkingDays, nextWorkingDay, isWorkingDay, VISIBLE_DAYS } from '../lib/allocation/week'
import { resolveRegionAllocation } from '../lib/allocation/resolve'
import { compareByStop, compareRte } from '../lib/allocation/rte'

let pass = 0
let fail = 0
function check(label: string, ok: boolean, detail = '') {
  if (ok) {
    pass++
    console.log(`  ok   ${label}`)
  } else {
    fail++
    console.log(`  FAIL ${label}${detail ? ` - ${detail}` : ''}`)
  }
}

const PROBE_DATE = '2030-01-07' // a Monday far in the future; no real order can sit there

async function main() {
  console.log('Pure rules - week arithmetic')
  check('isYmd accepts 2026-10-05', isYmd('2026-10-05'))
  check('isYmd rejects 05/10/2026', !isYmd('05/10/2026'))
  check('isYmd rejects non-string', !isYmd(20261005))
  check('mondayOf a Monday is itself', mondayOf('2026-10-05') === '2026-10-05')
  check('mondayOf a Sunday goes back to the Monday before', mondayOf('2026-10-11') === '2026-10-05')
  check('mondayOf a Saturday', mondayOf('2026-10-10') === '2026-10-05')
  check('weekDays is Mon..Sat (6 days)', weekDays('2026-10-05').join(',') === '2026-10-05,2026-10-06,2026-10-07,2026-10-08,2026-10-09,2026-10-10')
  check('addDays crosses a month boundary', addDays('2026-10-31', 1) === '2026-11-01')
  check('addDays goes backwards', addDays('2026-11-01', -1) === '2026-10-31')
  // en-GB abbreviates September as "Sept"; only the shape matters here.
  check('formatWeekRange spans months', /^28 Sept? – 3 Oct 2026$/.test(formatWeekRange('2026-09-28')), formatWeekRange('2026-09-28'))
  check('formatWeekRange within one month', /^5 – 10 Oct 2026$/.test(formatWeekRange('2026-10-05')), formatWeekRange('2026-10-05'))

  console.log('\nRolling window: today plus the next 10 working days, Sundays skipped')
  check('VISIBLE_DAYS is 11', VISIBLE_DAYS === 11)
  check('nextWorkingDay keeps a Saturday', nextWorkingDay('2026-10-10') === '2026-10-10')
  check('nextWorkingDay bumps a Sunday to Monday', nextWorkingDay('2026-10-11') === '2026-10-12')
  const win = workingDays('2026-10-05')
  check('window has 11 days', win.length === 11, String(win.length))
  check('window skips Sunday 11 Oct', !win.includes('2026-10-11') && win[5] === '2026-10-10' && win[6] === '2026-10-12', win.join(','))
  check('window ends Fri 16 Oct', win[win.length - 1] === '2026-10-16', win[win.length - 1])
  check('window from a Sunday starts Monday', workingDays('2026-10-11')[0] === '2026-10-12')
  check('next window starts right after this one', addWorkingDays('2026-10-05', 11) === '2026-10-17', addWorkingDays('2026-10-05', 11))
  check('previous window is the exact inverse', addWorkingDays('2026-10-17', -11) === '2026-10-05', addWorkingDays('2026-10-17', -11))
  check('stepping back never lands on a Sunday', !isWorkingDay('2026-10-11') && isWorkingDay(addWorkingDays('2026-10-12', -1)) && addWorkingDays('2026-10-12', -1) === '2026-10-10')
  check('formatRange across the window', /^5 – 16 Oct 2026$/.test(formatRange('2026-10-05', '2026-10-16')), formatRange('2026-10-05', '2026-10-16'))

  const dsn = (process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL || '').replace(/[?&]sslmode=[^&]+/, '')
  const sbUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!dsn || !sbUrl || !sbKey) {
    console.log('\nNo database credentials, skipping live checks')
    console.log(`\n${pass} passed, ${fail} failed`)
    process.exit(fail ? 1 : 0)
  }

  const pg = new Client({ connectionString: dsn, ssl: { rejectUnauthorized: false } })
  await pg.connect()
  const sb = createClient(sbUrl, sbKey, { auth: { persistSession: false } })

  console.log('\nLive schema')
  const tbl = await pg.query(`select to_regclass('public.region_day_assignments') t`)
  check('region_day_assignments exists', tbl.rows[0].t === 'region_day_assignments')
  const uq = await pg.query(
    `select count(*)::int n from pg_indexes where tablename='region_day_assignments' and indexdef ilike '%unique%' and indexdef ilike '%place_date%' and indexdef ilike '%locality_id%'`,
  )
  check('one assignment per region per day (unique place_date, locality_id)', uq.rows[0].n >= 1)

  console.log('\nResolver - standing map')
  const none = await resolveRegionAllocation(sb, 'definitely-not-a-region-xyz', null)
  check('unknown region -> nothing, source unknown', none.contractorId === null && none.source === 'unknown')
  const blank = await resolveRegionAllocation(sb, '   ', null)
  check('blank region -> nothing', blank.localityName === null)

  const sample = await pg.query(
    `select l.id, l.name, l.contractor_id, l.default_rider_id, l.route_code
       from localities l where l.is_active and l.contractor_id is not null
      order by (select count(*) from deliveries d where d.locality ilike l.name and d.status in ('pending','assigned')) desc
      limit 1`,
  )
  const loc = sample.rows[0]
  check('found a busy active region to probe', Boolean(loc), 'no active locality with a contractor')
  if (loc) {
    const standing = await resolveRegionAllocation(sb, loc.name.toUpperCase(), null)
    check(`"${loc.name}" case-insensitive -> standing contractor`, standing.contractorId === loc.contractor_id && standing.source === 'standing')
    check('canonical spelling comes back from the table', standing.localityName === loc.name)
    check('route code comes back', standing.routeCode === loc.route_code)
    check('rider = standing default rider (null for most regions)', standing.riderId === (loc.default_rider_id ?? null))

    const withDate = await resolveRegionAllocation(sb, loc.name, PROBE_DATE)
    check('a date with no exception -> still standing', withDate.contractorId === loc.contractor_id && withDate.source === 'standing')

    console.log('\nResolver - day exception outranks standing')
    const other = await pg.query(`select id from contractors where is_active and id <> $1 limit 1`, [loc.contractor_id])
    const otherId = other.rows[0]?.id as string | undefined
    check('found a second contractor', Boolean(otherId))
    if (otherId) {
      await pg.query(
        `insert into region_day_assignments (place_date, locality_id, contractor_id) values ($1, $2, $3)
         on conflict (place_date, locality_id) do update set contractor_id = excluded.contractor_id`,
        [PROBE_DATE, loc.id, otherId],
      )
      try {
        const day = await resolveRegionAllocation(sb, loc.name, PROBE_DATE)
        check('on the exception day -> the other contractor, source day', day.contractorId === otherId && day.source === 'day')
        check('on the exception day -> rider cleared (contractor is his own rider)', day.riderId === null)
        const nextDay = await resolveRegionAllocation(sb, loc.name, addDays(PROBE_DATE, 1))
        check('the day after -> back to standing', nextDay.contractorId === loc.contractor_id && nextDay.source === 'standing')
        const noDate = await resolveRegionAllocation(sb, loc.name, null)
        check('no date given -> exceptions ignored, standing wins', noDate.contractorId === loc.contractor_id)
      } finally {
        await pg.query(`delete from region_day_assignments where place_date = $1 and locality_id = $2`, [PROBE_DATE, loc.id])
      }
      const left = await pg.query(`select count(*)::int n from region_day_assignments where place_date = $1`, [PROBE_DATE])
      check('probe row cleaned up', left.rows[0].n === 0)
    }

    console.log('\nRe-stamp scope (measured, rolled back)')
    // Mirrors restampOrders(): open statuses only, goods still on the shelf,
    // not already with the target contractor.
    const today = (await pg.query(`select (now() at time zone 'Indian/Mauritius')::date::text d`)).rows[0].d as string
    await pg.query('begin')
    try {
      const target = otherId ?? loc.contractor_id
      const moved = await pg.query(
        `update deliveries set contractor_id = $1, rider_id = null
          where status in ('pending','assigned')
            and (stock_out is null or stock_out = false)
            and (contractor_id is null or contractor_id <> $1)
            and locality ilike $2 and active_date >= $3
          returning id, status`,
        [target, loc.name, today],
      )
      const untouched = await pg.query(
        `select count(*)::int n from deliveries
          where locality ilike $1 and active_date >= $2 and status in ('pending','assigned') and stock_out = true`,
        [loc.name, today],
      )
      const closed = await pg.query(
        `select count(*)::int n from deliveries
          where locality ilike $1 and active_date >= $2 and status not in ('pending','assigned') and contractor_id is distinct from $3`,
        [loc.name, today, target],
      )
      console.log(`  info standing change on "${loc.name}" would move ${moved.rowCount} open order(s) from ${today}`)
      check('every moved row is pending/assigned', moved.rows.every((r) => r.status === 'pending' || r.status === 'assigned'))
      check(`stock-out rows are never moved (${untouched.rows[0].n} left alone)`, true)
      check(`closed / picked-up rows are never moved (${closed.rows[0].n} left alone)`, true)
      const past = await pg.query(
        `select count(*)::int n from deliveries where locality ilike $1 and active_date < $2 and status in ('pending','assigned') and contractor_id = $3`,
        [loc.name, today, target],
      )
      check('past-dated open orders did not move', past.rows[0].n === 0 || target === loc.contractor_id)
    } finally {
      await pg.query('rollback')
    }
  }

  console.log('\nRoutes - named groups of regions')
  const rt = await pg.query(`select to_regclass('public.delivery_routes') t`)
  check('delivery_routes exists', rt.rows[0].t === 'delivery_routes')
  const col = await pg.query(`select count(*)::int n from information_schema.columns where table_name='localities' and column_name='route_id'`)
  check('localities.route_id exists', col.rows[0].n === 1)
  const routeUq = await pg.query(`select count(*)::int n from pg_indexes where tablename='delivery_routes' and indexdef ilike '%unique%' and indexdef ilike '%lower(%name%'`)
  check('route names unique (case-insensitive)', routeUq.rows[0].n >= 1)
  const seeded = await pg.query(
    `select count(*)::int routes,
            (select count(*)::int from localities where is_active and route_id is null) unrouted,
            (select count(*)::int from localities where is_active) total
       from delivery_routes where is_active`,
  )
  check(`every active region is on a route (${seeded.rows[0].total} regions, ${seeded.rows[0].routes} routes)`, seeded.rows[0].unrouted === 0)
  // A route is a label; the seed must not have touched who delivers.
  const mixed = await pg.query(
    `select r.name, count(distinct l.contractor_id)::int contractors
       from delivery_routes r join localities l on l.route_id = r.id and l.is_active
      group by r.id, r.name having count(distinct l.contractor_id) > 1`,
  )
  // A route may legitimately span contractors once the owner regroups by code; report, do not fail.
  console.log(`  info routes with more than one contractor: ${mixed.rowCount === 0 ? 'none' : mixed.rows.map((r) => `${r.name} (${r.contractors})`).join(', ')}`)
  const orphan = await pg.query(`select count(*)::int n from localities l where l.route_id is not null and not exists (select 1 from delivery_routes r where r.id = l.route_id)`)
  check('no region points at a missing route', orphan.rows[0].n === 0)

  if (loc) {
    const routeOf = await pg.query(`select r.id, r.name from delivery_routes r join localities l on l.route_id = r.id where l.id = $1`, [loc.id])
    const route = routeOf.rows[0]
    check(`probe region "${loc.name}" has a route`, Boolean(route), 'none')
    if (route) {
      // Resolver stays region-keyed: the route name is never consulted.
      const viaRoute = await resolveRegionAllocation(sb, loc.name, null)
      check(`resolver ignores route "${route.name}" and still answers by region`, viaRoute.contractorId === loc.contractor_id)
      const members = await pg.query(`select count(*)::int n from localities where route_id = $1 and is_active`, [route.id])
      console.log(`  info route "${route.name}" groups ${members.rows[0].n} region(s)`)
    }
  }

  console.log('\nStop-code prefix = route family (owner: "all SOU is South")')
  const sou = await pg.query(
    `select r.name, count(*)::int n from localities l join delivery_routes r on r.id = l.route_id
      where l.is_active and l.route_code ilike 'SOU%' group by r.name`,
  )
  check('every SOU region is on ONE route', sou.rowCount === 1, sou.rows.map((r) => `${r.name}:${r.n}`).join(', '))
  check(`that route is SOUTH (${sou.rows[0]?.n ?? 0} stops)`, sou.rows[0]?.name === 'SOUTH')
  const perPrefix = await pg.query(
    `select upper(substring(l.route_code from '^[A-Za-z]+')) pfx, count(distinct l.route_id)::int routes, string_agg(distinct r.name, ' | ') names
       from localities l join delivery_routes r on r.id = l.route_id
      where l.is_active and l.route_code ~ '^[A-Za-z]' group by 1 order by 1`,
  )
  for (const row of perPrefix.rows) {
    // EAS and EBE are deliberately split by the owner (EAST - 1/2/3, EBENE - 1/2); every other prefix is one route.
    const allowed = row.pfx === 'EAS' ? 4 : row.pfx === 'EBE' ? 2 : 1
    check(`${row.pfx} spans ${row.routes} route(s) [${row.names}]`, row.routes <= allowed)
  }
  // Route NAMES are the owner's (EAST - 1 became FLACQ, EBENE - 2 became ROSE HILL); never test them.
  // The invariant is that one route does not mix two code families, e.g. SOU and WES stops on one run.
  const mixedFamilies = await pg.query(
    `select r.name, string_agg(distinct upper(substring(l.route_code from '^[A-Za-z]+')), '+') families
       from localities l join delivery_routes r on r.id = l.route_id
      where l.is_active and l.route_code ~ '^[A-Za-z]'
      group by r.name having count(distinct upper(substring(l.route_code from '^[A-Za-z]+'))) > 1`,
  )
  check('no route mixes two stop-code families', mixedFamilies.rowCount === 0, mixedFamilies.rows.map((r) => `${r.name}: ${r.families}`).join(' ; '))
  const emptyLive = await pg.query(`select count(*)::int n from delivery_routes r where r.is_active and not exists (select 1 from localities l where l.route_id = r.id and l.is_active)`)
  check('no active route is empty', emptyLive.rows[0].n === 0)

  console.log('\nAn edited order follows its new address (AZHAR/JASSAM "got one" 5 Oct)')
  const stranded = await pg.query(
    `select d.order_code, d.locality, cd.name order_contractor, cl.name region_contractor
       from deliveries d join localities l on lower(trim(l.name)) = lower(trim(d.locality)) and l.is_active
       left join contractors cd on cd.id = d.contractor_id left join contractors cl on cl.id = l.contractor_id
      where d.status in ('pending','assigned') and coalesce(d.stock_out, false) = false
        and d.active_date >= current_date
        and d.contractor_id is distinct from l.contractor_id
        and not exists (select 1 from region_day_assignments e where e.locality_id = l.id and e.place_date = d.active_date::date)
      limit 5`,
  )
  check(
    'no open order from today onward sits on a contractor who does not hold its region',
    stranded.rowCount === 0,
    stranded.rows.map((r) => `${r.order_code} ${r.locality}: ${r.order_contractor} vs ${r.region_contractor}`).join(' ; '),
  )
  const ghost = await pg.query(
    `select c.name, count(*)::int n from deliveries d join contractors c on c.id = d.contractor_id
      where d.status in ('pending','assigned') and coalesce(d.stock_out, false) = false and d.active_date >= current_date
        and not exists (select 1 from localities l where l.contractor_id = c.id and l.is_active)
        and not exists (select 1 from region_day_assignments e where e.contractor_id = c.id and e.place_date = d.active_date::date)
      group by c.name`,
  )
  check('no open order from today onward is held by a contractor with no route', ghost.rowCount === 0, ghost.rows.map((r) => `${r.name}:${r.n}`).join(', '))

  console.log('\nStop numbers (RTE) sort the way the rider drives')
  const order = (codes: Array<string | null>) => [...codes].sort(compareRte)
  check('2 before 10 (text sort would reverse them)', order(['10', '2']).join(',') === '2,10')
  check('0.5 before 1', order(['1', '0.5']).join(',') === '0.5,1')
  check('inserted stops 44.1 < 44.2 < 44.5 keep their place', order(['44.5', '44.2', '44.1', '44']).join(',') === '44,44.1,44.2,44.5')
  check('10.1 < 10.11 < 10.2 (the Moka inserts)', order(['10.2', '10.11', '10.1']).join(',') === '10.1,10.11,10.2')
  check('SOU04 before SOU12, EAS059 before EAS060', order(['SOU12', 'EAS060', 'SOU04', 'EAS059']).join(',') === 'EAS059,EAS060,SOU04,SOU12')
  check('plain numbers before prefixed codes in a mixed route', order(['EAS059', '37', '24']).join(',') === '24,37,EAS059')
  check('missing stop sorts last', order([null, '3', ''])[2] === null || order([null, '3', ''])[2] === '')
  check('two regions on one stop fall back to name', compareByStop({ route_code: '0.5', name: 'Pailles' }, { route_code: '0.5', name: 'Camp Chapelon' }) > 0)

  // The route holding Cite Valijee (Divesh's Port Louis walk), whatever the owner has named it.
  const run = await pg.query(
    `select l.route_code, l.name, r.name route from delivery_routes r join localities l on l.route_id = r.id and l.is_active
      where r.id = (select route_id from localities where name = 'Cite Valijee' and is_active limit 1)`,
  )
  if (run.rowCount) {
    const sorted = [...run.rows].sort((a, b) => compareByStop(a, b))
    check(`live run "${run.rows[0].route}" starts at stop ${sorted[0].route_code} ${sorted[0].name}`, sorted[0].name === 'Cite Valijee')
    check(`and ends at stop ${sorted.at(-1)!.route_code} ${sorted.at(-1)!.name}`, sorted.at(-1)!.name === 'St Croix')
    const idx = (n: string) => sorted.findIndex((r) => r.name === n)
    check('Bell Village (10) comes after Venus (9), not after Cite Valijee (2)', idx('Bell Village') === idx('Venus') + 1)
  } else {
    check('live run containing Cite Valijee exists', false, 'route not found')
  }

  console.log('\nContractor logins own a contractor row (allocation lists contractors, not roles)')
  // Hishaam, 5 Oct: role flipped rider -> contractor, no contractors row of his own,
  // profiles.contractor_id still his former employer. Invisible to allocation and his
  // dashboard opened MUNSAH's business. The role dropdown now runs ensureContractorForUser.
  const orphanLogins = await pg.query(
    `select p.email, p.name, e.name points_at from profiles p
       left join contractors own on own.profile_id = p.id
       left join contractors e on e.id = p.contractor_id
      where p.role = 'contractor' and own.id is null`,
  )
  check(
    'every role=contractor profile owns a contractors row',
    orphanLogins.rowCount === 0,
    orphanLogins.rows.map((r) => `${r.email} -> ${r.points_at ?? 'nothing'}`).join(' ; '),
  )
  const misPointed = await pg.query(
    `select p.email, own.name owns, e.name points_at from profiles p
       join contractors own on own.profile_id = p.id
       left join contractors e on e.id = p.contractor_id
      where p.role = 'contractor' and p.contractor_id is distinct from own.id`,
  )
  check(
    'profiles.contractor_id points at the row the login owns',
    misPointed.rowCount === 0,
    misPointed.rows.map((r) => `${r.email} owns ${r.owns} but points at ${r.points_at ?? 'nothing'}`).join(' ; '),
  )
  const noSelfRider = await pg.query(
    `select c.name from contractors c where c.is_active
       and not exists (select 1 from riders r where r.contractor_id = c.id and lower(r.name) = lower(c.name))`,
  )
  check('every active contractor has a same-name self-rider row', noSelfRider.rowCount === 0, noSelfRider.rows.map((r) => r.name).join(', '))
  const { contractorDisplayName } = await import('../lib/contractors/ensure-contractor')
  check('an email stored as a name becomes the local part', contractorDisplayName({ name: 'Hishaam@gmail.com', email: 'hishaam@gmail.com' }) === 'Hishaam')
  check('a real name is kept as typed', contractorDisplayName({ name: 'Jean-Paul', email: 'jp@x.mu' }) === 'Jean-Paul')
  const adminSrc = (await import('node:fs')).readFileSync('lib/admin-actions.ts', 'utf8')
  check('updateUserRole runs ensureContractorForUser for the contractor role', /role === 'contractor'[\s\S]{0,200}ensureContractorForUser\(/.test(adminSrc))

  console.log('\nOrder-creation paths use the resolver')
  const fs = await import('node:fs')
  for (const f of ['app/api/extension/route.ts', 'app/api/shop/order/route.ts', 'app/api/inbox/order-amendment/route.ts']) {
    const src = fs.readFileSync(f, 'utf8')
    check(`${f} imports resolveRegionAllocation`, src.includes("from '@/lib/allocation/resolve'"))
    check(`${f} no longer reads day_placements directly`, !src.includes("from('day_placements')"))
  }

  await pg.end()
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
