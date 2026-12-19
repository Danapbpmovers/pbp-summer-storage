import { NextResponse } from 'next/server'
import { orderAccess } from '@/lib/access'
import { BOOKABLE_ORDER, LIVE_APPT, emailOwner, longDay, whereText } from '@/lib/delivery'
import { todayIso, phoneText } from '@/lib/format'
import { toE164 } from '@/lib/notify'
import { adminClient } from '@/lib/supabase/server'

// Ship Ahead curbside delivery booking. POST {orderId, slotId, hall?, contactName, contactPhone, smsOk}
// books or moves the window (and updates hall and contact); POST {orderId, cancel: true} frees it.

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })

export async function POST(req: Request) {
  const db = adminClient()
  if (!db) return bad('Not connected.', 503)
  const b = await req.json().catch(() => ({}))
  const access = await orderAccess(String(b.orderId ?? ''))
  if (!access) return bad('Order not found.', 404)
  if (!access.canSchedule) return bad('You don’t have permission to schedule this order.', 403)
  const { data: order } = await db.from('orders').select('id, campus_id, service, status, student_first_name, campuses(timezone)').eq('id', access.order.id).single()
  if (!order || order.service !== 'ship_ahead') return bad('This is for Ship Ahead orders.')
  if (!BOOKABLE_ORDER.includes(order.status)) return bad('This order can’t be scheduled now. Contact us.')
  const tz = (order.campuses as unknown as { timezone: string } | null)?.timezone ?? 'America/New_York'
  const today = todayIso(tz)

  const { data: current } = await db.from('appointments').select('id, slot_id, date').eq('order_id', order.id).eq('kind', 'delivery').in('status', LIVE_APPT).maybeSingle()

  if (b.cancel) {
    if (!current) return bad('No delivery is booked.')
    if (current.date && current.date <= today && !access.staff) return bad('It’s too late to cancel online. Call us.')
    await db.from('appointments').update({ status: 'cancelled' }).eq('id', current.id)
    if (current.slot_id) await db.rpc('release_slot', { p_slot: current.slot_id })
    await db.from('orders').update({ status: 'in_storage', updated_at: new Date().toISOString() }).eq('id', order.id).eq('status', 'delivery_requested')
    return NextResponse.json({ ok: true })
  }

  const contactName = String(b.contactName ?? '').trim().slice(0, 80)
  const contactPhone = toE164(String(b.contactPhone ?? ''))
  const hall = String(b.hall ?? '').trim().slice(0, 80) || null
  if (!contactName) return bad('Who will meet the truck?')
  if (!contactPhone) return bad('Enter a US mobile number for the person meeting the truck.')

  const { data: slot } = await db.from('slots').select('id, campus_id, date, window_label, capacity, booked').eq('id', String(b.slotId ?? '')).eq('service', 'ship_ahead').maybeSingle()
  if (!slot || slot.campus_id !== order.campus_id) return bad('Choose a delivery window.')
  if (!access.staff) {
    const { data: opens } = await db.from('calendar_windows').select('starts_on').eq('campus_id', order.campus_id).eq('key', 'ship_ahead_delivery_booking').maybeSingle()
    if (opens && today < opens.starts_on) return bad(`Delivery windows open ${longDay(opens.starts_on)}.`)
    if (slot.date <= today) return bad('Choose a window from tomorrow on.')
  }
  // The hall can wait, but not past 2 days before the window.
  const twoDays = new Date(new Date(`${today}T12:00:00Z`).getTime() + 2 * 86400_000).toISOString().slice(0, 10)
  if (!hall && slot.date <= twoDays) return bad('Enter the residence hall. It’s needed 2 days before delivery.')

  const fields = { hall, contact_name: contactName, contact_phone: contactPhone, contact_sms_ok: !!b.smsOk }
  const moving = !current || current.slot_id !== slot.id
  if (moving) {
    const { data: ok } = await db.rpc('book_slot', { p_slot: slot.id })
    if (!ok) return bad('That window just filled up. Choose another.', 409)
    if (current) {
      await db.from('appointments').update({ status: 'cancelled' }).eq('id', current.id)
      if (current.slot_id) await db.rpc('release_slot', { p_slot: current.slot_id })
    }
    await db.from('appointments').insert({ order_id: order.id, kind: 'delivery', slot_id: slot.id, date: slot.date, window_label: slot.window_label, status: 'scheduled', ...fields })
  } else {
    await db.from('appointments').update(fields).eq('id', current.id)
  }
  await db.from('orders').update({ status: 'delivery_requested', return_method: 'on_campus', return_hall: hall, updated_at: new Date().toISOString() })
    .eq('id', order.id).in('status', ['confirmed', 'scheduled', 'received', 'in_storage'])
  if (moving) {
    await emailOwner(db, order.id, 'ship_ahead_delivery_booked', `Ship Ahead delivery: ${longDay(slot.date)}, ${slot.window_label}`,
      `We’ll deliver ${order.student_first_name || 'your student'}’s packages on ${longDay(slot.date)}, ${slot.window_label}, ${whereText(hall)}. ${contactName} will meet the truck; we’ll text ${phoneText(contactPhone)} when we’re 15 minutes away.${hall ? '' : '\n\nAdd the residence hall at least 2 days before.'}\n\nWe hand everything over at the curb, so bring a cart or a few helpers for big orders.`)
  }
  return NextResponse.json({ ok: true })
}
