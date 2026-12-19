import { warehouse } from '@/config/site'

// Ship Ahead codes, the shipping address families use, and carrier tracking numbers.
// Safe to import in the browser.

/** "48213", "sa48213", "SA 48213" → "SA-48213". Null when it isn't a Ship Ahead code. */
export function normalizeShipCode(raw: string): string | null {
  const m = raw.trim().toUpperCase().match(/^(?:SA[\s-]*)?(\d{5})$/)
  return m ? `SA-${m[1]}` : null
}

/** Finds a Ship Ahead code anywhere in label text, e.g. "JAMIE SMITH SA-48213". */
export function findShipCode(text: string): string | null {
  const m = text.toUpperCase().match(/\bSA[\s-]?(\d{5})\b/)
  return m ? `SA-${m[1]}` : null
}

export interface ShipAddress {
  name: string
  line1: string
  line2: string
  city: string
  state: string
  zip: string
}

/** The address every order must use. The code goes in the name line (always printed) and line 2 (backup). */
export function shipAheadAddress(student: string, code: string, campusShort: string): ShipAddress {
  return {
    name: `${student} ${code}`.trim(),
    line1: warehouse.street,
    line2: `Ship Ahead ${campusShort} ${code}`,
    city: warehouse.city,
    state: warehouse.state,
    zip: warehouse.zip,
  }
}

export function addressText(a: ShipAddress) {
  return `${a.name}\n${a.line1}\n${a.line2}\n${a.city}, ${a.state} ${a.zip}`
}

export const SIZE_CLASSES = [
  { key: 'small', label: 'Small', hint: 'Mailer or shoebox' },
  { key: 'medium', label: 'Medium', hint: 'Up to 18 in' },
  { key: 'large', label: 'Large', hint: 'Up to 36 in' },
  { key: 'oversize', label: 'Oversize', hint: 'Over 50 lb or 36 in' },
] as const
export type SizeClass = (typeof SIZE_CLASSES)[number]['key']

/**
 * A scanned or typed carrier barcode to the tracking number customers see.
 * USPS labels prefix the barcode with "420" + the ZIP code; FedEx's long barcode ends with the
 * 12-digit tracking number.
 */
export function normalizeTracking(raw: string): string | null {
  let t = raw.replace(/[\x00-\x1f]/g, '').replace(/[\s-]/g, '').toUpperCase()
  if (!t) return null
  const usps = t.match(/^420\d{5}(?:\d{4})?(9\d{19,21})$/)
  if (usps) t = usps[1]
  else if (/^\d{34}$/.test(t)) t = t.slice(-12)
  return t.length >= 8 && t.length <= 40 && /^[A-Z0-9]+$/.test(t) ? t : null
}

export function carrierFor(tracking: string): string {
  if (/^1Z[A-Z0-9]{16}$/.test(tracking)) return 'ups'
  if (/^TBA\d+$/.test(tracking)) return 'amazon'
  if (/^9\d{19,21}$/.test(tracking) || /^[A-Z]{2}\d{9}US$/.test(tracking)) return 'usps'
  if (/^(\d{12}|\d{15}|\d{20})$/.test(tracking)) return 'fedex'
  if (/^\d{10}$/.test(tracking)) return 'dhl'
  return 'other'
}

export const carrierLabel: Record<string, string> = { ups: 'UPS', usps: 'USPS', fedex: 'FedEx', amazon: 'Amazon', dhl: 'DHL', other: 'Other' }

/** Tracking numbers pasted one per line, or separated by commas or spaces. */
export function parseTrackingList(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [], invalid: string[] = []
  const add = (raw: string) => {
    const t = normalizeTracking(raw)
    if (!t) return false
    if (!valid.includes(t)) valid.push(t)
    return true
  }
  for (const line of text.split(/[\n,;]+/).map((l) => l.trim()).filter(Boolean)) {
    // A line can hold several numbers, or one number typed with spaces ("1Z 999 AA1 …").
    const words = line.split(/\s+/)
    if (words.length > 1 && words.every((w) => normalizeTracking(w))) { words.forEach(add); continue }
    const whole = normalizeTracking(line)
    if (whole && carrierFor(whole) !== 'other') { add(whole); continue }
    for (const w of words) if (!add(w)) invalid.push(w.slice(0, 40))
  }
  return { valid, invalid }
}

/** What the carrier says about a package we haven't scanned yet, in plain words. */
export function carrierStatusText(p: { carrier_status: string | null; carrier_eta: string | null; carrier_delivered_at: string | null }) {
  const day = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  switch (p.carrier_status) {
    case 'pre_transit': return 'Label created, not shipped yet'
    case 'in_transit': return p.carrier_eta ? `In transit, due ${day(p.carrier_eta)}` : 'In transit'
    case 'out_for_delivery': return 'Out for delivery today'
    case 'delivered': return `Carrier says delivered${p.carrier_delivered_at ? ` ${day(p.carrier_delivered_at)}` : ''}. We’ll scan it within a day.`
    case 'available_for_pickup': return 'Held at the carrier for pickup. We’ll collect it.'
    case 'return_to_sender': return 'Being returned to the sender. Check with the store.'
    case 'failure': case 'error': return 'Carrier reports a problem. Check with the store.'
    default: return 'Waiting for the carrier'
  }
}
