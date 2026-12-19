import Link from 'next/link'
import { serverClient } from '@/lib/supabase/server'
import { money, shortDay } from '@/lib/format'
import { carrierLabel } from '@/lib/shipahead'
import { seasonsWithShipAhead, shipAheadReport } from '@/lib/shipReport'
import PrintButton from '../delivery/PrintButton'

export const metadata = { title: 'Ship Ahead season report' }

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '—')

function Tally({ title, rows, total, label = cap }: { title: string; rows: [string, number][]; total: number; label?: (k: string) => string }) {
  return (
    <div>
      <h3 className="font-bold text-ink-900">{title}</h3>
      {!rows.length ? <p className="text-sm text-stone-500">None.</p> : (
        <table className="tbl mt-2"><tbody>
          {rows.slice(0, 8).map(([k, n]) => <tr key={k}><td>{label(k)}</td><td className="text-right">{n}</td><td className="w-14 text-right text-stone-500">{pct(n, total)}</td></tr>)}
        </tbody></table>
      )}
    </div>
  )
}

const Stat = ({ k, v, note }: { k: string; v: string; note?: string }) => (
  <div className="rounded-xl border border-stone-200 bg-white p-4"><p className="text-sm text-stone-600">{k}</p><p className="mt-1 text-2xl font-bold text-ink-900">{v}</p>{note && <p className="text-xs text-stone-500">{note}</p>}</div>
)

export default async function SeasonReport({ searchParams }: { searchParams: Promise<{ season?: string }> }) {
  const sp = await searchParams
  const sb = (await serverClient())!
  const seasons = await seasonsWithShipAhead(sb)
  const season = sp.season && seasons.includes(sp.season) ? sp.season : seasons[0]
  if (!season) return <><h1 className="h2">Ship Ahead season report</h1><p className="mt-3 text-stone-600">No Ship Ahead orders yet.</p></>
  const r = await shipAheadReport(sb, season)
  const totals = r.money.reduce((t, m) => ({ collected: t.collected + m.collected, due: t.due + m.due, waived: t.waived + m.waived, refunded: t.refunded + m.refunded }), { collected: 0, due: 0, waived: 0, refunded: 0 })

  return (
    <>
      <div className="no-print">
        <Link href="/admin/ship-ahead" className="text-sm font-semibold text-pbp-700">← Ship Ahead</Link>
      </div>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h2">Ship Ahead {season} season</h1>
          <p className="text-stone-600">Paid orders only. Collected includes the card price for card payments; due and waived are ACH amounts.</p>
        </div>
        <div className="no-print flex gap-2">
          {seasons.length > 1 && <nav className="flex gap-1">{seasons.map((s) => <Link key={s} href={`?season=${s}`} className={`rounded-full border px-3 py-1 text-sm font-semibold ${s === season ? 'border-ink-900 bg-ink-900 text-white' : 'border-stone-300'}`}>{s}</Link>)}</nav>}
          <a href={`/api/admin/ship-ahead-report?season=${season}`} className="btn-outline btn-sm">Orders CSV</a>
          <PrintButton />
        </div>
      </div>

      <section className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat k="Orders" v={String(r.orders.sold)} note={`${r.orders.unpaid} unpaid · ${r.orders.cancelled} cancelled`} />
        <Stat k="Collected" v={money(totals.collected)} note={totals.refunded ? `after ${money(totals.refunded)} refunded` : undefined} />
        <Stat k="Still due" v={money(totals.due)} note={totals.waived ? `${money(totals.waived)} waived` : undefined} />
        <Stat k="Packages received" v={String(r.packages.received)} note={`${r.packages.perOrder.toFixed(1)} per order`} />
      </section>

      <section className="panel mt-6">
        <h2 className="h3">Money by type</h2>
        <table className="tbl mt-3">
          <thead><tr><th>Type</th><th className="text-right">Charges</th><th className="text-right">Collected</th><th className="text-right">Due</th><th className="text-right">Waived</th><th className="text-right">Refunded</th></tr></thead>
          <tbody>
            {r.money.filter((m) => m.count).map((m) => (
              <tr key={m.kind}><td>{m.label}</td><td className="text-right">{m.count}</td><td className="text-right">{money(m.collected)}</td><td className="text-right">{money(m.due)}</td><td className="text-right">{money(m.waived)}</td><td className="text-right">{money(m.refunded)}</td></tr>
            ))}
            <tr className="font-bold"><td>Total</td><td /><td className="text-right">{money(totals.collected)}</td><td className="text-right">{money(totals.due)}</td><td className="text-right">{money(totals.waived)}</td><td className="text-right">{money(totals.refunded)}</td></tr>
          </tbody>
        </table>
      </section>

      <section className="panel mt-6 grid gap-6 md:grid-cols-2">
        <div>
          <h2 className="h3">Orders</h2>
          <ul className="mt-3 space-y-1 text-stone-700">
            <li>{r.orders.upgrades} moved up a tier</li>
            <li>{r.orders.overTier} went over their tier ({pct(r.orders.overTier, r.orders.sold)})</li>
            <li>{r.orders.noPackages} got no packages</li>
            <li>{r.orders.fullyDelivered} fully delivered · {r.orders.waitingDelivery} with packages still at the warehouse</li>
          </ul>
        </div>
        <Tally title="Tiers" rows={r.orders.byTier} total={r.orders.sold} />
      </section>

      <section className="panel mt-6">
        <h2 className="h3">Packages</h2>
        <p className="mt-1 text-stone-700">{r.packages.late} arrived after the deadline · {r.packages.afterDelivery} after delivery · {r.packages.neverArrived} tracking number{r.packages.neverArrived === 1 ? '' : 's'} never arrived · {r.packages.unmatchedNow} unmatched now · {r.packages.returned} returned to sender</p>
        <div className="mt-4 grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          <Tally title="Size" rows={r.packages.bySize} total={r.packages.received} />
          <Tally title="Carrier" rows={r.packages.byCarrier} total={r.packages.received} label={(k) => carrierLabel[k] ?? cap(k)} />
          <Tally title="Store" rows={r.packages.byRetailer} total={r.packages.received} />
          <Tally title="Matched by" rows={r.packages.matchedBy} total={r.packages.received} />
        </div>
      </section>

      <section className="panel mt-6">
        <h2 className="h3">Delivery</h2>
        <p className="mt-1 text-stone-700">{r.delivery.stops} stop{r.delivery.stops === 1 ? '' : 's'} delivered with {r.delivery.packages} packages · {r.delivery.noShows} no-show{r.delivery.noShows === 1 ? '' : 's'} ({r.delivery.ordersWithNoShow} order{r.delivery.ordersWithNoShow === 1 ? '' : 's'}) · {r.delivery.secondTrips} order{r.delivery.secondTrips === 1 ? '' : 's'} needed a second trip</p>
        {r.delivery.byDay.length > 0 && (
          <table className="tbl mt-3">
            <thead><tr><th>Day</th><th className="text-right">Stops</th><th className="text-right">Packages</th><th className="text-right">No-shows</th></tr></thead>
            <tbody>{r.delivery.byDay.map(([d, x]) => <tr key={d}><td>{shortDay(d)}</td><td className="text-right">{x.stops}</td><td className="text-right">{x.packages}</td><td className="text-right">{x.noShows}</td></tr>)}</tbody>
          </table>
        )}
      </section>
    </>
  )
}
