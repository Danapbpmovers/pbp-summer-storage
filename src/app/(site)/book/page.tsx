import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import BookingWizard from '@/components/book/BookingWizard'
import { defaultCampusSlug, getCampusData, listCampuses } from '@/lib/campus'
import { getSession, serverClient } from '@/lib/supabase/server'
import { isSupabaseConfigured } from '@/lib/supabase/env'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Book storage', robots: { index: false } }

export default async function BookPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams
  const slug = sp.campus ?? defaultCampusSlug
  const [campuses, data, session] = await Promise.all([listCampuses(), getCampusData(slug), getSession()])
  if (!data) redirect('/schools')
  if (!data.campus.bookable) redirect(`/schools/${data.campus.slug}`)

  const items: Record<string, number> = {}
  for (const pair of (sp.items ?? '').split(',')) {
    const [id, n] = pair.split(':')
    if (id && data.catalog.some((c) => c.id === id)) items[id] = Math.min(99, Math.max(0, parseInt(n, 10) || 0))
  }
  const p = session?.profile
  // Booking a second service: start from the student on the family's latest order, not the signed-in person.
  const { data: last } = session
    ? await (await serverClient())!.from('orders').select('booked_by, student_first_name, student_last_name, student_email, student_phone')
      .eq('customer_id', session.userId).neq('status', 'cancelled').order('created_at', { ascending: false }).limit(1).maybeSingle()
    : { data: null }
  const as = sp.as === 'parent' || sp.as === 'student' ? sp.as : last?.booked_by === 'parent' || p?.account_type === 'parent' ? 'parent' : 'student'
  const prefill = session ? {
    student: last
      ? { first_name: last.student_first_name ?? '', last_name: last.student_last_name ?? '', email: last.student_email ?? '', phone: last.student_phone ?? '' }
      : as === 'student' ? { first_name: p?.first_name ?? '', last_name: p?.last_name ?? '', email: session.email, phone: p?.phone ?? '' } : null,
    parent: as === 'parent' ? { name: `${p?.first_name ?? ''} ${p?.last_name ?? ''}`.trim(), email: session.email, phone: p?.phone ?? '' } : null,
  } : null

  return (
    <BookingWizard
      campuses={campuses}
      data={data}
      initial={{ campus: data.campus.slug, as, service: sp.service === 'ship_ahead' ? 'ship_ahead' : 'storage', items, fresh: sp.also === '1', serviceFromLink: sp.service === 'ship_ahead' || sp.service === 'storage' }}
      prefill={prefill}
      signedIn={session ? { email: session.email, first_name: p?.first_name ?? '', last_name: p?.last_name ?? '', phone: p?.phone ?? '' } : null}
      backendReady={isSupabaseConfigured && !!process.env.SUPABASE_SERVICE_ROLE_KEY}
    />
  )
}
