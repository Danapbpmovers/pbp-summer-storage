import { NextResponse } from 'next/server'
import { orderAccess } from '@/lib/access'
import { afterPackageMatched } from '@/lib/packages'
import { carrierFor, parseTrackingList } from '@/lib/shipahead'
import { adminClient } from '@/lib/supabase/server'
import { startTracking, statusColumns } from '@/lib/tracking'

// Tracking numbers a family enters before packages arrive. Each becomes an "expected" package that
// the crew's scan matches on its own. A number for a package already sitting unmatched at the
// warehouse matches it right away. POST {orderId, text, retailer?, description?} adds;
// POST {orderId, remove: packageId} removes one that hasn't arrived.

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })
const OPEN = ['pending_payment', 'confirmed', 'scheduled', 'received', 'in_storage', 'delivery_requested', 'out_for_delivery']
const MAX_PER_CALL = 50
const MAX_EXPECTED = 150

export async function POST(req: Request) {
  const db = adminClient()
  if (!db) return bad('Not connected.', 503)
  const b = await req.json().catch(() => ({}))
  const access = await orderAccess(String(b.orderId ?? ''))
  if (!access) return bad('Order not found.', 404)
  if (!access.canPay && !access.canSchedule) return bad('You don’t have permission to change this order.', 403)
  const { data: order } = await db.from('orders').select('id, campus_id, service, status').eq('id', access.order.id).single()
  if (!order || order.service !== 'ship_ahead') return bad('Tracking numbers are for Ship Ahead orders.')

  if (b.remove) {
    const { data } = await db.from('ship_packages').delete().eq('id', String(b.remove)).eq('order_id', order.id).eq('status', 'expected').select('id').maybeSingle()
    if (!data) return bad('That package has already arrived, or was removed.')
    return NextResponse.json({ ok: true })
  }

  if (!OPEN.includes(order.status)) return bad('This order is closed. Contact us about new packages.')
  const { valid, invalid } = parseTrackingList(String(b.text ?? ''))
  if (!valid.length) return bad(invalid.length ? `“${invalid[0]}” doesn’t look like a tracking number.` : 'Paste at least one tracking number.')
  if (valid.length > MAX_PER_CALL) return bad(`Add up to ${MAX_PER_CALL} at a time.`)
  const { count } = await db.from('ship_packages').select('id', { count: 'exact', head: true }).eq('order_id', order.id).eq('status', 'expected')
  if ((count ?? 0) + valid.length > MAX_EXPECTED) return bad('That’s more packages than we can expect for one student. Contact us.')

  const retailer = String(b.retailer ?? '').trim().slice(0, 40) || null
  const description = String(b.description ?? '').trim().slice(0, 120) || null
  const result = { added: [] as string[], matched: [] as string[], already: [] as string[], elsewhere: [] as string[], invalid }

  for (const tracking of valid) {
    const { data: existing } = await db.from('ship_packages').select('id, order_id, status, weight_lbs, size_class').eq('tracking', tracking).maybeSingle()
    if (existing?.order_id === order.id) { result.already.push(tracking); continue }
    if (existing && existing.status === 'unmatched') {
      // Already at the warehouse without a code: the tracking number ties it to this order.
      const { data: claimed } = await db.from('ship_packages').update({
        order_id: order.id, campus_id: order.campus_id, status: 'received', matched_by: 'tracking', matched_at: new Date().toISOString(),
        added_by: access.userId, retailer, description,
      }).eq('id', existing.id).eq('status', 'unmatched').select('id').maybeSingle()
      if (claimed) {
        await db.from('audit_events').insert({ actor_id: access.userId, action: 'package_match_tracking', entity: 'ship_packages', entity_id: existing.id, detail: { order_id: order.id, tracking } })
        await afterPackageMatched(db, order.id, existing.id, existing)
        result.matched.push(tracking)
        continue
      }
    }
    if (existing) { result.elsewhere.push(tracking); continue }

    const carrier = carrierFor(tracking)
    const { data: row, error } = await db.from('ship_packages').insert({
      order_id: order.id, campus_id: order.campus_id, status: 'expected', tracking, carrier, retailer, description, added_by: access.userId,
    }).select('id').single()
    if (error || !row) { result.elsewhere.push(tracking); continue }
    result.added.push(tracking)
    const status = await startTracking(tracking, carrier)
    if (status) await db.from('ship_packages').update(statusColumns(status)).eq('id', row.id)
  }
  return NextResponse.json(result)
}
