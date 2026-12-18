import Link from 'next/link'
import { serverClient } from '@/lib/supabase/server'
import { shortDay } from '@/lib/format'
import { signPhotos } from '@/lib/photos'
import { carrierLabel } from '@/lib/shipahead'
import { matchPackage, returnPackage } from '../actions'

// Ship Ahead packages: the unmatched queue first, then the latest packages received.

const DAY = 86400000

export default async function AdminPackages() {
  const sb = (await serverClient())!
  const [{ data: unmatched }, { data: latest }, { count: today }] = await Promise.all([
    sb.from('ship_packages').select('*').eq('status', 'unmatched').order('received_at'),
    sb.from('ship_packages').select('id, received_at, size_class, weight_lbs, shelf, matched_by, tracking, carrier, orders(id, ship_code, order_number, student_first_name, student_last_name)').in('status', ['received', 'on_truck', 'delivered']).order('received_at', { ascending: false }).limit(50),
    sb.from('ship_packages').select('id', { count: 'exact', head: true }).neq('status', 'expected').gte('received_at', new Date(Date.now() - DAY).toISOString()),
  ])
  const urls = await signPhotos(sb, 'intake-photos', (unmatched ?? []).flatMap((p) => p.photos ?? []))

  return (
    <>
      <h1 className="h2">Ship Ahead packages</h1>
      <p className="mt-1 text-stone-600">{today ?? 0} received in the last 24 hours · {unmatched?.length ?? 0} unmatched. Crew receives packages in <Link href="/crew" className="font-semibold text-pbp-700">Crew mode</Link>.</p>

      <section className="panel mt-8">
        <h2 className="h3">Unmatched ({unmatched?.length ?? 0})</h2>
        <p className="hint mt-1">Search orders by the name on the label, then enter the student’s Ship Ahead code. After 30 days unmatched, return the package to the sender.</p>
        {!unmatched?.length ? <p className="mt-3 text-stone-600">Nothing to match.</p> : (
          <ul className="mt-4 space-y-4">
            {unmatched.map((p) => {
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
                    <Link href={`/admin/orders?q=${encodeURIComponent((p.label_name ?? '').split(' ').at(-1) ?? '')}`} className="mt-1 inline-block font-semibold text-pbp-700">Search orders for this name</Link>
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
