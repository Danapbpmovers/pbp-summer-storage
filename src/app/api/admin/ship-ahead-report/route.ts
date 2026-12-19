import { getSession, isStaffRole, serverClient } from '@/lib/supabase/server'
import { shipAheadReport } from '@/lib/shipReport'

const csv = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v)
  // Neutralize spreadsheet formulas and quote everything.
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`
}
const dollars = (c: number) => (c / 100).toFixed(2)

/** One row per Ship Ahead order in a season, for the end-of-season spreadsheet. */
export async function GET(req: Request) {
  const [sb, session] = await Promise.all([serverClient(), getSession()])
  if (!sb || !isStaffRole(session?.profile?.role)) return new Response('Not allowed', { status: 403 })
  const season = new URL(req.url).searchParams.get('season') ?? ''
  if (!/^\d{4}$/.test(season)) return new Response('Pick a season', { status: 400 })
  const r = await shipAheadReport(sb, season)
  const cols = ['order_number', 'code', 'student', 'status', 'tier', 'included', 'received', 'delivered', 'never_arrived', 'over_tier', 'collected', 'due', 'waived', 'deliveries', 'no_shows', 'last_delivery']
  const rows = r.rows.map((o) => [o.order_number, o.code, o.student, o.status, o.tier, o.included, o.received, o.delivered, o.expected, o.over,
    dollars(o.collected), dollars(o.due), dollars(o.waived), o.deliveries, o.noShows, o.lastDelivery].map(csv).join(','))
  return new Response([cols.join(','), ...rows].join('\n'), { headers: { 'content-type': 'text/csv', 'content-disposition': `attachment; filename="ship-ahead-${season}.csv"` } })
}
