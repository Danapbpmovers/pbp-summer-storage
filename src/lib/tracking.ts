import 'server-only'

// Carrier status for tracking numbers families enter, through EasyPost's Tracker API.
// Off unless EASYPOST_API_KEY is set (a test key, EZTK…, returns made-up statuses for test codes).
// Written against EasyPost's v2 REST API; check it with a test key before relying on it.

export interface CarrierStatus {
  trackerId: string
  status: string
  eta: string | null
  deliveredAt: string | null
}

const BASE = 'https://api.easypost.com/v2'
const EP_CARRIER: Record<string, string> = { ups: 'UPS', usps: 'USPS', fedex: 'FedEx', dhl: 'DHLExpress' }
const STATUSES = ['unknown', 'pre_transit', 'in_transit', 'out_for_delivery', 'delivered', 'available_for_pickup', 'return_to_sender', 'failure', 'cancelled', 'error']

export const trackingEnabled = () => !!process.env.EASYPOST_API_KEY

function auth() {
  return `Basic ${Buffer.from(`${process.env.EASYPOST_API_KEY}:`).toString('base64')}`
}

interface EpTracker {
  id?: string
  status?: string
  est_delivery_date?: string | null
  tracking_details?: { status?: string; datetime?: string }[]
}

function parse(t: EpTracker): CarrierStatus | null {
  if (!t?.id) return null
  const status = STATUSES.includes(t.status ?? '') ? t.status! : 'unknown'
  const delivered = status === 'delivered' ? [...(t.tracking_details ?? [])].reverse().find((d) => d.status === 'delivered')?.datetime ?? null : null
  return { trackerId: t.id, status, eta: t.est_delivery_date ? t.est_delivery_date.slice(0, 10) : null, deliveredAt: delivered }
}

async function call(path: string, init?: RequestInit): Promise<CarrierStatus | null> {
  if (!trackingEnabled()) return null
  try {
    const r = await fetch(`${BASE}${path}`, { ...init, headers: { authorization: auth(), 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000), cache: 'no-store' })
    if (!r.ok) return null
    return parse(await r.json())
  } catch { return null }
}

/** Starts following a tracking number. Amazon's own (TBA…) numbers go without a carrier. */
export function startTracking(tracking: string, carrier: string | null) {
  const c = carrier ? EP_CARRIER[carrier] : undefined
  return call('/trackers', { method: 'POST', body: JSON.stringify({ tracker: { tracking_code: tracking, ...(c ? { carrier: c } : {}) } }) })
}

export function refreshTracking(trackerId: string) {
  return call(`/trackers/${encodeURIComponent(trackerId)}`)
}

/** Column values for a ship_packages row. */
export const statusColumns = (s: CarrierStatus) => ({
  tracker_id: s.trackerId, carrier_status: s.status, carrier_eta: s.eta, carrier_delivered_at: s.deliveredAt, carrier_checked_at: new Date().toISOString(),
})
