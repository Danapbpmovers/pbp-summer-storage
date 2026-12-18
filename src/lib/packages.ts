import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { siteUrl } from '@/config/site'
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
