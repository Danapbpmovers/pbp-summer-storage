import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'
import { adminClient } from '@/lib/supabase/server'
import { chargeSavedMethod, type ChargeResult } from '@/lib/billing'

// Daily job (vercel.json → crons): charges open Ship Ahead fees (extra, oversize, late and
// after-delivery packages, tier upgrades) to each family's saved payment method.
// Vercel sends "Authorization: Bearer <CRON_SECRET>"; without CRON_SECRET set, the job doesn't run.

export const dynamic = 'force-dynamic'

/** Fees younger than this wait for the next run, so a family that pays right away isn't charged twice. */
const GRACE_HOURS = 2

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const a = Buffer.from(req.headers.get('authorization') ?? '')
  const b = Buffer.from(`Bearer ${secret}`)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function GET(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const db = adminClient()
  if (!db) return NextResponse.json({ error: 'database not connected' }, { status: 503 })

  const before = new Date(Date.now() - GRACE_HOURS * 3600_000).toISOString()
  const { data: open } = await db.from('charges').select('id').eq('status', 'open').like('fee_code', 'ship_ahead_%').lt('created_at', before).order('created_at').limit(200)
  const results: Record<ChargeResult, number> = { processing: 0, failed: 0, no_method: 0, skipped: 0 }
  for (const c of open ?? []) results[await chargeSavedMethod(db, c.id, 'auto')]++
  await db.from('audit_events').insert({ action: 'ship_ahead_daily_charges', entity: 'charges', detail: results })
  return NextResponse.json(results)
}
