import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { payments } from '@/config/site'
import { stripe } from './stripe'

// Charging a customer's saved payment method off-session (fees and overages).
// `db` is the service-role client. The webhook marks the charge paid when Stripe confirms.

export type ChargeResult = 'processing' | 'failed' | 'no_method' | 'skipped'

/**
 * Charges an open charge to the customer's most recently saved payment method. Cards pay the
 * listed price (stored amount + the card fee); bank accounts pay the stored (ACH) amount.
 */
export async function chargeSavedMethod(db: SupabaseClient, chargeId: string, source: 'staff' | 'auto'): Promise<ChargeResult> {
  if (!stripe) return 'skipped'
  const { data: ch } = await db.from('charges').select('id, order_id, customer_id, amount_cents, card_fee_cents, description, status, orders(order_number)').eq('id', chargeId).single()
  if (!ch || ch.status !== 'open') return 'skipped'
  const { data: prof } = await db.from('profiles').select('stripe_customer_id').eq('id', ch.customer_id).single()
  if (!prof?.stripe_customer_id) return 'no_method'
  const pms = await stripe.paymentMethods.list({ customer: prof.stripe_customer_id, limit: 1 })
  const pm = pms.data[0]
  if (!pm) return 'no_method'

  const base = ch.amount_cents - (ch.card_fee_cents ?? 0) // the stored (ACH) amount
  const isCard = pm.type === 'card'
  const amount = isCard ? Math.round(base * (1 + payments.cardFeePercent / 100)) : base
  // Claim the charge first so two runs can't both charge it.
  const { data: claimed } = await db.from('charges').update({ amount_cents: amount, card_fee_cents: amount - base, payment_method: isCard ? 'card' : 'ach', status: 'processing' })
    .eq('id', ch.id).eq('status', 'open').select('id').maybeSingle()
  if (!claimed) return 'skipped'
  const orderNumber = (ch.orders as unknown as { order_number: number } | null)?.order_number
  try {
    const pi = await stripe.paymentIntents.create({
      amount, currency: 'usd', customer: prof.stripe_customer_id, payment_method: pm.id, off_session: true, confirm: true,
      description: `Order #${orderNumber}: ${ch.description}`, metadata: { order_id: ch.order_id, charge_id: ch.id, source },
    }, { idempotencyKey: `${source}-charge-${ch.id}` })
    await db.from('charges').update({ stripe_payment_intent_id: pi.id }).eq('id', ch.id)
    return 'processing'
  } catch {
    await db.from('charges').update({ status: 'failed' }).eq('id', ch.id)
    return 'failed'
  }
}
