export const money = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

/** Business time zone: every campus is in Boston. Servers (Vercel) run in UTC, so dates and times must name it. */
export const TZ = 'America/New_York'

/** A plain date (2027-08-23) is used as is; a timestamp is first turned into its Boston calendar date,
 *  so a package received at 10pm doesn't show as the next day. */
const parse = (iso: string) => {
  const ymd = iso.length > 10 ? new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ }) : iso.slice(0, 10)
  return new Date(`${ymd}T12:00:00`)
}

export const day = (iso: string, opts: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric', year: 'numeric' }) =>
  parse(iso).toLocaleDateString('en-US', opts)

export const shortDay = (iso: string) => day(iso, { weekday: 'short', month: 'short', day: 'numeric' })

export const range = (start: string, end?: string | null) => {
  if (!end || end === start) return day(start)
  const s = parse(start), e = parse(end)
  if (s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth())
    return `${day(start, { month: 'long', day: 'numeric' })} – ${e.getDate()}, ${e.getFullYear()}`
  return `${day(start, { month: 'long', day: 'numeric' })} – ${day(end)}`
}

export const todayIso = (tz = TZ) => new Date().toLocaleDateString('en-CA', { timeZone: tz })

export const addDays = (iso: string, n: number) => {
  const d = parse(iso)
  d.setDate(d.getDate() + n)
  return d.toLocaleDateString('en-CA')
}

export const inWindow = (iso: string, start: string, end?: string | null) => iso >= start && iso <= (end ?? start)

/** Hour a window label like "9am – 11am" starts (0–23), to sort windows by time rather than alphabetically. */
export const windowStartHour = (w: string | null | undefined) => {
  const m = (w ?? '').match(/^(\d+)(?::\d+)?\s*(am|pm)/i)
  return m ? (Number(m[1]) % 12) + (m[2].toLowerCase() === 'pm' ? 12 : 0) : 99
}

/** +16175550102 → (617) 555-0102. Anything else is returned as is. */
export const phoneText = (p: string | null | undefined) => (p && /^\+1\d{10}$/.test(p) ? `(${p.slice(2, 5)}) ${p.slice(5, 8)}-${p.slice(8)}` : p ?? '')

/** Date and time in Boston, e.g. "Fri, Dec 18, 9:58 PM". */
export const dayTime = (ts: string) =>
  new Date(ts).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Charge status as families and staff read it. */
export const chargeStatusText = (s: string) =>
  ({ open: 'Due', processing: 'Processing', paid: 'Paid', failed: 'Payment failed', refunded: 'Refunded', void: 'Waived' } as Record<string, string>)[s] ?? s
