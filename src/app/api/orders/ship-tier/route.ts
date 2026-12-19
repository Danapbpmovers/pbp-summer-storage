import { NextResponse } from 'next/server'
import { orderAccess } from '@/lib/access'
import { getCampusData } from '@/lib/campus'
import { priceText } from '@/config/site'
import { sendEmail } from '@/lib/notify'
import { shipTiers, tierShortName } from '@/lib/pricing'
import { adminClient } from '@/lib/supabase/server'

// Moves a Ship Ahead order up a tier. The difference becomes an open charge the family can pay
// on the order page; otherwise the daily job charges it to the saved payment method.

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })
const UPGRADABLE = ['pending_payment', 'confirmed', 'scheduled', 'received', 'in_storage', 'delivery_requested']

export async function POST(req: Request) {
  const db = adminClient()
  if (!db) return bad('Not connected.', 503)
  const b = await req.json().catch(() => ({}))
  const access = await orderAccess(String(b.orderId ?? ''))
  if (!access) return bad('Order not found.', 404)
  if (!access.canPay) return bad('You don’t have permission to change this order.', 403)

  const { data: order } = await db.from('orders').select('id, order_number, customer_id, campus_id, service, status, ship_tier, ship_included, campuses(slug), profiles(email)').eq('id', access.order.id).single()
  if (!order || order.service !== 'ship_ahead' || !order.ship_tier) return bad('This order doesn’t have a Ship Ahead tier.')
  if (!UPGRADABLE.includes(order.status)) return bad('This order can’t change tiers anymore. Please contact us.')
  const data = await getCampusData((order.campuses as unknown as { slug: string }).slug)
  const tiers = shipTiers(data?.fees ?? [])
  const current = tiers.find((t) => t.code === order.ship_tier)
  const next = tiers.find((t) => t.code === String(b.tier ?? ''))
  if (!current || !next) return bad('Choose a tier.')
  if (next.included_qty <= current.included_qty) return bad('Choose a larger tier.')
  const diff = next.amount_cents - current.amount_cents
  if (diff <= 0) return bad('Choose a larger tier.')

  // Only move if the order is still on the tier the page showed (two clicks can't double-charge).
  const { data: moved } = await db.from('orders').update({ ship_tier: next.code, ship_included: next.included_qty, updated_at: new Date().toISOString() })
    .eq('id', order.id).eq('ship_tier', current.code).select('id').maybeSingle()
  if (!moved) return bad('Your tier just changed. Reload the page.', 409)
  const description = `Ship Ahead: move up from ${tierShortName(current.name)} to ${tierShortName(next.name)} (up to ${next.included_qty} packages)`
  await db.from('charges').insert({ order_id: order.id, customer_id: order.customer_id, description, amount_cents: diff, fee_code: 'ship_ahead_upgrade', status: 'open', payment_method: 'ach', created_by: access.userId })
  await db.from('audit_events').insert({ actor_id: access.userId, action: 'ship_tier_upgrade', entity: 'orders', entity_id: order.id, detail: { from: current.code, to: next.code, diff } })

  const email = (order.profiles as unknown as { email: string } | null)?.email
  if (email) await sendEmail(db, { customerId: order.customer_id, orderId: order.id, template: 'ship_ahead_upgrade', to: email, subject: `Order #${order.order_number}: moved up to ${tierShortName(next.name)}`, body: `${description}: ${priceText(diff)}.\n\nPay it on your order page, or we’ll charge your saved payment method within a day.` })
  return NextResponse.json({ ok: true })
}
