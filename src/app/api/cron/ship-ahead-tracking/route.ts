import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { priceText, siteUrl } from '@/config/site'
import { cronAuthorized } from '@/lib/cron'
import { sendEmail } from '@/lib/notify'
import { carrierLabel } from '@/lib/shipahead'
import { adminClient } from '@/lib/supabase/server'
import { BOOKABLE_ORDER, LIVE_APPT, emailOwner, longDay as deliveryDay, textDelivery, whereText } from '@/lib/delivery'
import { refreshTracking, startTracking, statusColumns, trackingEnabled } from '@/lib/tracking'

// Daily job (vercel.json → crons) for Ship Ahead tracking:
// 1. carrier status for tracking numbers families entered (only with EASYPOST_API_KEY set);
// 2. one email when the carrier says a package was delivered a day ago and we haven't scanned it;
// 3. one reminder per order two weeks before the arrival deadline;
// 4. delivery: the "windows are open" email, a reminder when the hall is missing, and the day-before text.

export const dynamic = 'force-dynamic'

const DAY = 86400_000
const minusDays = (iso: string, n: number) => new Date(new Date(`${iso}T12:00:00Z`).getTime() - n * DAY).toISOString().slice(0, 10)
const FINAL = ['delivered', 'return_to_sender', 'failure', 'cancelled', 'error']
const ACTIVE_ORDERS = ['confirmed', 'scheduled', 'received', 'in_storage', 'delivery_requested']
const localDate = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
const longDay = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })

async function refreshCarriers(db: SupabaseClient) {
  const out = { refreshed: 0, started: 0 }
  if (!trackingEnabled()) return out
  const stale = new Date(Date.now() - DAY / 2).toISOString()
  const { data: rows } = await db.from('ship_packages').select('id, tracking, carrier, tracker_id, carrier_status')
    .eq('status', 'expected').not('tracking', 'is', null).or(`carrier_checked_at.is.null,carrier_checked_at.lt.${stale}`)
    .or(`carrier_status.is.null,carrier_status.not.in.(${FINAL.join(',')})`)
    .order('carrier_checked_at', { ascending: true, nullsFirst: true }).limit(300)
  for (const p of rows ?? []) {
    const s = p.tracker_id ? await refreshTracking(p.tracker_id) : await startTracking(p.tracking!, p.carrier)
    if (!s) continue
    await db.from('ship_packages').update(statusColumns(s)).eq('id', p.id)
    if (p.tracker_id) out.refreshed++; else out.started++
  }
  return out
}

async function notScannedAlerts(db: SupabaseClient) {
  const before = new Date(Date.now() - DAY).toISOString()
  const { data: rows } = await db.from('ship_packages').select('id, order_id, tracking, carrier, carrier_delivered_at, orders(id, order_number, customer_id, student_first_name, profiles(email))')
    .eq('status', 'expected').eq('carrier_status', 'delivered').lt('carrier_delivered_at', before).is('not_scanned_alert_at', null).limit(200)
  const byOrder = new Map<string, NonNullable<typeof rows>>()
  for (const r of rows ?? []) if (r.order_id) byOrder.set(r.order_id, [...(byOrder.get(r.order_id) ?? []), r])
  let sent = 0
  for (const [orderId, pkgs] of byOrder) {
    const o = pkgs[0].orders as unknown as { order_number: number; customer_id: string; student_first_name: string; profiles: { email: string } | null }
    await db.from('ship_packages').update({ not_scanned_alert_at: new Date().toISOString() }).in('id', pkgs.map((p) => p.id))
    if (!o?.profiles?.email) continue
    const lines = pkgs.map((p) => `• ${p.carrier && p.carrier !== 'other' ? `${carrierLabel[p.carrier]} ` : ''}${p.tracking}, delivered ${p.carrier_delivered_at ? new Date(p.carrier_delivered_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''}`).join('\n')
    await sendEmail(db, {
      customerId: o.customer_id, orderId, template: 'ship_ahead_not_scanned', to: o.profiles.email,
      subject: `Order #${o.order_number}: checking on ${pkgs.length === 1 ? 'a package' : `${pkgs.length} packages`}`,
      body: `The carrier shows ${pkgs.length === 1 ? 'this package' : 'these packages'} for ${o.student_first_name || 'your student'} as delivered, but we haven’t received ${pkgs.length === 1 ? 'it' : 'them'} yet:\n\n${lines}\n\nWe’re checking with the carrier and our warehouse. Nothing for you to do yet. If the label was missing the Ship Ahead code, it may be waiting to be matched. See your order: ${siteUrl}/app/orders/${orderId}`,
    })
    sent++
  }
  return sent
}

async function deadlineReminders(db: SupabaseClient) {
  const { data: windows } = await db.from('calendar_windows').select('campus_id, starts_on, campuses(timezone)').eq('key', 'ship_ahead_arrival')
  let sent = 0
  for (const w of windows ?? []) {
    const tz = (w.campuses as unknown as { timezone: string } | null)?.timezone ?? 'America/New_York'
    const today = localDate(new Date(), tz)
    const from = localDate(new Date(new Date(`${w.starts_on}T12:00:00Z`).getTime() - 14 * DAY), 'UTC')
    if (today < from || today >= w.starts_on) continue
    const [{ data: orders }, { data: late }] = await Promise.all([
      db.from('orders').select('id, order_number, customer_id, student_first_name, profiles(email)').eq('campus_id', w.campus_id).eq('service', 'ship_ahead')
        .in('status', ACTIVE_ORDERS).is('ship_deadline_reminder_at', null).limit(300),
      db.from('fee_rules').select('amount_cents').eq('campus_id', w.campus_id).eq('code', 'ship_ahead_late').eq('active', true).maybeSingle(),
    ])
    for (const o of orders ?? []) {
      const { data: claimed } = await db.from('orders').update({ ship_deadline_reminder_at: new Date().toISOString() }).eq('id', o.id).is('ship_deadline_reminder_at', null).select('id').maybeSingle()
      const email = (o.profiles as unknown as { email: string } | null)?.email
      if (!claimed || !email) continue
      const [{ count: received }, { count: coming }] = await Promise.all([
        db.from('ship_packages').select('id', { count: 'exact', head: true }).eq('order_id', o.id).in('status', ['received', 'on_truck', 'delivered']),
        db.from('ship_packages').select('id', { count: 'exact', head: true }).eq('order_id', o.id).eq('status', 'expected'),
      ])
      await sendEmail(db, {
        customerId: o.customer_id, orderId: o.id, template: 'ship_ahead_deadline', to: email,
        subject: `Ship Ahead packages must arrive by ${longDay(w.starts_on)}`,
        body: `Packages for ${o.student_first_name || 'your student'} must reach our warehouse by ${longDay(w.starts_on)}. ${received ?? 0} received so far${coming ? `, ${coming} on the way` : ''}.${late ? ` Packages after that are ${priceText(late.amount_cents)} each.` : ''}\n\nAdd tracking numbers for anything still coming: ${siteUrl}/app/orders/${o.id}`,
      })
      sent++
    }
  }
  return sent
}

async function deliveryMessages(db: SupabaseClient) {
  const out = { invites: 0, hallReminders: 0, dayBefore: 0 }
  const { data: campuses } = await db.from('campuses').select('id, timezone')
  for (const c of campuses ?? []) {
    const today = localDate(new Date(), c.timezone)
    const plus = (n: number) => localDate(new Date(new Date(`${today}T12:00:00Z`).getTime() + n * DAY), 'UTC')

    // Windows open: one email to each order that hasn't booked.
    const { data: opens } = await db.from('calendar_windows').select('starts_on').eq('campus_id', c.id).eq('key', 'ship_ahead_delivery_booking').maybeSingle()
    if (opens && today >= opens.starts_on) {
      const { data: orders } = await db.from('orders').select('id').eq('campus_id', c.id).eq('service', 'ship_ahead').in('status', BOOKABLE_ORDER).is('ship_delivery_invite_at', null).limit(300)
      for (const o of orders ?? []) {
        const { data: claimed } = await db.from('orders').update({ ship_delivery_invite_at: new Date().toISOString() }).eq('id', o.id).is('ship_delivery_invite_at', null).select('id').maybeSingle()
        if (!claimed) continue
        const { count } = await db.from('appointments').select('id', { count: 'exact', head: true }).eq('order_id', o.id).eq('kind', 'delivery').in('status', LIVE_APPT)
        if (count) continue
        await emailOwner(db, o.id, 'ship_ahead_delivery_open', 'Book your Ship Ahead move-in delivery', 'Move-in delivery windows are open. Pick a 2-hour window and tell us who will meet the truck at the curb. Popular times fill up, so book early. You can add the residence hall later, up to 2 days before.')
        out.invites++
      }
    }

    const { data: appts } = await db.from('appointments').select('id, order_id, date, window_label, hall, contact_name, contact_phone, contact_sms_ok, day_before_text_at, hall_reminder_at, slots!inner(campus_id, service), orders(student_first_name)')
      .eq('kind', 'delivery').in('status', LIVE_APPT).eq('slots.service', 'ship_ahead').eq('slots.campus_id', c.id).gt('date', today).lte('date', plus(3))
    for (const a of appts ?? []) {
      const student = (a.orders as unknown as { student_first_name: string } | null)?.student_first_name || 'your student'
      // Hall still missing 3 days out.
      if (!a.hall && !a.hall_reminder_at) {
        await db.from('appointments').update({ hall_reminder_at: new Date().toISOString() }).eq('id', a.id)
        await emailOwner(db, a.order_id, 'ship_ahead_hall_missing', 'Add the residence hall for delivery', `${student}’s Ship Ahead delivery is ${deliveryDay(a.date!)}, ${a.window_label}, and we don’t have the residence hall yet. Please add it on your order page ${a.date! > plus(2) ? `by ${deliveryDay(minusDays(a.date!, 2))}` : 'today'}.`)
        await textDelivery(db, a, 'ship_ahead_hall_missing', `PackStoreShip: we need ${student}'s residence hall for the ${a.window_label} delivery on ${deliveryDay(a.date!)}. Add it on your order page.`)
        out.hallReminders++
      }
      // The day before.
      if (a.date === plus(1) && !a.day_before_text_at) {
        await db.from('appointments').update({ day_before_text_at: new Date().toISOString() }).eq('id', a.id)
        const { count } = await db.from('ship_packages').select('id', { count: 'exact', head: true }).eq('order_id', a.order_id).in('status', ['received', 'on_truck'])
        const n = count ?? 0
        const text = `PackStoreShip delivers ${student}'s ${n} package${n === 1 ? '' : 's'} tomorrow, ${a.window_label}, ${whereText(a.hall)}. We'll text when we're 15 minutes away.`
        await textDelivery(db, a, 'ship_ahead_day_before', text)
        await emailOwner(db, a.order_id, 'ship_ahead_day_before', `Delivery tomorrow, ${a.window_label}`, `${text}

${a.contact_name ?? 'The person meeting the truck'} should be at the curb at the start of the window. We wait 15 minutes, then the packages go back to our warehouse and you’d rebook.`)
        out.dayBefore++
      }
    }
  }
  return out
}

export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const db = adminClient()
  if (!db) return NextResponse.json({ error: 'database not connected' }, { status: 503 })
  const carriers = await refreshCarriers(db)
  const notScanned = await notScannedAlerts(db)
  const reminders = await deadlineReminders(db)
  const delivery = await deliveryMessages(db)
  const result = { ...carriers, notScanned, reminders, ...delivery }
  await db.from('audit_events').insert({ action: 'ship_ahead_daily_tracking', entity: 'ship_packages', detail: result })
  return NextResponse.json(result)
}
