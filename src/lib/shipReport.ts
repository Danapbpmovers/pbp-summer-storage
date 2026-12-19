import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'

// End-of-season Ship Ahead report: orders, money by fee type, packages and delivery results.
// Read with the signed-in staff member's client (RLS applies).

const PAGE = 1000 // Supabase returns at most 1,000 rows per request by default.

/** Every row of a query, page by page. */
async function all<T>(make: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make(from, from + PAGE - 1)
    if (error) throw new Error('Report query failed')
    out.push(...(data ?? []))
    if (!data || data.length < PAGE) return out
  }
}

/** Chunks of ids small enough for an `in (...)` filter in a URL. */
const chunks = <T,>(xs: T[], n = 150) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n))

async function byOrders<T>(ids: string[], make: (chunk: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const out: T[] = []
  for (const c of chunks(ids)) out.push(...await all<T>((from, to) => make(c, from, to)))
  return out
}

interface Order { id: string; order_number: number; ship_code: string | null; student_first_name: string; student_last_name: string; status: string; ship_tier: string | null; ship_included: number | null; created_at: string }
interface Charge { order_id: string; fee_code: string | null; amount_cents: number; card_fee_cents: number; status: string; refunded_cents: number }
interface Pkg { order_id: string | null; status: string; size_class: string | null; carrier: string | null; retailer: string | null; matched_by: string | null; fees: string[]; received_at: string | null }
interface Appt { order_id: string; status: string; date: string | null; package_count: number | null }

/** Fee categories, in report order. The booking charge has no fee code. */
export const FEE_KINDS = [
  ['tier', 'Tier sales'], ['ship_ahead_upgrade', 'Tier upgrades'], ['ship_ahead_extra', 'Extra packages'], ['ship_ahead_oversize', 'Oversize'],
  ['ship_ahead_late', 'Late packages'], ['ship_ahead_after_delivery', 'After delivery'], ['other', 'Other charges'],
] as const
const feeKind = (c: Charge) => (!c.fee_code ? 'tier' : FEE_KINDS.some(([k]) => k === c.fee_code) ? c.fee_code : 'other')

export interface MoneyRow { kind: string; label: string; collected: number; due: number; waived: number; refunded: number; count: number }
export interface OrderRow {
  order_number: number; code: string; student: string; status: string; tier: string; included: number; received: number; delivered: number
  expected: number; over: number; collected: number; due: number; waived: number; deliveries: number; noShows: number; lastDelivery: string
}

/** What a paid charge brought in: the card price when paid by card, less refunds. */
const paidNet = (c: Charge) => c.amount_cents + (c.card_fee_cents ?? 0) - c.refunded_cents

const LIVE_ORDER = (s: string) => !['reserved', 'pending_payment', 'cancelled'].includes(s)
const count = <T,>(xs: T[], key: (x: T) => string | null | undefined) => {
  const m = new Map<string, number>()
  for (const x of xs) { const k = key(x) || 'Not recorded'; m.set(k, (m.get(k) ?? 0) + 1) }
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}

export async function seasonsWithShipAhead(sb: SupabaseClient): Promise<string[]> {
  const { data } = await sb.from('orders').select('season').eq('service', 'ship_ahead').order('season', { ascending: false }).limit(1000)
  return [...new Set((data ?? []).map((r) => r.season as string))]
}

export async function shipAheadReport(sb: SupabaseClient, season: string) {
  const orders = await all<Order>((from, to) => sb.from('orders')
    .select('id, order_number, ship_code, student_first_name, student_last_name, status, ship_tier, ship_included, created_at')
    .eq('service', 'ship_ahead').eq('season', season).order('order_number').range(from, to))
  const ids = orders.map((o) => o.id)
  const [charges, pkgs, appts, strays] = await Promise.all([
    byOrders<Charge>(ids, (c, from, to) => sb.from('charges').select('order_id, fee_code, amount_cents, card_fee_cents, status, refunded_cents').in('order_id', c).range(from, to)),
    byOrders<Pkg>(ids, (c, from, to) => sb.from('ship_packages').select('order_id, status, size_class, carrier, retailer, matched_by, fees, received_at').in('order_id', c).range(from, to)),
    byOrders<Appt>(ids, (c, from, to) => sb.from('appointments').select('order_id, status, date, package_count').eq('kind', 'delivery').in('order_id', c).range(from, to)),
    // Packages never matched to an order: counted by the year they arrived.
    all<Pkg>((from, to) => sb.from('ship_packages').select('order_id, status, size_class, carrier, retailer, matched_by, fees, received_at')
      .is('order_id', null).gte('received_at', `${season}-01-01`).lt('received_at', `${Number(season) + 1}-01-01`).range(from, to)),
  ])

  const sold = orders.filter((o) => LIVE_ORDER(o.status))
  const soldIds = new Set(sold.map((o) => o.id))
  const arrived = pkgs.filter((p) => ['received', 'on_truck', 'delivered'].includes(p.status))

  // Money, for paid orders only (an unpaid booking isn't owed): collected is what was paid, card price
  // included, less refunds; due is open, processing or failed; waived is void.
  const money: MoneyRow[] = FEE_KINDS.map(([kind, label]) => ({ kind, label, collected: 0, due: 0, waived: 0, refunded: 0, count: 0 }))
  for (const c of charges.filter((x) => soldIds.has(x.order_id))) {
    const row = money.find((m) => m.kind === feeKind(c))!
    if (c.status === 'paid' || c.status === 'refunded') { row.collected += paidNet(c); row.refunded += c.refunded_cents; row.count++ }
    else if (['open', 'processing', 'failed'].includes(c.status)) { row.due += c.amount_cents; row.count++ }
    else if (c.status === 'void') { row.waived += c.amount_cents; row.count++ }
  }

  const rows: OrderRow[] = orders.map((o) => {
    const mine = pkgs.filter((p) => p.order_id === o.id)
    const got = mine.filter((p) => ['received', 'on_truck', 'delivered'].includes(p.status)).length
    const ch = charges.filter((c) => c.order_id === o.id)
    const ap = appts.filter((a) => a.order_id === o.id)
    const done = ap.filter((a) => a.status === 'completed').map((a) => a.date ?? '').sort()
    return {
      order_number: o.order_number, code: o.ship_code ?? '', student: `${o.student_first_name} ${o.student_last_name}`.trim(), status: o.status,
      tier: (o.ship_tier ?? '').replace('ship_ahead_tier_', ''), included: o.ship_included ?? 0, received: got,
      delivered: mine.filter((p) => p.status === 'delivered').length, expected: mine.filter((p) => p.status === 'expected').length,
      over: Math.max(0, got - (o.ship_included ?? 0)),
      collected: ch.filter((c) => c.status === 'paid' || c.status === 'refunded').reduce((n, c) => n + paidNet(c), 0),
      due: ch.filter((c) => ['open', 'processing', 'failed'].includes(c.status)).reduce((n, c) => n + c.amount_cents, 0),
      waived: ch.filter((c) => c.status === 'void').reduce((n, c) => n + c.amount_cents, 0),
      deliveries: done.length, noShows: ap.filter((a) => a.status === 'missed').length, lastDelivery: done.at(-1) ?? '',
    }
  })
  const soldRows = rows.filter((r) => LIVE_ORDER(r.status))

  const deliveriesDone = appts.filter((a) => a.status === 'completed' && soldIds.has(a.order_id))
  const byDay = new Map<string, { stops: number; packages: number; noShows: number }>()
  for (const a of appts) {
    if (!a.date || !['completed', 'missed'].includes(a.status)) continue
    const d = byDay.get(a.date) ?? { stops: 0, packages: 0, noShows: 0 }
    if (a.status === 'completed') { d.stops++; d.packages += a.package_count ?? 0 } else d.noShows++
    byDay.set(a.date, d)
  }

  return {
    season,
    orders: {
      sold: sold.length, unpaid: orders.filter((o) => ['reserved', 'pending_payment'].includes(o.status)).length,
      cancelled: orders.filter((o) => o.status === 'cancelled').length,
      byTier: count(sold, (o) => (o.ship_included ? `Up to ${o.ship_included} packages` : null)),
      upgrades: charges.filter((c) => c.fee_code === 'ship_ahead_upgrade' && c.status !== 'void').length,
      overTier: soldRows.filter((r) => r.over > 0).length,
      noPackages: soldRows.filter((r) => r.received === 0).length,
      fullyDelivered: soldRows.filter((r) => r.received > 0 && r.delivered === r.received).length,
      waitingDelivery: soldRows.filter((r) => r.received > r.delivered).length,
    },
    money,
    packages: {
      received: arrived.length,
      perOrder: sold.length ? arrived.length / sold.length : 0,
      bySize: count(arrived, (p) => p.size_class),
      byCarrier: count(arrived, (p) => p.carrier),
      byRetailer: count(arrived, (p) => p.retailer),
      matchedBy: count(arrived, (p) => p.matched_by),
      late: arrived.filter((p) => p.fees.includes('ship_ahead_late')).length,
      afterDelivery: arrived.filter((p) => p.fees.includes('ship_ahead_after_delivery')).length,
      neverArrived: pkgs.filter((p) => p.status === 'expected').length,
      unmatchedNow: strays.filter((p) => p.status === 'unmatched').length,
      returned: strays.filter((p) => p.status === 'returned').length + pkgs.filter((p) => p.status === 'returned').length,
    },
    delivery: {
      stops: deliveriesDone.length,
      packages: deliveriesDone.reduce((n, a) => n + (a.package_count ?? 0), 0),
      noShows: appts.filter((a) => a.status === 'missed').length,
      ordersWithNoShow: new Set(appts.filter((a) => a.status === 'missed').map((a) => a.order_id)).size,
      secondTrips: [...new Set(deliveriesDone.map((a) => a.order_id))].filter((id) => deliveriesDone.filter((a) => a.order_id === id).length > 1).length,
      byDay: [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    },
    rows,
  }
}
