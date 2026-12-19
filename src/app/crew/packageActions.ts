'use server'
import { CrewError, guard } from './result'
import { getSession, isStaffRole, serverClient, adminClient } from '@/lib/supabase/server'
import { carrierFor, findShipCode, normalizeShipCode, normalizeTracking, SIZE_CLASSES } from '@/lib/shipahead'
import { afterPackageMatched } from '@/lib/packages'

// Ship Ahead receiving at the warehouse: one package at a time.

async function crew() {
  const [sb, session] = await Promise.all([serverClient(), getSession()])
  if (!sb || !session || !isStaffRole(session.profile?.role)) throw new CrewError('Not allowed')
  return { sb, session }
}

export interface ShipMatch {
  orderId: string
  code: string
  student: string
  orderNumber: number
  received: number
  lastShelf: string | null
}

type Sb = Awaited<ReturnType<typeof crew>>['sb']

async function describe(sb: Sb, orders: { id: string; ship_code: string; order_number: number; student_first_name: string; student_last_name: string }[]): Promise<ShipMatch[]> {
  if (!orders.length) return []
  const { data: pk } = await sb.from('ship_packages').select('order_id, shelf, received_at').in('order_id', orders.map((o) => o.id)).order('received_at', { ascending: false })
  return orders.map((o) => {
    const mine = (pk ?? []).filter((p) => p.order_id === o.id)
    return {
      orderId: o.id, code: o.ship_code, orderNumber: o.order_number,
      student: `${o.student_first_name} ${o.student_last_name}`.trim(),
      received: mine.length, lastShelf: mine.find((p) => p.shelf)?.shelf ?? null,
    }
  })
}

const ORDER_COLS = 'id, ship_code, order_number, student_first_name, student_last_name'

/** A Ship Ahead code ("48213", "SA-48213"), label text containing one, or the student's name. */
async function findShipOrdersImpl(query: string): Promise<ShipMatch[]> {
  const { sb } = await crew()
  const q = query.trim()
  if (!q) return []
  const code = normalizeShipCode(q) ?? findShipCode(q)
  if (code) {
    const { data } = await sb.from('orders').select(ORDER_COLS).eq('ship_code', code).limit(1)
    return describe(sb, data ?? [])
  }
  const words = q.replace(/[^\p{L}\s'-]/gu, ' ').split(/\s+/).filter((w) => w.length >= 2).slice(0, 3)
  if (!words.length) return []
  let req = sb.from('orders').select(ORDER_COLS).eq('service', 'ship_ahead').neq('status', 'cancelled')
  for (const w of words) req = req.or(`student_first_name.ilike.%${w}%,student_last_name.ilike.%${w}%`)
  const { data } = await req.order('created_at', { ascending: false }).limit(6)
  return describe(sb, data ?? [])
}

export interface TrackingCheck {
  tracking: string | null
  carrier: string | null
  /** Already received: a second scan of the same package. */
  duplicate: { received_at: string | null; shelf: string | null; code: string | null } | null
  /** A tracking number the family entered ahead of time (matches the package on its own). */
  expected: ShipMatch | null
}

async function checkTrackingImpl(raw: string): Promise<TrackingCheck> {
  const { sb } = await crew()
  const tracking = normalizeTracking(raw)
  if (!tracking) return { tracking: null, carrier: null, duplicate: null, expected: null }
  const { data: p } = await sb.from('ship_packages').select('status, received_at, shelf, order_id, orders(ship_code)').eq('tracking', tracking).maybeSingle()
  const code = (p?.orders as unknown as { ship_code: string } | null)?.ship_code ?? null
  if (p && p.status !== 'expected') return { tracking, carrier: carrierFor(tracking), duplicate: { received_at: p.received_at, shelf: p.shelf, code }, expected: null }
  let expected: ShipMatch | null = null
  if (p?.order_id) {
    const { data: o } = await sb.from('orders').select(ORDER_COLS).eq('id', p.order_id)
    expected = (await describe(sb, o ?? []))[0] ?? null
  }
  return { tracking, carrier: carrierFor(tracking), duplicate: null, expected }
}

export interface ReceiveInput {
  id: string
  orderId: string | null
  matchedBy: 'code' | 'tracking' | 'name' | null
  tracking: string
  size: string
  weight: string
  shelf: string
  labelName: string
  note: string
  photoPath: string | null
}

async function receivePackageImpl(input: ReceiveInput) {
  const { sb, session } = await crew()
  if (!/^[0-9a-f-]{36}$/i.test(input.id)) throw new CrewError('Bad package id. Reload the page.')
  if (!SIZE_CLASSES.some((s) => s.key === input.size)) throw new CrewError('Pick a size.')
  if (!input.photoPath || !input.photoPath.startsWith(`packages/${input.id}/`)) throw new CrewError('Take a photo of the label first.')
  const weight = input.weight.trim() ? parseFloat(input.weight) : null
  if (weight !== null && (!Number.isFinite(weight) || weight <= 0 || weight > 300)) throw new CrewError('Check the weight.')
  const labelName = input.labelName.trim().slice(0, 120) || null
  if (!input.orderId && !labelName) throw new CrewError('Type the name on the label so the office can match it.')

  const tracking = input.tracking.trim() ? normalizeTracking(input.tracking) : null
  if (input.tracking.trim() && !tracking) throw new CrewError('That tracking number doesn’t look right. Clear it or fix it.')

  let order: { id: string; campus_id: string; ship_code: string; student_first_name: string; student_last_name: string; status: string } | null = null
  if (input.orderId) {
    const { data } = await sb.from('orders').select('id, campus_id, ship_code, student_first_name, student_last_name, status').eq('id', input.orderId).eq('service', 'ship_ahead').maybeSingle()
    if (!data) throw new CrewError('That Ship Ahead order wasn’t found.')
    order = data
  }

  const now = new Date().toISOString()
  const row = {
    order_id: order?.id ?? null,
    campus_id: order?.campus_id ?? null,
    status: order ? 'received' : 'unmatched',
    matched_by: order ? (input.matchedBy ?? 'code') : null,
    tracking,
    carrier: tracking ? carrierFor(tracking) : null,
    label_name: labelName,
    size_class: input.size,
    weight_lbs: weight,
    shelf: input.shelf.trim().toUpperCase().slice(0, 20) || null,
    photos: [input.photoPath],
    note: input.note.trim().slice(0, 500) || null,
    received_at: now,
    received_by: session.userId,
    matched_at: order ? now : null,
  }

  if (tracking) {
    const { data: existing } = await sb.from('ship_packages').select('id, status, retailer, description, added_by, tracker_id, carrier_status, carrier_delivered_at').eq('tracking', tracking).maybeSingle()
    if (existing && existing.status !== 'expected') throw new CrewError('This package was already received. Check the shelf instead.')
    // Keep what the family typed and what the carrier reported.
    if (existing) Object.assign(row, { retailer: existing.retailer, description: existing.description, added_by: existing.added_by, tracker_id: existing.tracker_id, carrier_status: existing.carrier_status, carrier_delivered_at: existing.carrier_delivered_at })
    // An expected row (tracking entered by the family) is replaced by the received one, which takes
    // this id so its photo path (packages/<id>/…) stays visible to the family.
    if (existing) await sb.from('ship_packages').delete().eq('id', existing.id)
  }
  const { error } = await sb.from('ship_packages').insert({ id: input.id, ...row })
  if (error) throw new CrewError(error.code === '23505' ? 'This package was already received. Check the shelf instead.' : 'Couldn’t save. Try again.')
  return finish(order, row, input.id)
}

async function finish(order: { id: string; ship_code: string; student_first_name: string; student_last_name: string; status: string } | null, row: { shelf: string | null; weight_lbs: number | null; size_class: string }, id: string) {
  const db = adminClient()
  if (!order) return { id, matched: false as const, shelf: row.shelf }
  let fees: string[] = []
  if (db) {
    fees = await afterPackageMatched(db, order.id, id, row)
  }
  const { count } = db ? await db.from('ship_packages').select('id', { count: 'exact', head: true }).eq('order_id', order.id).neq('status', 'expected') : { count: null }
  return { id, matched: true as const, code: order.ship_code, student: `${order.student_first_name} ${order.student_last_name}`.trim(), shelf: row.shelf, count: count ?? null, fees }
}

// Exported actions: crew-facing errors come back as { failed } (see result.ts).
export async function findShipOrders(query: string) {
  return guard(() => findShipOrdersImpl(query))
}

export async function checkTracking(raw: string) {
  return guard(() => checkTrackingImpl(raw))
}

export async function receivePackage(input: ReceiveInput) {
  return guard(() => receivePackageImpl(input))
}
