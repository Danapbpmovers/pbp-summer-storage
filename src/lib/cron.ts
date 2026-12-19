import 'server-only'
import { timingSafeEqual } from 'node:crypto'

/** Vercel cron requests carry "Authorization: Bearer <CRON_SECRET>". Without CRON_SECRET set, nothing runs. */
export function cronAuthorized(req: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const a = Buffer.from(req.headers.get('authorization') ?? '')
  const b = Buffer.from(`Bearer ${secret}`)
  return a.length === b.length && timingSafeEqual(a, b)
}
