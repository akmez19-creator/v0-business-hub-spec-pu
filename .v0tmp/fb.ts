const T = process.env.FACEBOOK_ACCESS_TOKEN!
const G = 'https://graph.facebook.com/v21.0'
async function get(path: string) {
  const t = Date.now()
  const r = await fetch(`${G}/${path}${path.includes('?') ? '&' : '?'}access_token=${T}`)
  const j = await r.json()
  return { ms: Date.now() - t, j, usage: r.headers.get('x-business-use-case-usage') || r.headers.get('x-ad-account-usage') }
}
async function main() {
  const acc = await get('me/adaccounts?fields=id,name&limit=50')
  console.log('accounts', acc.ms, 'ms', (acc.j.data || []).map((a: any) => a.id + ' ' + a.name).join(' | '))
  for (const a of acc.j.data || []) {
    const c = await get(`${a.id}/campaigns?fields=id,name,effective_status,stop_time,lifetime_budget,budget_remaining&filtering=${encodeURIComponent(JSON.stringify([{ field: 'name', operator: 'CONTAIN', value: 'Ice Cube Mold' }]))}&limit=20`)
    for (const x of c.j.data || []) {
      const s = await get(`${x.id}/adsets?fields=id,end_time,effective_status&limit=100`)
      console.log(x.name, x.id, x.effective_status, 'stop', x.stop_time, 'life', x.lifetime_budget, 'left', x.budget_remaining, '| adsets', (s.j.data || []).length, s.ms + 'ms', JSON.stringify((s.j.data || []).map((y: any) => [y.end_time, y.effective_status])), s.j.error?.message || '')
    }
    if (c.j.error) console.log(a.id, 'error', c.j.error.code, c.j.error.message)
    console.log(a.id, 'usage', c.usage)
  }
}
main()
