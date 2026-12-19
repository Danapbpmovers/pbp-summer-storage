'use client'
import { useCallback, useEffect, useState } from 'react'
import { browserClient } from '@/lib/supabase/browser'
import Scanner, { canScanCarrierBarcodes } from './Scanner'
import { shrink } from './shrink'
import { phoneText } from '@/lib/format'
import { deliveryDays, deliveryRun, handOver, loadByTracking, markArrived, noShow, setLoaded, textNear, type Stop } from './deliveryActions'
import { unwrap } from './result'

// Ship Ahead move-in day: load each stop's packages, text the family, hand over at the curb with a photo.

const dayLabel = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })

export default function ShipAheadDeliver() {
  const [days, setDays] = useState<{ date: string; stops: number }[]>([])
  const [date, setDate] = useState('')
  const [stops, setStops] = useState<Stop[]>([])
  const [scan, setScan] = useState('')
  const [scanning, setScanning] = useState(false)
  const [canScan, setCanScan] = useState(false)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  useEffect(() => {
    setCanScan(canScanCarrierBarcodes())
    deliveryDays().then(unwrap).then((d) => { setDays(d); if (d[0]) setDate(d[0].date) }).catch(() => setMsg({ kind: 'err', text: 'Couldn’t load delivery days.' }))
  }, [])
  const reload = useCallback(async () => { if (date) setStops(await deliveryRun(date).then(unwrap)) }, [date])
  useEffect(() => { reload().catch(() => setMsg({ kind: 'err', text: 'Couldn’t load stops.' })) }, [reload])

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key); setMsg(null)
    try { await fn(); if (ok) setMsg({ kind: 'ok', text: ok }); await reload() }
    catch (e) { setMsg({ kind: 'err', text: (e as Error).message || 'Failed' }) }
    setBusy('')
  }

  const loadScan = (code: string) => run('scan', () => loadByTracking(date, code).then(unwrap), 'Loaded ✓').then(() => setScan(''))

  const photo = async (s: Stop, file: File | undefined) => {
    const sb = browserClient()
    if (!file || !sb) return
    await run(`hand-${s.apptId}`, async () => {
      const path = `${s.orderId}/handover/${s.apptId}-${Date.now()}.jpg`
      const { error } = await sb.storage.from('intake-photos').upload(path, await shrink(file), { contentType: 'image/jpeg' })
      if (error) throw new Error('Photo upload failed. Try again.')
      const r = await handOver(s.apptId, path).then(unwrap)
      setMsg({ kind: 'ok', text: `Delivered ${r.delivered} to ${s.student}${r.left ? `. ${r.left} still at the warehouse.` : '.'}` })
    })
  }

  const windows = [...new Set(stops.map((s) => s.window))]

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <label htmlFor="dday" className="sr-only">Delivery day</label>
        <select id="dday" value={date} onChange={(e) => setDate(e.target.value)} className="input min-h-12 flex-1 text-lg">
          {!days.length && <option value="">No delivery days</option>}
          {days.map((d) => <option key={d.date} value={d.date}>{dayLabel(d.date)} · {d.stops} stop{d.stops === 1 ? '' : 's'}</option>)}
        </select>
        <button type="button" onClick={() => run('reload', reload)} className="btn-outline min-h-12">Refresh</button>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); if (scan.trim()) loadScan(scan) }} className="flex gap-2">
        <input value={scan} onChange={(e) => setScan(e.target.value)} placeholder="Scan or type tracking to load" aria-label="Tracking number to load" className="input min-h-12 flex-1 font-mono" />
        {canScan && <button type="button" onClick={() => setScanning(true)} className="btn-outline min-h-12">Scan</button>}
        <button disabled={busy === 'scan'} className="btn-dark min-h-12">Load</button>
      </form>

      {msg && <p role={msg.kind === 'err' ? 'alert' : 'status'} className={`rounded-lg px-3 py-2 font-semibold ${msg.kind === 'err' ? 'bg-red-50 text-red-800' : 'bg-green-50 text-green-900'}`}>{msg.text}</p>}

      {windows.map((w) => (
        <section key={w} className="space-y-3">
          <h2 className="text-lg font-black text-ink-900">{w}</h2>
          {stops.filter((s) => s.window === w).map((s) => {
            const loaded = s.packages.filter((p) => p.status === 'on_truck').length
            const onShelf = s.packages.filter((p) => p.status === 'received').length
            const done = s.status === 'completed', missed = s.status === 'missed'
            return (
              <article key={s.apptId} className={`rounded-xl border bg-white p-4 ${done ? 'border-green-300' : missed ? 'border-stone-200 opacity-60' : 'border-stone-300'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-lg font-bold text-ink-900">{s.hall ?? <span className="text-red-700">No hall yet</span>}</p>
                    <p className="text-sm"><span className="font-mono font-semibold">{s.code}</span> · {s.student}{s.truck ? ` · ${s.truck}` : ''}</p>
                    {s.contactName && <p className="text-sm">Meet: {s.contactName}{s.contactPhone && <> · <a href={`tel:${s.contactPhone}`} className="font-semibold text-pbp-700">{phoneText(s.contactPhone)}</a></>}</p>}
                  </div>
                  <span className={`badge ${done ? 'bg-green-100 text-green-900' : 'bg-sand-100 text-ink-900'}`}>{done ? 'Delivered' : missed ? 'Missed' : `${loaded}/${s.packages.length - s.packages.filter((p) => p.status === 'delivered').length} loaded`}</span>
                </div>
                {!done && !missed && (onShelf > 0 || s.expected > 0) && (
                  <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">
                    {onShelf > 0 ? `${onShelf} still on the shelf. ` : ''}{s.expected > 0 ? `${s.expected} not received yet (in transit).` : ''}
                  </p>
                )}
                {!done && !missed && (
                  <ul className="mt-3 divide-y divide-stone-100">
                    {s.packages.filter((p) => p.status !== 'delivered').map((p) => (
                      <li key={p.id}>
                        <label className="flex min-h-11 items-center gap-3 text-sm">
                          <input type="checkbox" className="h-6 w-6 accent-ink-900" checked={p.status === 'on_truck'} disabled={!!busy}
                            onChange={(e) => run(`p-${p.id}`, () => setLoaded(p.id, s.apptId, e.target.checked).then(unwrap))} />
                          <span className="w-16 font-mono font-semibold">{p.shelf ?? '—'}</span>
                          <span className="capitalize">{p.size ?? ''}</span>
                          <span className="ml-auto font-mono text-xs text-stone-500">{p.tracking ? `…${p.tracking.slice(-6)}` : ''}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
                {!done && !missed && (
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button type="button" disabled={!!busy || !!s.nearTextAt} onClick={() => run(`n-${s.apptId}`, () => textNear(s.apptId).then(unwrap), 'Texted: 15 minutes away')} className="btn-outline min-h-12">{s.nearTextAt ? '15-min text sent' : 'Text: 15 min away'}</button>
                    <button type="button" disabled={!!busy} onClick={() => run(`a-${s.apptId}`, () => markArrived(s.apptId).then(unwrap), 'Texted: we’re here')} className="btn-outline min-h-12">{s.arrivedAt ? 'Arrived ✓' : 'Arrived'}</button>
                    <label className={`btn-dark col-span-2 min-h-12 cursor-pointer justify-center ${loaded ? '' : 'pointer-events-none opacity-50'}`}>
                      {busy === `hand-${s.apptId}` ? 'Saving…' : `Hand over ${loaded}: take photo`}
                      <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={!loaded || !!busy} onChange={(e) => photo(s, e.target.files?.[0])} />
                    </label>
                    {s.arrivedAt && <button type="button" disabled={!!busy} onClick={() => confirm('No one came after 15 minutes? Packages go back to the warehouse.') && run(`x-${s.apptId}`, () => noShow(s.apptId).then(unwrap), 'Marked missed. The family was told to rebook.')} className="col-span-2 text-sm font-semibold text-red-700 underline">No-show</button>}
                  </div>
                )}
              </article>
            )
          })}
        </section>
      ))}
      {date && !stops.length && <p className="text-stone-600">No deliveries booked for this day.</p>}
      {scanning && <Scanner kind="carrier" onCode={(c) => { setScanning(false); loadScan(c) }} onClose={() => setScanning(false)} />}
    </div>
  )
}
