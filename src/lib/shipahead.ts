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
