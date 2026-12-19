'use client'
import { dayTime, phoneText } from '@/lib/format'
import { useRouter } from 'next/navigation'
import { useMemo, useState } from 'react'

// Ship Ahead: pick a 2-hour curbside window at move-in, the hall, and who meets the truck.

export interface DeliveryWindow { id: string; date: string; window_label: string; left: number }
export interface BookedDelivery { slot_id: string | null; date: string | null; window_label: string | null; hall: string | null; contact_name: string | null; contact_phone: string | null; contact_sms_ok: boolean }
export interface DoneDelivery { at: string; count: number | null; hall: string | null; photoUrl: string | null }

const dayLabel = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })

export default function ShipDeliveryPanel({ orderId, windows, booked, done, opensOn, canEdit, defaults, packages }: {
  orderId: string; windows: DeliveryWindow[]; booked: BookedDelivery | null; done: DoneDelivery | null; opensOn: string | null; canEdit: boolean
  defaults: { name: string; phone: string }; packages: number
}) {
  const router = useRouter()
  const [editing, setEditing] = useState(!booked)
  const [slot, setSlot] = useState(booked?.slot_id ?? '')
  const [hall, setHall] = useState(booked?.hall ?? '')
  const [name, setName] = useState(booked?.contact_name ?? defaults.name)
  const [phone, setPhone] = useState(booked?.contact_phone ? phoneText(booked.contact_phone) : defaults.phone)
  const [smsOk, setSmsOk] = useState(booked?.contact_sms_ok ?? true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const byDate = useMemo(() => {
    const m = new Map<string, DeliveryWindow[]>()
    for (const w of windows) m.set(w.date, [...(m.get(w.date) ?? []), w])
    return [...m.entries()]
  }, [windows])

  const send = async (body: object) => {
    setBusy(true); setErr('')
    const r = await fetch('/api/orders/ship-delivery', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId, ...body }) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setErr(j.error ?? 'Something went wrong.'); return false }
    router.refresh()
    return true
  }

  const doneBlock = done && (
    <>
      <h2 className="h3">Delivered</h2>
      <p className="mt-2 text-stone-700">{dayTime(done.at)}{done.hall ? ` at ${done.hall}` : ''}{done.count ? ` · ${done.count} package${done.count === 1 ? '' : 's'}` : ''}</p>
      {done.photoUrl && <a href={done.photoUrl} target="_blank" rel="noreferrer"><img src={done.photoUrl} alt="Packages handed over at the curb" className="mt-3 w-full rounded-xl object-cover" /></a>}
    </>
  )
  // Everything delivered and nothing waiting: just the record of the hand-over.
  if (done && !booked && !packages) return <div className="panel">{doneBlock}</div>

  return (
    <div className="panel">
      {doneBlock && <div className="mb-5 border-b border-stone-200 pb-5">{doneBlock}</div>}
      <h2 className="h3">{done ? 'Next delivery' : 'Move-in delivery'}</h2>
      <p className="mt-1 text-sm text-stone-600">{done && packages ? `${packages} package${packages === 1 ? ' is' : 's are'} still at our warehouse. ` : ''}We bring {packages === 1 ? 'it' : packages ? `all ${packages} packages` : 'everything'} to the curb outside the residence hall in a 2-hour window. We don’t carry packages inside.</p>
      {booked && !editing && (
        <div className="mt-3 text-stone-700">
          <p className="font-semibold text-ink-900">{booked.date ? dayLabel(booked.date) : ''}, {booked.window_label}</p>
          <p>{booked.hall ? `Outside ${booked.hall}` : <span className="font-semibold text-red-700">Add the residence hall at least 2 days before.</span>}</p>
          <p className="text-sm">Meeting the truck: {booked.contact_name}, {phoneText(booked.contact_phone)}</p>
          {canEdit && <button type="button" onClick={() => setEditing(true)} className="btn-outline btn-sm mt-3">Change</button>}
        </div>
      )}
      {!booked && opensOn && <p className="mt-3 text-stone-700">Delivery windows open {dayLabel(opensOn)}. We’ll email you then.</p>}
      {canEdit && editing && !opensOn && (
        <form className="mt-3 space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await send({ slotId: slot, hall, contactName: name, contactPhone: phone, smsOk })) setEditing(false) }}>
          <fieldset>
            <legend className="label">Window</legend>
            {!byDate.length && <p className="text-sm text-stone-600">No windows are open right now. Call us and we’ll find a time.</p>}
            <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
              {byDate.map(([date, ws]) => (
                <div key={date}>
                  <p className="text-sm font-semibold text-ink-900">{dayLabel(date)}</p>
                  <div className="mt-1 grid grid-cols-2 gap-2">
                    {ws.map((w) => {
                      const full = w.left <= 0 && w.id !== booked?.slot_id
                      return (
                        <label key={w.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${slot === w.id ? 'border-ink-900 bg-sand-50' : 'border-stone-200'} ${full ? 'cursor-not-allowed opacity-50' : ''}`}>
                          <input type="radio" name="slot" value={w.id} checked={slot === w.id} disabled={full} onChange={() => setSlot(w.id)} className="accent-ink-900" required />
                          <span>{w.window_label}{full ? ' · full' : w.left <= 3 ? ` · ${w.left} left` : ''}</span>
                        </label>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor="dl-hall" className="label">Residence hall</label>
            <input id="dl-hall" value={hall} onChange={(e) => setHall(e.target.value)} maxLength={80} placeholder="Warren Towers" className="input" />
            <p className="hint">Don’t know it yet? Add it later, up to 2 days before.</p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div><label htmlFor="dl-name" className="label">Meeting the truck</label><input id="dl-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} className="input" /></div>
            <div><label htmlFor="dl-phone" className="label">Their mobile</label><input id="dl-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required className="input" /></div>
          </div>
          <label className="flex items-start gap-2 text-sm text-stone-700">
            <input type="checkbox" checked={smsOk} onChange={(e) => setSmsOk(e.target.checked)} className="mt-1 h-4 w-4 accent-ink-900" />
            Text this number the day before, when the truck is 15 minutes away, and when it arrives. Message and data rates may apply.
          </label>
          {err && <p role="alert" className="text-sm font-semibold text-red-700">{err}</p>}
          <div className="flex gap-2">
            <button disabled={busy || !slot} className="btn-dark">{busy ? 'Saving…' : booked ? 'Save changes' : 'Book delivery'}</button>
            {booked && <button type="button" onClick={() => { setEditing(false); setErr('') }} className="btn-outline">Back</button>}
          </div>
          {booked && <button type="button" disabled={busy} onClick={() => confirm('Cancel this delivery window?') && send({ cancel: true })} className="text-sm font-semibold text-red-700 underline">Cancel delivery</button>}
        </form>
      )}
      {!editing && err && <p role="alert" className="mt-2 text-sm font-semibold text-red-700">{err}</p>}
    </div>
  )
}
