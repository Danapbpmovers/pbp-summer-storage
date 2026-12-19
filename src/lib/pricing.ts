// Pure pricing engine shared by the browser (live cart) and the server (the
// amount actually charged). The server always re-runs this against database
// prices; it never trusts totals sent by the browser.

import type { CampusData, FeeRule } from './types'
import { inWindow } from './format'

export interface CartInput {
  service: 'storage' | 'ship_ahead'
  items: Record<string, number> // catalog item id -> quantity
  /** Ship Ahead tier (a fee rule code, e.g. ship_ahead_tier_20). Orders booked before tiers used the count instead. */
  ship_tier?: string
  ship_ahead_count: number
  ship_ahead_oversize: number
  declared_value_cents: number // total coverage wanted, including the free amount
  dropoff_method: 'station' | 'curbside' | 'undecided'
  dropoff_date: string | null
  return_method: 'on_campus' | 'off_campus' | 'ship' | 'extended' | 'undecided'
}

export interface Promo {
  code: string
  percent_off: number | null
  amount_off_cents: number | null
}

export interface Line {
  label: string
  qty: number
  unit_cents: number
  total_cents: number
  kind: 'item' | 'supply' | 'ship_ahead' | 'coverage' | 'fee' | 'discount'
  ref?: string
}

export interface Quote {
  lines: Line[]
  item_count: number
  subtotal_cents: number
  discount_cents: number
  due_now_cents: number
  later: { label: string; amount_cents: number }[]
  coverage: { declared_cents: number; included_cents: number; addon_cents: number; capped: boolean }
  warnings: string[]
}

export type PayMethod = 'ach' | 'card'

export interface PaymentBreakdown {
  method: PayMethod
  card_cents: number         // listed price (what a card pays)
  ach_cents: number          // after the ACH discount (the stored, actual amount)
  ach_discount_cents: number // card_cents - ach_cents
  total_cents: number        // for the chosen method
}

/** Listed (card) price for an actual/ACH amount. Negative amounts (discounts) scale the same way. */
export const listed = (cents: number, cardFeePercent: number) =>
  Math.sign(cents) * Math.round(Math.abs(cents) * (1 + cardFeePercent / 100))

/**
 * Dual pricing, presented as an ACH discount (Massachusetts): the listed price is the card
 * price; paying by bank transfer (ACH) takes the discount and pays the stored amount.
 * For a quote, the card total is the sum of each line's listed price so what customers see
 * always adds up to the cent.
 */
export function applyPaymentMethod(input: number | Quote, method: PayMethod, cfg: { cardFeePercent: number }): PaymentBreakdown {
  const ach = typeof input === 'number' ? input : input.due_now_cents
  const card = typeof input === 'number'
    ? listed(input, cfg.cardFeePercent)
    : Math.max(0, input.lines.reduce((t, l) => t + listed(l.total_cents, cfg.cardFeePercent), 0))
  return { method, card_cents: card, ach_cents: ach, ach_discount_cents: Math.max(0, card - ach), total_cents: method === 'card' ? card : ach }
}

const fee = (fees: FeeRule[], code: string) => fees.find((f) => f.code === code)

/** Ship Ahead tiers, smallest first: fee rules coded ship_ahead_tier_* with a package count. */
export function shipTiers(fees: FeeRule[]): (FeeRule & { included_qty: number })[] {
  return fees
    .filter((f): f is FeeRule & { included_qty: number } => f.code.startsWith('ship_ahead_tier_') && !!f.included_qty)
    .sort((a, b) => a.included_qty - b.included_qty)
}

/** "Ship Ahead Standard – up to 20 packages" → "Standard". */
export const tierShortName = (name: string) => name.replace(/^Ship Ahead\s+/i, '').split(/\s+[–-]\s+/)[0]

/** Per-package Ship Ahead fees, in the order they're shown. */
export const SHIP_AHEAD_FEES = ['ship_ahead_extra', 'ship_ahead_oversize', 'ship_ahead_late', 'ship_ahead_after_delivery'] as const

export function coverageAddon(declared: number, included: number, centsPer100: number) {
  if (declared <= included) return 0
  return Math.ceil((declared - included) / 10000) * centsPer100
}

export function quote(data: CampusData, cart: CartInput, promo?: Promo | null): Quote {
  const lines: Line[] = []
  const later: Quote['later'] = []
  const warnings: string[] = []
  let itemCount = 0

  const supplies: Line[] = []
  for (const item of data.catalog) {
    const qty = Math.max(0, Math.min(99, Math.floor(cart.items[item.id] ?? 0)))
    if (!qty || !item.active) continue
    const isSupply = item.category === 'supplies'
    // Supplies (boxes, tape, bags for sale) can go with any service; stored items only with storage.
    if (!isSupply && cart.service !== 'storage') continue
    const line: Line = { label: item.name, qty, unit_cents: item.price_cents, total_cents: qty * item.price_cents, kind: isSupply ? 'supply' : 'item', ref: item.id }
    if (isSupply) supplies.push(line)
    else { itemCount += qty; lines.push(line) }
  }
  if (cart.service === 'ship_ahead' && cart.ship_tier) {
    const tier = shipTiers(data.fees).find((t) => t.code === cart.ship_tier)
    if (tier) {
      itemCount += tier.included_qty!
      lines.push({ label: tier.name, qty: 1, unit_cents: tier.amount_cents, total_cents: tier.amount_cents, kind: 'ship_ahead', ref: tier.code })
    }
  } else if (cart.service === 'ship_ahead') {
    const sa = fee(data.fees, 'ship_ahead')
    const count = Math.max(0, Math.min(99, Math.floor(cart.ship_ahead_count)))
    if (sa && count) {
      itemCount += count
      lines.push({ label: 'Ship Ahead item', qty: count, unit_cents: sa.amount_cents, total_cents: count * sa.amount_cents, kind: 'ship_ahead', ref: sa.code })
    }
    const os = fee(data.fees, 'ship_ahead_oversize')
    const big = Math.min(count, Math.max(0, Math.floor(cart.ship_ahead_oversize)))
    if (os && big) lines.push({ label: 'Oversize surcharge', qty: big, unit_cents: os.amount_cents, total_cents: big * os.amount_cents, kind: 'fee', ref: os.code })
  }

  lines.push(...supplies)

  // Coverage. Ship Ahead carries none: we take no liability for packages or their contents.
  const ins = cart.service === 'ship_ahead' ? { ...data.insurance, included_cents: 0, addon_cents_per_100: 0, max_per_order_cents: null } : data.insurance
  let declared = cart.service === 'ship_ahead' ? 0 : Math.max(ins.included_cents, cart.declared_value_cents || 0)
  let capped = false
  if (ins.max_per_order_cents && declared > ins.max_per_order_cents) {
    declared = ins.max_per_order_cents
    capped = true
  }
  const addon = coverageAddon(declared, ins.included_cents, ins.addon_cents_per_100)
  if (addon) lines.push({ label: `Extra coverage to $${(declared / 100).toLocaleString()}`, qty: 1, unit_cents: addon, total_cents: addon, kind: 'coverage' })

  // Pickup fee: curbside is free only on peak move-out dates.
  if (cart.service === 'storage' && cart.dropoff_method === 'curbside' && cart.dropoff_date) {
    const peak = data.calendar.find((c) => c.key === 'peak_move_out')
    const isPeak = peak ? inWindow(cart.dropoff_date, peak.starts_on, peak.ends_on) : false
    const f = fee(data.fees, 'pickup_nonpeak')
    if (!isPeak && f) lines.push({ label: f.name, qty: 1, unit_cents: f.amount_cents, total_cents: f.amount_cents, kind: 'fee', ref: f.code })
  }

  // Return fees are billed when the delivery is scheduled.
  if (cart.return_method === 'off_campus') {
    const f = fee(data.fees, 'offcampus_delivery')
    if (f) later.push({ label: `${f.name} — billed when you schedule delivery`, amount_cents: f.amount_cents })
  }
  if (cart.return_method === 'ship') later.push({ label: 'Shipping to your address — actual carrier cost, quoted later', amount_cents: 0 })

  const subtotal = lines.reduce((s, l) => s + l.total_cents, 0)
  let discount = 0
  if (promo) {
    const base = lines.filter((l) => l.kind === 'item' || l.kind === 'ship_ahead').reduce((s, l) => s + l.total_cents, 0)
    if (promo.percent_off) discount = Math.round((base * promo.percent_off) / 100)
    else if (promo.amount_off_cents) discount = Math.min(base, promo.amount_off_cents)
    if (discount) lines.push({ label: `Promo ${promo.code}`, qty: 1, unit_cents: -discount, total_cents: -discount, kind: 'discount' })
  }

  if (capped) warnings.push(`Coverage is capped at $${(ins.max_per_order_cents! / 100).toLocaleString()} per order.`)

  return {
    lines,
    item_count: itemCount,
    subtotal_cents: subtotal,
    discount_cents: discount,
    due_now_cents: Math.max(0, subtotal - discount),
    later,
    coverage: { declared_cents: declared, included_cents: ins.included_cents, addon_cents: addon, capped },
    warnings,
  }
}
