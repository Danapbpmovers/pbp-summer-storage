import Link from 'next/link'
import { getSession, isManagerRole, serverClient } from '@/lib/supabase/server'
import { phoneText, todayIso, windowStartHour } from '@/lib/format'
import { setTruck, textStops } from '../../actions'
import PrintButton from './PrintButton'

// Truck lists for a Ship Ahead delivery day: stops by window and hall, with package counts and shelf
// spots for pulling carts, and flags for anything that will hold a stop up.

const LIVE = ['requested', 'scheduled']
const dayLabel = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
export default async function DeliveryLists({ searchParams }: { searchParams: Promise<{ date?: string; truck?: string; sent?: string; error?: string }> }) {
  const [sp, session] = await Promise.all([searchParams, getSession()])
  const canText = isManagerRole(session?.profile?.role)
  const sb = (await serverClient())!
  const { data: slots } = await sb.from('slots').select('id, date, window_label, capacity, booked').eq('service', 'ship_ahead').order('date')
  const dates = [...new Set((slots ?? []).map((s) => s.date))]
  const today = todayIso()
  const date = sp.date && dates.includes(sp.date) ? sp.date : dates.find((d) => d >= today) ?? dates.at(-1)
  const daySlots = (slots ?? []).filter((s) => s.date === date)

  const { data: appts } = daySlots.length
    ? await sb.from('appointments').select('id, order_id, window_label, hall, contact_name, contact_phone, truck, status, orders(ship_code, student_first_name, student_last_name, ship_included)')
      .in('slot_id', daySlots.map((s) => s.id)).in('status', ['requested', 'scheduled', 'completed', 'missed'])
    : { data: [] }
  const { data: pkgs } = appts?.length
    ? await sb.from('ship_packages').select('order_id, status, shelf, size_class').in('order_id', appts.map((a) => a.order_id)).in('status', ['expected', 'received', 'on_truck', 'delivered'])
    : { data: [] }
  const trucks = [...new Set((appts ?? []).map((a) => a.truck).filter(Boolean))] as string[]
  const stops = (appts ?? []).filter((a) => !sp.truck || a.truck === sp.truck).map((a) => {
    const o = a.orders as unknown as { ship_code: string; student_first_name: string; student_last_name: string }
    const mine = (pkgs ?? []).filter((p) => p.order_id === a.order_id)
    const count = (st: string) => mine.filter((p) => p.status === st).length
    return {
      ...a, o, onShelf: count('received'), onTruck: count('on_truck'), delivered: count('delivered'), expected: count('expected'),
      big: mine.filter((p) => p.status !== 'expected' && (p.size_class === 'large' || p.size_class === 'oversize')).length,
      shelves: [...new Set(mine.filter((p) => p.status === 'received' || p.status === 'on_truck').map((p) => p.shelf).filter(Boolean))].sort() as string[],
    }
  }).sort((x, y) => windowStartHour(x.window_label) - windowStartHour(y.window_label) || (x.hall ?? '~').localeCompare(y.hall ?? '~'))
  const windows = [...new Set(daySlots.sort((a, b) => windowStartHour(a.window_label) - windowStartHour(b.window_label)).map((s) => s.window_label))]
  const total = stops.reduce((n, s) => n + s.onShelf + s.onTruck, 0)
  const openStops = stops.filter((x) => LIVE.includes(x.status)).length

  return (
    <>
      <div className="no-print">
        <Link href="/admin/ship-ahead" className="text-sm font-semibold text-pbp-700">← Ship Ahead</Link>
        <h1 className="h2 mt-2">Delivery lists</h1>
        {!dates.length ? <p className="mt-3 text-stone-600">No Ship Ahead delivery windows yet. Add them in Dates &amp; capacity.</p> : (
          <nav className="mt-4 flex flex-wrap gap-2 text-sm" aria-label="Delivery day">
            {dates.map((d) => {
              const n = (slots ?? []).filter((s) => s.date === d).reduce((a, s) => a + s.booked, 0)
              return <Link key={d} href={`?date=${d}`} aria-current={d === date ? 'page' : undefined} className={`rounded-full border px-3 py-1 font-semibold ${d === date ? 'border-ink-900 bg-ink-900 text-white' : 'border-stone-300 text-stone-700'}`}>{new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · {n}</Link>
            })}
          </nav>
        )}
        {trucks.length > 0 && (
          <nav className="mt-3 flex flex-wrap gap-2 text-sm" aria-label="Truck">
            {[null, ...trucks].map((t) => <Link key={t ?? 'all'} href={`?date=${date}${t ? `&truck=${encodeURIComponent(t)}` : ''}`} aria-current={(sp.truck ?? null) === t ? 'page' : undefined} className={`rounded-full border px-3 py-1 font-semibold ${(sp.truck ?? null) === t ? 'border-ink-900 bg-ink-900 text-white' : 'border-stone-300 text-stone-700'}`}>{t ?? 'All trucks'}</Link>)}
          </nav>
        )}
      </div>

      {date && (
        <section className="mt-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="h3 text-xl">{dayLabel(date)}{sp.truck ? ` · ${sp.truck}` : ''}</h2>
              <p className="text-stone-600">{stops.length} stop{stops.length === 1 ? '' : 's'} · {total} packages</p>
            </div>
            <PrintButton />
          </div>
          {sp.sent && <p role="status" className="no-print mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm font-semibold text-green-800">Sent to {sp.sent} stop{sp.sent === '1' ? '' : 's'}.</p>}
          {sp.error && <p role="alert" className="no-print mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{sp.error}</p>}
          {canText && openStops > 0 && (
            <details className="no-print mt-4 rounded-xl border border-stone-200 bg-white p-4">
              <summary className="cursor-pointer font-semibold text-ink-900">Text these stops</summary>
              <form action={textStops} className="mt-3 grid max-w-2xl gap-3">
                <input type="hidden" name="date" value={date} />
                {sp.truck && <input type="hidden" name="truck" value={sp.truck} />}
                <p className="text-sm text-stone-600">Goes to the person meeting the truck and to the family, for stops not yet delivered{sp.truck ? ` on ${sp.truck}` : ''}. Only numbers that agreed to texts get one. “PackStoreShip:” is added at the start.</p>
                <label className="label" htmlFor="bulk-window">Stops</label>
                <select id="bulk-window" name="window" className="input max-w-xs">
                  <option value="">All windows ({openStops})</option>
                  {windows.map((w) => { const n = stops.filter((x) => x.window_label === w && LIVE.includes(x.status)).length; return n ? <option key={w} value={w}>{w} ({n})</option> : null })}
                </select>
                <label className="label" htmlFor="bulk-msg">Message</label>
                <textarea id="bulk-msg" name="message" required minLength={5} maxLength={300} rows={3} className="input" placeholder="Our trucks are running about 30 minutes late today. We’ll text when we’re 15 minutes away." />
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="email" /> Also email each family</label>
                <button className="btn-dark w-fit">Send</button>
              </form>
            </details>
          )}
          {windows.map((w) => {
            const here = stops.filter((s) => s.window_label === w)
            const slot = daySlots.find((s) => s.window_label === w)
            return (
              <div key={w} className="mt-6 break-inside-avoid">
                <h3 className="font-bold text-ink-900">{w} <span className="font-normal text-stone-500">· {here.length} stop{here.length === 1 ? '' : 's'}{slot ? ` (${slot.booked}/${slot.capacity} booked)` : ''}</span></h3>
                {!here.length ? <p className="text-sm text-stone-500">No stops.</p> : (
                  <div className="mt-2 overflow-x-auto rounded-xl border border-stone-200 bg-white">
                    <table className="tbl">
                      <thead><tr><th>Hall</th><th>Code</th><th>Student</th><th className="text-right">Packages</th><th>Shelves</th><th>Meet</th><th className="no-print">Truck</th><th>Check</th></tr></thead>
                      <tbody>
                        {here.map((s) => (
                          <tr key={s.id}>
                            <td className={s.hall ? 'font-semibold' : 'font-semibold text-red-700'}>{s.hall ?? 'No hall'}</td>
                            <td className="font-mono text-xs">{s.o.ship_code}</td>
                            <td><Link href={`/admin/orders/${s.order_id}`} className="font-semibold text-pbp-700">{s.o.student_first_name} {s.o.student_last_name}</Link></td>
                            <td className="text-right">{s.onShelf + s.onTruck}{s.big ? <span className="block text-xs text-stone-500">{s.big} large or oversize</span> : null}</td>
                            <td className="font-mono text-xs">{s.shelves.join(' ') || '—'}</td>
                            <td className="text-sm">{s.contact_name}<span className="block text-xs text-stone-500">{phoneText(s.contact_phone)}</span></td>
                            <td className="no-print">
                              <form action={setTruck} className="flex gap-1">
                                <input type="hidden" name="appt_id" value={s.id} />
                                <input name="truck" defaultValue={s.truck ?? ''} placeholder="Truck 1" aria-label="Truck" className="input min-h-8 w-24 px-2 py-1 text-sm" />
                                <button className="btn-outline btn-sm">Save</button>
                              </form>
                            </td>
                            <td className="text-xs">
                              {s.status === 'completed' ? <span className="font-semibold text-ok">Delivered {s.delivered}</span>
                                : s.status === 'missed' ? <span className="font-semibold text-stone-500">Missed</span>
                                : <>
                                    {s.onTruck > 0 && <span className="block">{s.onTruck} loaded</span>}
                                    {s.expected > 0 && <span className="block font-semibold text-red-700">{s.expected} not arrived</span>}
                                    {!s.onShelf && !s.onTruck && <span className="block font-semibold text-red-700">No packages</span>}
                                  </>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )
          })}
        </section>
      )}
    </>
  )
}
