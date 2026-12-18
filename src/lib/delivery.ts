import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { siteUrl } from '@/config/site'
import { sendEmail, sendSms, smsOrderOwner, toE164 } from './notify'

// Ship Ahead curbside delivery: messages to the person meeting the truck and to the family.

export const LIVE_APPT = ['requested', 'scheduled']
/** Orders that can book or change a delivery window. */
export const BOOKABLE_ORDER = ['confirmed', 'scheduled', 'received', 'in_storage', 'delivery_requested']

export interface ApptForText {
  id: string
  order_id: string
  date: string | null
  window_label: string | null
  hall: string | null
  contact_name: string | null
  contact_phone: string | null
  contact_sms_ok: boolean
}

export const longDay = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
export const whereText = (hall: string | null) => (hall ? `at the curb outside ${hall}` : 'at the curb outside your residence hall')

/**
 * Texts the contact at the curb (when the family said it's OK to text that number), and the
 * account owner if they opted in to texts and the contact is someone else.
 */
export async function textDelivery(db: SupabaseClient, a: ApptForText, template: string, body: string) {
  const { data: o } = await db.from('orders').select('customer_id, profiles(phone, sms_consent)').eq('id', a.order_id).single()
  const owner = o?.profiles as unknown as { phone: string; sms_consent: boolean } | null
  const contact = toE164(a.contact_phone)
  if (contact && a.contact_sms_ok) await sendSms(db, { customerId: o?.customer_id, orderId: a.order_id, template, to: contact, consent: true, body })
  if (owner && toE164(owner.phone) !== contact) await smsOrderOwner(db, a.order_id, template, body)
}

export async function emailOwner(db: SupabaseClient, orderId: string, template: string, subject: string, body: string) {
  const { data: o } = await db.from('orders').select('customer_id, profiles(email)').eq('id', orderId).single()
  const email = (o?.profiles as unknown as { email: string } | null)?.email
  if (o && email) await sendEmail(db, { customerId: o.customer_id, orderId, template, to: email, subject, body: `${body}\n\nYour order: ${siteUrl}/app/orders/${orderId}` })
}
