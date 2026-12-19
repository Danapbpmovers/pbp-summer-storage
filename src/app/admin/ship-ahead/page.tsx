import Link from 'next/link'
import { serverClient } from '@/lib/supabase/server'
import { money, shortDay } from '@/lib/format'
import { carrierLabel } from '@/lib/shipahead'
import { orderStatusLabel } from '@/lib/types'

// Ship Ahead office dashboard: what arrived, what's missing, and which orders need attention.

const DAY = 86400000
const TIER_NAMES: Record<string, string> = { ship_ahead_tier_10: 'Starter', ship_ahead_tier_20: 'Standard', ship_ahead_tier_35: 'Max' }
const TZ = 'America/New_York'
const FILTERS = { all: 'All', over: 'Over their tier', near: 'Near their limit', none: 'No packages yet', fees: 'Fees due' } as const
type Filter = keyof typeof FILTERS

/** Midnight in Boston, n days ago, as an ISO instant. */
function startOfDay(daysAgo: number) {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - daysAgo * DAY))
  const noonUtc = new Date(`${ymd}T12:00:00Z`)
  const offsetH = 12 - Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(noonUtc))
  return { ymd, iso: new Date(new Date(`${ymd}T00:00:00Z`).getTime() + offsetH * 3600_000).toISOString() }
}

export default async function ShipAheadDashboard({ searchParams }: { searchParams: Promise<{ f?: string; q?: string }> }) {
  const sp = await searchParams
  const filter: Filter = sp.f && sp.f in FILTERS ? (sp.f as Filter) : 'all'
  const q = (sp.q ?? '').replace(/[%,()]/g, '').trim().slice(0, 60)
  const sb = (await serverClient())!
  const days = Array.from({ length: 15 }, (_, i) => startOfDay(14 - i))

  let ordersQ = sb.from('ship_ahead_order_stats').select('*').neq('status', 'cancelled')
  if (q) ordersQ = /^sa/i.test(q) ? ordersQ.ilike('ship_code', `%${q.replace(/^sa-?/i, '')}%`) : ordersQ.or(`student_last_name.ilike.%${q}%,student_first_name.ilike.%${q}%`)
  const [{ data: orders }, { count: unmatched }, { data: notScanned }, ...dayCounts] = await Promise.all([
    ordersQ.order('created_at', { ascending: false }).limit(1000),
    sb.from('ship_packages').select('id', { count: 'exact', head: true }).eq('status', 'unmatched'),
    sb.from('ship_packages').select('id, tracking, carrier, carrier_delivered_at, retailer, orders(id, ship_code, student_first_name, student_last_name)')
      .eq('status', 'expected').eq('carrier_status', 'delivered').order('carrier_delivered_at').limit(100),
    ...days.slice(0, -1).map((d, i) => sb.from('ship_packages').select('id', { count: 'exact', head: true }).not('status', 'in', '(expected,returned)')
      .gte('received_at', d.iso).lt('received_at', days[i + 1].iso)),
    sb.from('ship_packages').select('id', { count: 'exact', head: true }).not('status', 'in', '(expected,returned)').gte('received_at', days.at(-1)!.iso),
  ])
  const perDay = days.map((d, i) => ({ ymd: d.ymd, n: dayCounts[i]?.count ?? 0 }))
  const all = orders ?? []
  const over = all.filter((o) => o.ship_included != null && o.received > o.ship_included)
  const near = all.filter((o) => o.ship_included != null && o.received >= o.ship_included - 2 && o.received <= o.ship_included)
  const shown = { all, over, near, none: all.filter((o) => !o.received), fees: all.filter((o) => o.open_fee_cents > 0 || o.failed_charges > 0) }[filter]
  const totals = {
    today: perDay.at(-1)!.n,
    week: perDay.slice(-7).reduce((a, d) => a + d.n, 0),
    expected: all.reduce((a, o) => a + o.expected, 0),
    fees: all.reduce((a, o) => a + o.open_fee_cents, 0),
    failed: all.reduce((a, o) => a + o.failed_charges, 0),
  }
  const peak = Math.max(1, ...perDay.map((d) => d.n))
  const tiles: [string, string | number, string?][] = [
    ['Received today', totals.today], ['Last 7 days', totals.week], ['Unmatched', unmatched ?? 0, '/admin/packages'],
    ['On the way', totals.expected], ['Carrier delivered, not scanned', notScanned?.length ?? 0, '#not-scanned'],
    ['Orders over their tier', over.length, '?f=over'], ['Fees not yet paid', money(totals.fees), '?f=fees'], ['Failed charges', totals.failed, '?f=fees'],
  ]

  return (
    <>
      <h1 className="h2">Ship Ahead</h1>
      <p className="mt-1 text-stone-600">{all.length} order{all.length === 1 ? '' : 's'} · days are Boston time. Receive packages in <Link href="/crew" className="font-semibold text-pbp-700">Crew mode</Link>; match strays in <Link href="/admin/packages" className="font-semibold text-pbp-700">Ship Ahead packages</Link>. Move-in trucks: <Link href="/admin/ship-ahead/delivery" className="font-semibold text-pbp-700">delivery lists</Link>. Totals for the year: <Link href="/admin/ship-ahead/report" className="font-semibold text-pbp-700">season report</Link>.</p>

      <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map(([label, value, href]) => {
          const body = <><dt className="text-sm text-stone-600">{label}</dt><dd className="mt-1 text-2xl font-semibold text-ink-900">{value}</dd></>
          return href ? <Link key={label} href={href} className="panel block hover:border-ink-900">{body}</Link> : <div key={label} className="panel">{body}</div>
        })}
      </dl>

      <section className="panel mt-8" aria-labelledby="per-day">
        <h2 id="per-day" className="h3">Packages received per day</h2>
        <div className="mt-4 flex h-32 items-end gap-1.5" role="img" aria-label={perDay.map((d) => `${d.ymd}: ${d.n}`).join(', ')}>
          {perDay.map((d) => (
            <div key={d.ymd} className="flex flex-1 flex-col items-center justify-end gap-1">
              <span className="text-xs text-stone-600">{d.n || ''}</span>
              <div className="w-full rounded-t bg-ink-900" style={{ height: `${(d.n / peak) * 96}px` }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-1.5 text-[11px] text-stone-500">
          {perDay.map((d, i) => <span key={d.ymd} className="flex-1 text-center">{i % 2 === 0 ? `${Number(d.ymd.slice(5, 7))}/${Number(d.ymd.slice(8))}` : ''}</span>)}
        </div>
      </section>

      <section id="not-scanned" className="panel mt-8">
        <h2 className="h3">Carrier says delivered, not scanned ({notScanned?.length ?? 0})</h2>
        <p className="hint mt-1">Tracking numbers families entered that the carrier marked delivered. Look for them on the dock and in the unmatched queue. After a day, the family gets one email saying we’re checking.</p>
        {!notScanned?.length ? <p className="mt-3 text-stone-600">None.</p> : (
          <div className="mt-3 overflow-x-auto">
            <table className="tbl">
              <thead><tr><th>Delivered</th><th>Tracking</th><th>Store</th><th>Code</th><th>Student</th></tr></thead>
              <tbody>
                {notScanned.map((p) => {
                  const o = p.orders as unknown as { id: string; ship_code: string; student_first_name: string; student_last_name: string } | null
                  const late = p.carrier_delivered_at && Date.now() - new Date(p.carrier_delivered_at).getTime() > DAY
                  return (
                    <tr key={p.id}>
                      <td className={`whitespace-nowrap ${late ? 'font-semibold text-red-700' : ''}`}>{p.carrier_delivered_at ? shortDay(p.carrier_delivered_at) : '—'}</td>
                      <td className="font-mono text-xs">{p.carrier && p.carrier !== 'other' ? `${carrierLabel[p.carrier]} ` : ''}{p.tracking}</td>
                      <td>{p.retailer ?? '—'}</td>
                      <td className="font-mono text-xs">{o?.ship_code}</td>
                      <td>{o ? <Link href={`/admin/orders/${o.id}`} className="font-semibold text-pbp-700">{o.student_first_name} {o.student_last_name}</Link> : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel mt-8" aria-labelledby="orders">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="orders" className="h3">Orders</h2>
          <form className="flex gap-2">
            {filter !== 'all' && <input type="hidden" name="f" value={filter} />}
            <input name="q" defaultValue={q} placeholder="Name or SA- code" aria-label="Search orders" className="input max-w-xs" />
            <button className="btn-outline btn-sm">Search</button>
          </form>
        </div>
        <nav className="mt-3 flex flex-wrap gap-2 text-sm" aria-label="Filter orders">
          {(Object.keys(FILTERS) as Filter[]).map((k) => (
            <Link key={k} href={`?f=${k}${q ? `&q=${encodeURIComponent(q)}` : ''}`} aria-current={k === filter ? 'page' : undefined}
              className={`rounded-full border px-3 py-1 font-semibold ${k === filter ? 'border-ink-900 bg-ink-900 text-white' : 'border-stone-300 text-stone-700'}`}>
              {FILTERS[k]} ({{ all, over, near, none: all.filter((o) => !o.received), fees: all.filter((o) => o.open_fee_cents > 0 || o.failed_charges > 0) }[k].length})
            </Link>
          ))}
        </nav>
        <div className="mt-3 overflow-x-auto">
          <table className="tbl">
            <thead><tr><th>Code</th><th>Student</th><th>Tier</th><th className="text-right">Received</th><th className="text-right">On the way</th><th>Last package</th><th className="text-right">Fees due</th><th>Status</th></tr></thead>
            <tbody>
              {shown.map((o) => {
                const isOver = o.ship_included != null && o.received > o.ship_included
                return (
                  <tr key={o.id}>
                    <td className="font-mono text-xs">{o.ship_code}</td>
                    <td><Link href={`/admin/orders/${o.id}`} className="font-semibold text-pbp-700">{o.student_first_name} {o.student_last_name}</Link></td>
                    <td>{o.ship_tier ? TIER_NAMES[o.ship_tier] ?? o.ship_tier : 'Per item (old)'}</td>
                    <td className={`text-right ${isOver ? 'font-semibold text-red-700' : ''}`}>{o.received}{o.ship_included != null ? ` / ${o.ship_included}` : ''}</td>
                    <td className="text-right">{o.expected || ''}{o.carrier_delivered ? <span className="block text-xs text-red-700">{o.carrier_delivered} delivered, not scanned</span> : null}</td>
                    <td className="whitespace-nowrap">{o.last_received_at ? shortDay(o.last_received_at) : '—'}</td>
                    <td className="text-right">{o.open_fee_cents ? money(o.open_fee_cents) : ''}{o.failed_charges ? <span className="block text-xs text-red-700">{o.failed_charges} failed</span> : null}</td>
                    <td>{orderStatusLabel(o.status, 'ship_ahead')}</td>
                  </tr>
                )
              })}
              {!shown.length && <tr><td colSpan={8} className="text-stone-500">No orders here.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}
