import Link from 'next/link'
import { serverClient } from '@/lib/supabase/server'
import { shortDay } from '@/lib/format'
import { signPhotos } from '@/lib/photos'
import { carrierLabel, normalizeShipCode, normalizeTracking } from '@/lib/shipahead'
import { matchPackage, returnPackage } from '../actions'

// Ship Ahead packages: the unmatched queue first, then the latest packages received.

const DAY = 86400000
const ORDER_COLS = 'id, ship_code, order_number, student_first_name, student_last_name, customer_id, status'
type OrderHit = { id: string; ship_code: string; order_number: number; student_first_name: string; student_last_name: string; status: string; why?: string }
type Sb = NonNullable<Awaited<ReturnType<typeof serverClient>>>

/** Ship Ahead orders by name, SA- code, the parent's or student's phone, or a tracking number. */
async function searchOrders(sb: Sb, raw: string): Promise<OrderHit[]> {
  const q = raw.replace(/[%,()]/g, '').trim().slice(0, 60)
  if (!q) return []
  const base = () => sb.from('orders').select(ORDER_COLS).eq('service', 'ship_ahead').neq('status', 'cancelled')
  const code = normalizeShipCode(q)
  if (code) return ((await base().eq('ship_code', code)).data ?? []).map((o) => ({ ...o, why: 'code' }))
  const digits = q.replace(/\D/g, '')
  const hits: OrderHit[] = []
  if (digits.length >= 7 && digits.length <= 11 && !/[a-z]/i.test(q)) {
    const tail = digits.slice(-7)
    const { data: profiles } = await sb.from('profiles').select('id, phone').ilike('phone', `%${tail.slice(-4)}%`).limit(50)
    const ids = (profiles ?? []).filter((p) => p.phone.replace(/\D/g, '').endsWith(tail)).map((p) => p.id)
    const [byParent, byStudent] = await Promise.all([
      ids.length ? base().in('customer_id', ids).limit(10) : Promise.resolve({ data: [] }),
      base().ilike('student_phone', `%${tail.slice(-4)}%`).limit(20),
    ])
    hits.push(...(byParent.data ?? []).map((o) => ({ ...o, why: 'parent phone' })))
    hits.push(...(byStudent.data ?? []).filter((o) => !hits.some((h) => h.id === o.id)).map((o) => ({ ...o, why: 'student phone' })))
  }
  const tracking = normalizeTracking(q)
  if (tracking && /\d{6}/.test(tracking)) {
    const { data: p } = await sb.from('ship_packages').select('order_id, status').eq('tracking', tracking).maybeSingle()
    if (p?.order_id) hits.push(...((await base().eq('id', p.order_id)).data ?? []).map((o) => ({ ...o, why: p.status === 'expected' ? 'tracking entered by family' : 'tracking' })))
  }
  const words = q.replace(/[^\p{L}\s'-]/gu, ' ').split(/\s+/).filter((w) => w.length >= 2).slice(0, 3)
  if (words.length) {
    let req = base()
    for (const w of words) req = req.or(`student_first_name.ilike.%${w}%,student_last_name.ilike.%${w}%`)
    hits.push(...((await req.limit(10)).data ?? []).filter((o) => !hits.some((h) => h.id === o.id)).map((o) => ({ ...o, why: 'name' })))
  }
  return hits.slice(0, 15)
}

/** Orders whose student's last name appears on the label, full-name matches first. */
async function suggestFor(sb: Sb, label: string | null): Promise<OrderHit[]> {
  const words = (label ?? '').toLowerCase().replace(/[^\p{L}\s'-]/gu, ' ').split(/\s+/).filter((w) => w.length >= 3).slice(0, 4)
  if (!words.length) return []
  const { data } = await sb.from('orders').select(ORDER_COLS).eq('service', 'ship_ahead').not('status', 'in', '(cancelled,completed)')
    .or(words.map((w) => `student_last_name.ilike.${w}`).join(',')).limit(10)
  const score = (o: OrderHit) => (words.includes(o.student_first_name.toLowerCase()) ? 1 : 0)
  return (data ?? []).sort((a, b) => score(b) - score(a)).slice(0, 3)
}

export default async function AdminPackages({ searchParams }: { searchParams: Promise<{ q?: string; error?: string }> }) {
  const { q = '', error } = await searchParams
  const sb = (await serverClient())!
  const [{ data: unmatched }, { data: latest }, { count: today }] = await Promise.all([
    sb.from('ship_packages').select('*').eq('status', 'unmatched').order('received_at'),
    sb.from('ship_packages').select('id, received_at, size_class, weight_lbs, shelf, matched_by, tracking, carrier, orders(id, ship_code, order_number, student_first_name, student_last_name)').in('status', ['received', 'on_truck', 'delivered']).order('received_at', { ascending: false }).limit(50),
    sb.from('ship_packages').select('id', { count: 'exact', head: true }).neq('status', 'expected').gte('received_at', new Date(Date.now() - DAY).toISOString()),
  ])
  const [urls, found, suggestions] = await Promise.all([
    signPhotos(sb, 'intake-photos', (unmatched ?? []).flatMap((p) => p.photos ?? [])),
    searchOrders(sb, q),
    Promise.all((unmatched ?? []).map((p) => suggestFor(sb, p.label_name))),
  ])

  return (
    <>
      <h1 className="h2">Ship Ahead packages</h1>
      {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{error}</p>}
      <p className="mt-1 text-stone-600">{today ?? 0} received in the last 24 hours · {unmatched?.length ?? 0} unmatched. Crew receives packages in <Link href="/crew" className="font-semibold text-pbp-700">Crew mode</Link>.</p>

      <section className="panel mt-8" aria-labelledby="find">
        <h2 id="find" className="h3">Find the order</h2>
        <form className="mt-3 flex flex-wrap gap-2">
          <input name="q" defaultValue={q} placeholder="Name on the label, phone, tracking number or SA- code" aria-label="Search Ship Ahead orders" className="input max-w-md" />
          <button className="btn-dark btn-sm">Search</button>
        </form>
        {q && (
          !found.length ? <p className="mt-3 text-stone-600">No Ship Ahead orders found for “{q}”.</p> : (
            <ul className="mt-3 divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white">
              {found.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                  <span><span className="font-mono font-semibold text-ink-900">{o.ship_code}</span> · <Link href={`/admin/orders/${o.id}`} className="font-semibold text-pbp-700">{o.student_first_name} {o.student_last_name}</Link> · #{o.order_number}</span>
                  <span className="text-xs text-stone-500">matched on {o.why}</span>
                </li>
              ))}
            </ul>
          )
        )}
      </section>

      <section className="panel mt-8">
        <h2 className="h3">Unmatched ({unmatched?.length ?? 0})</h2>
        <p className="hint mt-1">Search orders by the name on the label, then enter the student’s Ship Ahead code. After 30 days unmatched, return the package to the sender.</p>
        {!unmatched?.length ? <p className="mt-3 text-stone-600">Nothing to match.</p> : (
          <ul className="mt-4 space-y-4">
            {unmatched.map((p, i) => {
              const age = p.received_at ? Math.floor((Date.now() - new Date(p.received_at).getTime()) / DAY) : 0
              return (
                <li key={p.id} className="grid gap-4 rounded-xl border border-stone-200 bg-white p-4 sm:grid-cols-[96px_1fr_auto]">
                  {(p.photos as string[])[0] && urls[(p.photos as string[])[0]] ? (
                    <a href={urls[(p.photos as string[])[0]]} target="_blank" rel="noreferrer"><img src={urls[(p.photos as string[])[0]]} alt="Package label" className="h-24 w-24 rounded-lg object-cover" /></a>
                  ) : <span className="h-24 w-24 rounded-lg bg-sand-100" />}
                  <div className="text-sm">
                    <p className="text-base font-semibold text-ink-900">{p.label_name ?? 'No name'}</p>
                    <p className="text-stone-600">Received {p.received_at ? shortDay(p.received_at) : '—'}{age >= 1 ? ` (${age} day${age === 1 ? '' : 's'} ago)` : ''} · <span className="capitalize">{p.size_class}</span>{p.weight_lbs ? `, ${p.weight_lbs} lb` : ''}{p.shelf ? ` · shelf ${p.shelf}` : ''}</p>
                    {p.tracking && <p className="font-mono text-xs text-stone-500">{p.carrier ? `${carrierLabel[p.carrier] ?? p.carrier} ` : ''}{p.tracking}</p>}
                    {p.note && <p className="italic text-stone-600">{p.note}</p>}
                    {age >= 30 && <p className="mt-1 font-semibold text-red-700">Over 30 days: return to sender.</p>}
                    {suggestions[i].length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="text-xs text-stone-500">Possible:</span>
                        {suggestions[i].map((o) => (
                          <form key={o.id} action={matchPackage}>
                            <input type="hidden" name="package_id" value={p.id} />
                            <input type="hidden" name="code" value={o.ship_code} />
                            <button className="btn-outline btn-sm" title={`Match to ${o.student_first_name} ${o.student_last_name}`}>{o.student_first_name} {o.student_last_name} · {o.ship_code}</button>
                          </form>
                        ))}
                      </div>
                    )}
                    <Link href={`/admin/packages?q=${encodeURIComponent(p.label_name ?? '')}#find`} className="mt-1 inline-block font-semibold text-pbp-700">Search for this name</Link>
                  </div>
                  <div className="space-y-2">
                    <form action={matchPackage} className="flex gap-1">
                      <input type="hidden" name="package_id" value={p.id} />
                      <input name="code" required placeholder="SA-48213" aria-label="Ship Ahead code" className="input min-h-9 w-32 px-2 py-1 font-mono" />
                      <button className="btn-dark btn-sm">Match</button>
                    </form>
                    <form action={returnPackage}>
                      <input type="hidden" name="package_id" value={p.id} />
                      <button className="btn-outline btn-sm">Returned to sender</button>
                    </form>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className="panel mt-8">
        <h2 className="h3">Latest received</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="tbl">
            <thead><tr><th>Received</th><th>Code</th><th>Student</th><th>Package</th><th>Shelf</th><th>Matched by</th></tr></thead>
            <tbody>
              {(latest ?? []).map((p) => {
                const o = p.orders as unknown as { id: string; ship_code: string; order_number: number; student_first_name: string; student_last_name: string } | null
                return (
                  <tr key={p.id}>
                    <td className="whitespace-nowrap">{p.received_at ? shortDay(p.received_at) : '—'}</td>
                    <td className="font-mono text-xs">{o?.ship_code}</td>
                    <td>{o ? <Link href={`/admin/orders/${o.id}`} className="font-semibold text-pbp-700">{o.student_first_name} {o.student_last_name}</Link> : '—'}</td>
                    <td className="capitalize">{p.size_class}{p.weight_lbs ? `, ${p.weight_lbs} lb` : ''}</td>
                    <td className="font-mono text-xs">{p.shelf ?? '—'}</td>
                    <td className={p.matched_by === 'name' ? 'font-semibold text-red-700' : ''}>{p.matched_by ?? '—'}</td>
                  </tr>
                )
              })}
              {!latest?.length && <tr><td colSpan={6} className="text-stone-500">No packages yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}
