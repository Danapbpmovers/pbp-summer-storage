import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { priceText, siteUrl } from '@/config/site'
import { sendEmail, sendSms } from './notify'

// Telling families a package arrived. `db` is the service-role client.

/** One message per hour at most: packages often arrive in batches, and the order page shows each one. */
const QUIET_MINUTES = 60

export async function notifyPackageReceived(db: SupabaseClient, orderId: string, pkg: { weight_lbs: number | null; size_class: string | null }) {
  const { data: o } = await db.from('orders')
    .select('id, customer_id, student_first_name, profiles(email, phone, sms_consent)')
    .eq('id', orderId).single()
  const p = o?.profiles as unknown as { email: string; phone: string; sms_consent: boolean } | null
  if (!o || !p) return

  const since = new Date(Date.now() - QUIET_MINUTES * 60_000).toISOString()
  const { count: recent } = await db.from('message_log').select('id', { count: 'exact', head: true })
    .eq('order_id', orderId).eq('template', 'package_received').gte('created_at', since)
  if (recent) return

  const { count } = await db.from('ship_packages').select('id', { count: 'exact', head: true })
    .eq('order_id', orderId).in('status', ['received', 'on_truck', 'delivered'])
  const n = count ?? 1
  const student = o.student_first_name || 'your student'
  const detail = [pkg.size_class, pkg.weight_lbs ? `${pkg.weight_lbs} lb` : null].filter(Boolean).join(', ')
  const url = `${siteUrl}/app/orders/${orderId}`
  const text = `PackStoreShip: package received for ${student}${detail ? ` (${detail})` : ''}. ${n} package${n === 1 ? '' : 's'} received so far. Photos: ${url}`

  if (p.sms_consent && p.phone) {
    await sendSms(db, { customerId: o.customer_id, orderId, template: 'package_received', to: p.phone, consent: true, body: text })
  } else {
    await sendEmail(db, {
      customerId: o.customer_id, orderId, template: 'package_received', to: p.email,
      subject: `Package received for ${student}`,
      body: `We received a package for ${student}${detail ? ` (${detail})` : ''}. ${n} package${n === 1 ? ' has' : 's have'} arrived so far.\n\nSee each package and its photo: ${url}`,
    })
  }
}

const AFTER_DELIVERY_STATUSES = ['out_for_delivery', 'completed']

/** Date (YYYY-MM-DD) of an instant in a time zone. */
const localDate = (iso: string, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))

/**
 * Ship Ahead fees for a package just received (or just matched to its order): over the tier,
 * oversize, after the deadline, or after the family's delivery. Each becomes an open charge,
 * which the daily job charges to the saved payment method, and the parent gets one email.
 * Runs once per package: the fees are recorded on it.
 */
export async function applyPackageFees(db: SupabaseClient, packageId: string): Promise<string[]> {
  const { data: pkg } = await db.from('ship_packages').select('id, order_id, size_class, received_at, fees, tracking').eq('id', packageId).single()
  if (!pkg?.order_id || pkg.fees?.length) return []
  const { data: o } = await db.from('orders')
    .select('id, order_number, customer_id, campus_id, status, ship_included, student_first_name, campuses(timezone), profiles(email)')
    .eq('id', pkg.order_id).single()
  if (!o) return []
  const [{ data: rules }, { data: deadline }, { count }] = await Promise.all([
    db.from('fee_rules').select('code, name, amount_cents').eq('campus_id', o.campus_id).eq('active', true).like('code', 'ship_ahead_%'),
    db.from('calendar_windows').select('starts_on').eq('campus_id', o.campus_id).eq('key', 'ship_ahead_arrival').maybeSingle(),
    db.from('ship_packages').select('id', { count: 'exact', head: true }).eq('order_id', o.id).in('status', ['received', 'on_truck', 'delivered']),
  ])
  const tz = (o.campuses as unknown as { timezone: string } | null)?.timezone ?? 'America/New_York'
  const n = count ?? 0
  const due: { code: string; why: string }[] = []
  if (o.ship_included != null && n > o.ship_included) due.push({ code: 'ship_ahead_extra', why: `package ${n}, over the ${o.ship_included} in your tier` })
  if (pkg.size_class === 'oversize') due.push({ code: 'ship_ahead_oversize', why: 'over 50 lb or longer than 36 in' })
  if (AFTER_DELIVERY_STATUSES.includes(o.status)) due.push({ code: 'ship_ahead_after_delivery', why: 'arrived after your delivery' })
  else if (deadline?.starts_on && pkg.received_at && localDate(pkg.received_at, tz) > deadline.starts_on) due.push({ code: 'ship_ahead_late', why: 'arrived after the deadline' })

  const applied: { name: string; amount_cents: number; why: string }[] = []
  for (const d of due) {
    const rule = rules?.find((r) => r.code === d.code)
    if (!rule) continue
    const label = rule.name.replace(/^Ship Ahead\s+/i, '').split(/\s+[–-]\s+/)[0]
    await db.from('charges').insert({
      order_id: o.id, customer_id: o.customer_id, fee_code: d.code, status: 'open', payment_method: 'ach',
      description: `Ship Ahead ${label}: ${d.why}${pkg.tracking ? ` (${pkg.tracking})` : ''}`, amount_cents: rule.amount_cents,
    })
    applied.push({ name: label, amount_cents: rule.amount_cents, why: d.why })
  }
  if (!applied.length) return []
  await db.from('ship_packages').update({ fees: due.filter((d) => rules?.some((r) => r.code === d.code)).map((d) => d.code) }).eq('id', pkg.id)

  const email = (o.profiles as unknown as { email: string } | null)?.email
  if (email) {
    const lines = applied.map((a) => `• ${a.name.replace(/^./, (c) => c.toUpperCase())} (${a.why}): ${priceText(a.amount_cents)}`).join('\n')
    await sendEmail(db, {
      customerId: o.customer_id, orderId: o.id, template: 'ship_ahead_fee', to: email,
      subject: `Order #${o.order_number}: Ship Ahead package fee`,
      body: `We received a package for ${o.student_first_name || 'your student'} that has a fee:\n\n${lines}\n\nIt will be charged to your saved payment method within a day. To pay another way, or to see the package and its photo: ${siteUrl}/app/orders/${o.id}`,
    })
  }
  return applied.map((a) => a.name)
}

/** When the order is 2 packages from its tier's limit: one email offering the next tier. */
export async function notifyNearLimit(db: SupabaseClient, orderId: string) {
  const { data: o } = await db.from('orders')
    .select('id, order_number, customer_id, ship_tier, ship_included, ship_near_limit_at, student_first_name, profiles(email)')
    .eq('id', orderId).single()
  if (!o?.ship_included || o.ship_near_limit_at) return
  const { count } = await db.from('ship_packages').select('id', { count: 'exact', head: true }).eq('order_id', orderId).in('status', ['received', 'on_truck', 'delivered'])
  const n = count ?? 0
  if (n < o.ship_included - 2 || n > o.ship_included) return
  // Claim the reminder first so two packages scanned together send one email.
  const { data: claimed } = await db.from('orders').update({ ship_near_limit_at: new Date().toISOString() }).eq('id', orderId).is('ship_near_limit_at', null).select('id').maybeSingle()
  const email = (o.profiles as unknown as { email: string } | null)?.email
  if (!claimed || !email) return
  const { data: extra } = await db.from('fee_rules').select('amount_cents, campus_id').eq('code', 'ship_ahead_extra').eq('active', true).limit(1).maybeSingle()
  const student = o.student_first_name || 'Your student'
  await sendEmail(db, {
    customerId: o.customer_id, orderId, template: 'ship_ahead_near_limit', to: email,
    subject: `${student} has ${n} of ${o.ship_included} Ship Ahead packages`,
    body: `${student} has ${n} of the ${o.ship_included} packages in your tier.${extra ? ` Each package after that is ${priceText(extra.amount_cents)}.` : ''}\n\nExpecting more? You can move up a tier on your order page: ${siteUrl}/app/orders/${orderId}`,
  })
}

/**
 * Everything that follows a package being tied to its order (received with a code, matched by the
 * office, or matched by a tracking number the family entered): the order moves to received, the
 * family hears about it, and fees are added. Returns the fees added.
 */
export async function afterPackageMatched(db: SupabaseClient, orderId: string, packageId: string, pkg: { weight_lbs: number | null; size_class: string | null }) {
  await db.from('orders').update({ status: 'received', updated_at: new Date().toISOString() }).eq('id', orderId).in('status', ['confirmed', 'scheduled'])
  await notifyPackageReceived(db, orderId, pkg)
  // Fees first: they look at whether the order was already delivered.
  const fees = await applyPackageFees(db, packageId)
  await notifyNearLimit(db, orderId)
  // A package that arrives after delivery reopens the order, so the family can book another window.
  await db.from('orders').update({ status: 'received', updated_at: new Date().toISOString() }).eq('id', orderId).eq('service', 'ship_ahead').eq('status', 'completed')
  return fees
}
