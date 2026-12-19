'use server'
import { CrewError, guard } from './result'
import { getSession, isStaffRole, serverClient, adminClient } from '@/lib/supabase/server'
import { normalizeTracking } from '@/lib/shipahead'
import { LIVE_APPT, emailOwner, textDelivery, whereText, type ApptForText } from '@/lib/delivery'
import { todayIso, windowStartHour } from '@/lib/format'

// Ship Ahead move-in delivery from the crew phone: load the truck, text the family, hand over.

async function crew() {
  const [sb, session] = await Promise.all([serverClient(), getSession()])
  const db = adminClient()
  if (!sb || !db || !session || !isStaffRole(session.profile?.role)) throw new CrewError('Not allowed')
  return { sb, db, session }
}

export interface StopPackage { id: string; tracking: string | null; size: string | null; shelf: string | null; status: string }
export interface Stop {
  apptId: string; orderId: string; code: string; student: string; hall: string | null; window: string
  contactName: string | null; contactPhone: string | null; status: string; truck: string | null
  nearTextAt: string | null; arrivedAt: string | null; packages: StopPackage[]; expected: number
}

const APPT_COLS = 'id, order_id, date, window_label, hall, contact_name, contact_phone, contact_sms_ok, status, truck, near_text_at, arrived_at'

/** Ship Ahead delivery days from today on, with the number of stops. */
async function deliveryDaysImpl(): Promise<{ date: string; stops: number }[]> {
  const { sb } = await crew()
  const { data } = await sb.from('slots').select('date, booked').eq('service', 'ship_ahead').gte('date', todayIso()).order('date')
  const m = new Map<string, number>()
  for (const s of data ?? []) m.set(s.date, (m.get(s.date) ?? 0) + s.booked)
  return [...m.entries()].map(([date, stops]) => ({ date, stops }))
}

/** Every stop on a day, by window then hall, with its packages. */
async function deliveryRunImpl(date: string): Promise<Stop[]> {
  const { sb } = await crew()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return []
  const { data: slots } = await sb.from('slots').select('id').eq('service', 'ship_ahead').eq('date', date)
  if (!slots?.length) return []
  const { data: appts } = await sb.from('appointments').select(`${APPT_COLS}, orders(ship_code, student_first_name, student_last_name)`)
    .in('slot_id', slots.map((s) => s.id)).in('status', [...LIVE_APPT, 'completed', 'missed'])
  if (!appts?.length) return []
  const { data: pkgs } = await sb.from('ship_packages').select('id, order_id, tracking, size_class, shelf, status')
    .in('order_id', appts.map((a) => a.order_id)).in('status', ['received', 'on_truck', 'delivered', 'expected'])
  return appts.map((a) => {
    const o = a.orders as unknown as { ship_code: string; student_first_name: string; student_last_name: string }
    const mine = (pkgs ?? []).filter((p) => p.order_id === a.order_id)
    return {
      apptId: a.id, orderId: a.order_id, code: o.ship_code, student: `${o.student_first_name} ${o.student_last_name}`.trim(), hall: a.hall, window: a.window_label ?? '',
      contactName: a.contact_name, contactPhone: a.contact_phone, status: a.status, truck: a.truck, nearTextAt: a.near_text_at, arrivedAt: a.arrived_at,
      packages: mine.filter((p) => p.status !== 'expected').map((p) => ({ id: p.id, tracking: p.tracking, size: p.size_class, shelf: p.shelf, status: p.status })).sort((x, y) => (x.shelf ?? '').localeCompare(y.shelf ?? '')),
      expected: mine.filter((p) => p.status === 'expected').length,
    }
  }).sort((x, y) => windowStartHour(x.window) - windowStartHour(y.window) || (x.hall ?? '').localeCompare(y.hall ?? '') || x.code.localeCompare(y.code))
}

async function liveAppt(sb: Awaited<ReturnType<typeof crew>>['sb'], apptId: string) {
  const { data } = await sb.from('appointments').select(APPT_COLS).eq('id', apptId).maybeSingle()
  if (!data || !LIVE_APPT.includes(data.status)) throw new CrewError('That delivery isn’t open anymore. Reload.')
  return data as ApptForText & { status: string; near_text_at: string | null; arrived_at: string | null }
}

/** Scan a package onto the truck: it must belong to one of the day's stops. */
async function loadByTrackingImpl(date: string, raw: string) {
  const { sb } = await crew()
  const tracking = normalizeTracking(raw)
  if (!tracking) throw new CrewError('That doesn’t look like a tracking number.')
  const { data: p } = await sb.from('ship_packages').select('id, order_id, status, shelf').eq('tracking', tracking).maybeSingle()
  if (!p?.order_id) throw new CrewError('No matched package with that tracking number.')
  const { data: slots } = await sb.from('slots').select('id').eq('service', 'ship_ahead').eq('date', date)
  const { data: appt } = await sb.from('appointments').select('id').eq('order_id', p.order_id).in('slot_id', (slots ?? []).map((s) => s.id)).in('status', LIVE_APPT).maybeSingle()
  if (!appt) throw new CrewError('This package’s order isn’t delivering on this day. Put it back on its shelf.')
  return setLoadedImpl(p.id, appt.id, true)
}

/** Tap a package on or off the truck. */
async function setLoadedImpl(packageId: string, apptId: string, loaded: boolean) {
  const { sb } = await crew()
  const appt = await liveAppt(sb, apptId)
  const { data } = await sb.from('ship_packages').update(loaded ? { status: 'on_truck', on_truck_at: new Date().toISOString(), delivery_id: apptId } : { status: 'received', on_truck_at: null, delivery_id: null })
    .eq('id', packageId).eq('order_id', appt.order_id).eq('status', loaded ? 'received' : 'on_truck').select('id').maybeSingle()
  if (!data) {
    if (!loaded) throw new CrewError('That package isn’t on the truck.')
    const { data: now } = await sb.from('ship_packages').select('status').eq('id', packageId).maybeSingle()
    throw new CrewError(now?.status === 'on_truck' ? 'Already on the truck.' : now?.status === 'expected' ? 'Not received yet: still with the carrier.' : now?.status === 'delivered' ? 'Already delivered.' : 'That package can’t be loaded. Reload.')
  }
  if (loaded) await sb.from('orders').update({ status: 'out_for_delivery', updated_at: new Date().toISOString() }).eq('id', appt.order_id).in('status', ['received', 'in_storage', 'delivery_requested'])
  return { ok: true }
}

async function textNearImpl(apptId: string) {
  const { sb, db } = await crew()
  const a = await liveAppt(sb, apptId)
  if (a.near_text_at) throw new CrewError('Already sent.')
  await sb.from('appointments').update({ near_text_at: new Date().toISOString() }).eq('id', apptId)
  await textDelivery(db, a, 'ship_ahead_near', `Your PackStoreShip truck is about 15 minutes from ${a.hall ?? 'the residence hall'}. Meet us ${whereText(a.hall)}.`)
  return { ok: true }
}

async function markArrivedImpl(apptId: string) {
  const { sb, db } = await crew()
  const a = await liveAppt(sb, apptId)
  await sb.from('appointments').update({ arrived_at: new Date().toISOString() }).eq('id', apptId)
  await textDelivery(db, a, 'ship_ahead_arrived', `PackStoreShip is here ${whereText(a.hall)}. Come down to collect your packages. We wait 15 minutes.`)
  return { ok: true }
}

/** Hand over at the curb: every package on the truck for this stop is delivered, with one photo as proof. */
async function handOverImpl(apptId: string, photoPath: string) {
  const { sb, db, session } = await crew()
  const a = await liveAppt(sb, apptId)
  if (!photoPath.startsWith(`${a.order_id}/handover/`)) throw new CrewError('Take the handover photo first.')
  const now = new Date().toISOString()
  const { data: done } = await sb.from('ship_packages').update({ status: 'delivered', delivered_at: now }).eq('order_id', a.order_id).eq('status', 'on_truck').select('id')
  const n = done?.length ?? 0
  if (!n) throw new CrewError('No packages are on the truck for this stop.')
  await sb.from('appointments').update({ status: 'completed', delivered_at: now, delivered_by: session.userId, handover_photo: photoPath, package_count: n }).eq('id', apptId)
  const { count: left } = await sb.from('ship_packages').select('id', { count: 'exact', head: true }).eq('order_id', a.order_id).in('status', ['received', 'on_truck'])
  // Packages left behind go back to "Packages arriving" so the family can book another window.
  await sb.from('orders').update({ status: left ? 'received' : 'completed', delivered_at: now, updated_at: now }).eq('id', a.order_id)
  const body = `Delivered: ${n} package${n === 1 ? '' : 's'} ${a.hall ? `at ${a.hall}` : 'at the curb'}.${left ? ` ${left} more ${left === 1 ? 'is' : 'are'} still at our warehouse: book another delivery window on your order page.` : ''}`
  await textDelivery(db, a, 'ship_ahead_delivered', `PackStoreShip: ${body} Photo: see your order page.`)
  await emailOwner(db, a.order_id, 'ship_ahead_delivered', 'Ship Ahead packages delivered', `${body}\n\nThe handover photo is on your order page.`)
  return { delivered: n, left: left ?? 0 }
}

/** Nobody came: packages go back to the shelf and the family rebooks. */
async function noShowImpl(apptId: string) {
  const { sb, db } = await crew()
  const a = await liveAppt(sb, apptId)
  if (!a.arrived_at) throw new CrewError('Tap “Arrived” first, then wait 15 minutes.')
  if (Date.now() - new Date(a.arrived_at).getTime() < 15 * 60_000) throw new CrewError('Wait 15 minutes after arriving.')
  await sb.from('ship_packages').update({ status: 'received', on_truck_at: null, delivery_id: null }).eq('order_id', a.order_id).eq('status', 'on_truck')
  await sb.from('appointments').update({ status: 'missed' }).eq('id', apptId)
  const { data: slot } = await sb.from('appointments').select('slot_id').eq('id', apptId).single()
  if (slot?.slot_id) await db.rpc('release_slot', { p_slot: slot.slot_id })
  await sb.from('orders').update({ status: 'in_storage', updated_at: new Date().toISOString() }).eq('id', a.order_id)
  await textDelivery(db, a, 'ship_ahead_missed', 'PackStoreShip: we waited 15 minutes but couldn’t find you, so your packages went back to our warehouse. Pick a new delivery window on your order page.')
  await emailOwner(db, a.order_id, 'ship_ahead_missed', 'We missed you at delivery', `We waited 15 minutes ${whereText(a.hall)} but no one came, so the packages went back to our warehouse. Please pick a new delivery window.`)
  return { ok: true }
}

// Exported actions: crew-facing errors come back as { failed } (see result.ts).
export async function deliveryDays() {
  return guard(() => deliveryDaysImpl())
}

export async function deliveryRun(date: string) {
  return guard(() => deliveryRunImpl(date))
}

export async function loadByTracking(date: string, raw: string) {
  return guard(() => loadByTrackingImpl(date, raw))
}

export async function setLoaded(packageId: string, apptId: string, loaded: boolean) {
  return guard(() => setLoadedImpl(packageId, apptId, loaded))
}

export async function textNear(apptId: string) {
  return guard(() => textNearImpl(apptId))
}

export async function markArrived(apptId: string) {
  return guard(() => markArrivedImpl(apptId))
}

export async function handOver(apptId: string, photoPath: string) {
  return guard(() => handOverImpl(apptId, photoPath))
}

export async function noShow(apptId: string) {
  return guard(() => noShowImpl(apptId))
}
