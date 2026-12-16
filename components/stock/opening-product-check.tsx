import type { SupabaseClient } from '@supabase/supabase-js'
import type { LiveOpeningRow } from '@/lib/stock/opening-stock'
import { checkOpeningProducts } from '@/lib/stock/opening-product-check'

export async function OpeningProductCheck({ rows, date, db }: { rows: LiveOpeningRow[]; date: string; db: SupabaseClient }) {
  const ids = [...new Set(rows.flatMap(row => row.productId ? [row.productId] : []))]
  const batches = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, i * 100 + 100))
  const [results, issues] = await Promise.all([
    Promise.all(batches.map(batch => db.from('products').select('id, name, product_variants(attribute_value)').in('id', batch))),
    db.from('rider_sheet_issues').select('rider_id').eq('sheet_date', date).eq('kind', 'full'),
  ])
  const issuedSheets = new Set(issues.data?.map(issue => issue.rider_id))
  const catalogue = results.some(r => r.error) ? null : results.flatMap(r => r.data ?? [])
  const { checked, missing, conflicts, warnings } = checkOpeningProducts(rows, catalogue)
  if (!rows.length) return null
  return (
    <details className="rounded-xl border border-border bg-card px-3 py-2 text-xs">
      <summary className="cursor-pointer py-1 font-semibold">
        Product check · {warnings.length ? 'Review labels before loading' : catalogue ? 'No conflicting labels found' : 'Catalogue unavailable'}
      </summary>
      <p className="my-2 text-muted-foreground">
        {catalogue ? `Units by product ID · ${checked} matched · ${missing} without ID · ${conflicts} to verify` : 'Product IDs could not be verified.'}
      </p>
      {warnings.length > 0 && (
        <p>Compare the order names below with the load. {issues.error ? 'Sheet history unavailable.' :
          issuedSheets.size ? `Full sheets generated for ${issuedSheets.size} riders. Replace any copies with incorrect labels.` : 'No full sheets recorded for this date.'}</p>
      )}
      {warnings.map(({ product, ignored, linked, qty, issued, riders }) => (
        <div key={JSON.stringify([product, ignored, linked])} className="mt-2 space-y-1 border-t pt-2">
          <strong>{qty} × {product}</strong>
          <p>{issued} units on orders marked issued</p>
          {ignored && <p>Ignored list label · {ignored}</p>}
          {linked && <p>Check linked item · {linked}</p>}
          <p className="text-muted-foreground">{Array.from(riders, ([name, units]) => `${name} ${units}`).join(' · ')}</p>
        </div>
      ))}
    </details>
  )
}
