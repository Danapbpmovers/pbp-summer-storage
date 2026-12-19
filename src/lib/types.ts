export type ItemCategory = 'supplies' | 'boxes' | 'bags' | 'bins' | 'appliances' | 'furniture' | 'oversized' | 'sports'

export const categoryLabels: Record<ItemCategory, string> = {
  supplies: 'Boxes & supplies to buy',
  boxes: 'Storing boxes',
  bags: 'Bags & luggage',
  bins: 'Bins & totes',
  appliances: 'Appliances & electronics',
  furniture: 'Furniture & décor',
  oversized: 'Oversized',
  sports: 'Sports & music',
}

export interface Campus {
  id: string
  slug: string
  name: string
  short_name: string
  timezone: string
  active: boolean
  bookable: boolean
  service_radius_miles: number
  in_room_pickup: boolean
  official_partner_copy: string | null
  official_partner_confirmed: boolean
  seo_title: string | null
  seo_description: string | null
  sort: number
}

export interface CatalogItem {
  id: string
  category: ItemCategory
  name: string
  price_cents: number
  note: string | null
  service_types: string[]
  active: boolean
  sort: number
}

export interface FeeRule {
  code: string
  name: string
  amount_cents: number
  unit: 'flat' | 'per_item' | 'per_lb'
  note?: string | null
  /** Ship Ahead tiers: packages included. */
  included_qty?: number | null
}

export interface InsurancePlan {
  included_cents: number
  addon_cents_per_100: number
  max_per_box_cents: number | null
  max_per_order_cents: number | null
  claim_window_days: number
}

export interface CalendarWindow {
  key: string
  label: string
  starts_on: string
  ends_on: string | null
}

export type LocationType = 'store' | 'move_out_station' | 'move_in_station' | 'warehouse' | 'curbside_zone'

export interface Location {
  id: string
  type: LocationType
  name: string
  address: string | null
}

export interface Slot {
  id: string
  location_id: string | null
  kind: 'station_dropoff' | 'curbside_pickup' | 'delivery'
  date: string
  window_label: string
  capacity: number
  booked: number
}

export interface CampusData {
  campus: Campus
  catalog: CatalogItem[]
  fees: FeeRule[]
  insurance: InsurancePlan
  calendar: CalendarWindow[]
  locations: Location[]
  station_hours: { date: string; hours: string }[]
  slots?: Slot[]
}

export type OrderStatus =
  | 'reserved' | 'pending_payment' | 'confirmed' | 'scheduled' | 'received'
  | 'in_storage' | 'delivery_requested' | 'out_for_delivery' | 'completed' | 'cancelled'

export const orderStatusSteps: { status: OrderStatus; label: string }[] = [
  { status: 'reserved', label: 'Reserved' },
  { status: 'confirmed', label: 'Booked & paid' },
  { status: 'scheduled', label: 'Drop-off scheduled' },
  { status: 'received', label: 'Picked up / at station' },
  { status: 'in_storage', label: 'In our warehouse' },
  { status: 'delivery_requested', label: 'Delivery requested' },
  { status: 'out_for_delivery', label: 'Out for delivery / at move-in station' },
  { status: 'completed', label: 'Completed' },
]

/** Ship Ahead has no drop-off: packages arrive, then one delivery at move-in. */
export const shipAheadStatusSteps: { status: OrderStatus; label: string }[] = [
  { status: 'confirmed', label: 'Booked & paid' },
  { status: 'received', label: 'Packages arriving' },
  { status: 'delivery_requested', label: 'Delivery booked' },
  { status: 'out_for_delivery', label: 'Out for delivery' },
  { status: 'completed', label: 'Delivered' },
]

export const statusStepsFor = (service?: string | null) => (service === 'ship_ahead' ? shipAheadStatusSteps : orderStatusSteps)

/** Where an order is on its timeline. A Ship Ahead order back in_storage (no-show or cancelled window) sits with "Packages arriving". */
export const statusStepIndex = (status: string, service?: string | null) =>
  statusStepsFor(service).findIndex((x) => x.status === (service === 'ship_ahead' && status === 'in_storage' ? 'received' : status))

export const orderStatusLabel = (s: string, service?: string | null) =>
  s === 'pending_payment' ? 'Awaiting payment' : s === 'cancelled' ? 'Cancelled'
    : service === 'ship_ahead' && s === 'in_storage' ? 'Packages at our warehouse'
    : (service === 'ship_ahead' ? shipAheadStatusSteps.find((x) => x.status === s)?.label : undefined) ?? orderStatusSteps.find((x) => x.status === s)?.label ?? s
