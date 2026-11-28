/**
 * Guards the ads wall against a campaign whose Cl column can only ever read 0.
 *
 * The wall names each group from its linked product and then counts clients by
 * matching that NAME against deliveries.products. If the link points at a
 * retired row, the name never matches and a selling ad looks dead. That is how
 * "Garage honeycomb LED" reported 0 while AK-1006085 was sitting in the system.
 *
 * Run: pnpm exec tsx scripts/check-campaign-link-health.ts
 */
import { Client } from 'pg'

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

/** Mirrors the wall: a group flags amber when its product row is retired. */
export function groupIsFlagged(product: { is_active?: boolean | null } | null): boolean {
  return product ? product.is_active === false : false
}

async function main() {
  console.log('Pure rule - which groups show the amber flag')
  check('retired product is flagged', groupIsFlagged({ is_active: false }) === true)
  check('active product is not flagged', groupIsFlagged({ is_active: true }) === false)
  check('unknown active state is not flagged', groupIsFlagged({ is_active: null }) === false)
  check('unlinked group is not flagged', groupIsFlagged(null) === false)

  const dsn = (process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL || '').replace(
    /[?&]sslmode=[^&]+/,
    '',
  )
  if (!dsn) {
    console.log('\nNo database URL, skipping live checks')
    console.log(`\n${pass} passed, ${fail} failed`)
    process.exit(fail ? 1 : 0)
  }

  const c = new Client({ connectionString: dsn, ssl: { rejectUnauthorized: false } })
  await c.connect()

  console.log('\nLive data')
  const retired = await c.query(
    `select count(*)::int n from campaign_product_links l
       join products p on p.id = l.product_id where p.is_active = false`,
  )
  check(
    'no campaign link points at a retired product',
    retired.rows[0].n === 0,
    `${retired.rows[0].n} link(s) would silently report 0 clients`,
  )

  const honeycomb = await c.query(
    `select client_count::int n from get_product_client_stats(array['Honeycomb Led Light']::text[], current_date)`,
  )
  check(
    'the Honeycomb group counts its client',
    (honeycomb.rows[0]?.n ?? 0) >= 1,
    `got ${honeycomb.rows[0]?.n ?? 0}`,
  )

  const alias = await c.query(
    `select p.name from product_aliases a join products p on p.id = a.product_id
      where lower(a.alias_name) = lower('Garage honeycomb LED')`,
  )
  check(
    'the retired name redirects to the selling row',
    alias.rows[0]?.name === 'Honeycomb Led Light',
    `resolved to ${alias.rows[0]?.name ?? 'nothing'}`,
  )

  // Every linked product name must be findable in order text, else the column lies.
  const unmatchable = await c.query(
    `select p.name, count(*)::int links from campaign_product_links l
       join products p on p.id = l.product_id
      where p.is_active is not false
        and not exists (select 1 from deliveries d where d.products ilike '%' || p.name || '%')
      group by p.name order by count(*) desc limit 5`,
  )
  console.log(
    `  note linked products with no order ever matching their name: ${unmatchable.rowCount}` +
      (unmatchable.rowCount ? ` (e.g. ${unmatchable.rows.map((r: any) => r.name).slice(0, 3).join(', ')})` : ''),
  )

  await c.end()
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

main().catch((e) => {
  console.error('[v0] harness failed', e?.message ?? e)
  process.exit(1)
})
