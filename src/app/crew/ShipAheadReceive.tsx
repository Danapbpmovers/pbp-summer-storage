'use client'
import { useCallback, useEffect, useState } from 'react'
import { browserClient } from '@/lib/supabase/browser'
import { carrierLabel, SIZE_CLASSES, type SizeClass } from '@/lib/shipahead'
import Scanner, { canScanCarrierBarcodes } from './Scanner'
import { shrink } from './shrink'
import { unwrap } from './result'
import { checkTracking, findShipOrders, receivePackage, type ShipMatch } from './packageActions'

// Ship Ahead receiving: scan the tracking barcode, match the Ship Ahead code, size, photo, shelf.
// One package at a time; the screen resets for the next one after each save.

const blank = () => ({
  id: crypto.randomUUID(),
  tracking: '', carrier: null as string | null,
  query: '', results: [] as ShipMatch[], match: null as ShipMatch | null, matchedBy: null as 'code' | 'tracking' | 'name' | null,
  unmatched: false, labelName: '',
  size: '' as SizeClass | '', weight: '', shelf: '', note: '',
  photo: null as { path: string; preview: string } | null,
})

export default function ShipAheadReceive() {
  const [p, setP] = useState(blank)
  const [canScan, setCanScan] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null)
  const [recent, setRecent] = useState<{ id: string; who: string; shelf: string | null }[]>([])

  useEffect(() => { setCanScan(canScanCarrierBarcodes()) }, [])
  const set = (patch: Partial<ReturnType<typeof blank>>) => setP((x) => ({ ...x, ...patch }))

  const pick = useCallback((m: ShipMatch, by: 'code' | 'tracking' | 'name') =>
    setP((x) => ({ ...x, match: m, matchedBy: by, results: [], unmatched: false, shelf: x.shelf || m.lastShelf || '' })), [])

  const onTracking = useCallback(async (raw: string) => {
    setScanning(false); setMsg(null)
    setP((x) => ({ ...x, tracking: raw.trim() }))
    if (!raw.trim()) return
    setBusy(true)
    try {
      const r = await checkTracking(raw).then(unwrap)
      if (!r.tracking) setMsg({ kind: 'warn', text: 'That doesn’t look like a tracking number. Fix it or clear it.' })
      else if (r.duplicate) setMsg({ kind: 'err', text: `Already received${r.duplicate.code ? ` for ${r.duplicate.code}` : ''}${r.duplicate.shelf ? `, shelf ${r.duplicate.shelf}` : ''}. Don’t receive it twice.` })
      else {
        setP((x) => ({ ...x, tracking: r.tracking!, carrier: r.carrier }))
        if (r.expected) { pick(r.expected, 'tracking'); setMsg({ kind: 'ok', text: `Matched by tracking: ${r.expected.code}` }) }
      }
    } catch { setMsg({ kind: 'err', text: 'Lookup failed. Check your connection.' }) }
    setBusy(false)
  }, [pick])

  const search = async () => {
    if (!p.query.trim()) return
    setBusy(true); setMsg(null)
    try {
      const results = await findShipOrders(p.query).then(unwrap)
      const byCode = /\d{5}/.test(p.query)
      if (results.length === 1 && byCode) pick(results[0], 'code')
      else {
        set({ results, match: null })
        if (!results.length) setMsg({ kind: 'warn', text: byCode ? 'No order with that code. Check the digits, or send it to Unmatched.' : 'No Ship Ahead student by that name.' })
      }
    } catch { setMsg({ kind: 'err', text: 'Search failed. Check your connection.' }) }
    setBusy(false)
  }

  const photo = async (file: File | undefined) => {
    const sb = browserClient()
    if (!file || !sb) return
    setBusy(true); setMsg(null)
    try {
      const path = `packages/${p.id}/${Date.now()}.jpg`
      const blob = await shrink(file)
      const { error } = await sb.storage.from('intake-photos').upload(path, blob, { contentType: 'image/jpeg' })
      if (error) throw new Error()
      set({ photo: { path, preview: URL.createObjectURL(blob) } })
    } catch { setMsg({ kind: 'err', text: 'Photo upload failed. Try again.' }) }
    setBusy(false)
  }

  const ready = !!p.size && !!p.photo && (p.match ? true : p.unmatched && !!p.labelName.trim())

  const save = async () => {
    setBusy(true); setMsg(null)
    try {
      const r = await receivePackage({
        id: p.id, orderId: p.match?.orderId ?? null, matchedBy: p.matchedBy,
        tracking: p.tracking, size: p.size, weight: p.weight, shelf: p.shelf, labelName: p.labelName, note: p.note, photoPath: p.photo?.path ?? null,
      }).then(unwrap)
      const who = r.matched ? `${r.code} · ${r.student}` : `Unmatched · ${p.labelName.trim()}`
      setRecent((x) => [{ id: r.id, who, shelf: r.shelf }, ...x].slice(0, 10))
      setMsg({ kind: 'ok', text: r.matched ? `Received ✓ ${r.code}${r.shelf ? ` → shelf ${r.shelf}` : ''}${r.count ? ` (${r.count} in)` : ''}${r.fees.length ? `. Fee added: ${r.fees.join(', ')}` : ''}` : `Saved to Unmatched${r.shelf ? ` → shelf ${r.shelf}` : ''}. The office will match it.` })
      setP(blank())
      window.scrollTo({ top: 0 })
    } catch (e) { setMsg({ kind: 'err', text: (e as Error).message || 'Failed' }) }
    setBusy(false)
  }

  const box = 'min-h-14 w-full rounded-xl border-2 border-black px-3 text-lg'
  return (
    <div>
      {msg && <p role={msg.kind === 'err' ? 'alert' : 'status'} className={`mb-4 rounded-xl px-4 py-3 text-lg font-bold ${msg.kind === 'ok' ? 'bg-green-700 text-white' : msg.kind === 'warn' ? 'bg-gold-500 text-black' : 'bg-red-700 text-white'}`}>{msg.text}</p>}
      {busy && <p className="mb-4 text-center font-semibold text-stone-600" role="status">Working…</p>}

      <section aria-labelledby="t-h" className="space-y-2">
        <h2 id="t-h" className="font-black">1. Tracking number <span className="font-semibold text-stone-500">(optional)</span></h2>
        {canScan && (
          <button type="button" onClick={() => setScanning(true)} className="flex min-h-16 w-full items-center justify-center gap-3 rounded-2xl bg-ink-900 text-xl font-black text-white active:bg-ink-800">
            <svg className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10" /></svg>
            Scan carrier barcode
          </button>
        )}
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); onTracking(p.tracking) }}>
          <label htmlFor="trk" className="sr-only">Tracking number</label>
          <input id="trk" value={p.tracking} onChange={(e) => set({ tracking: e.target.value.toUpperCase(), carrier: null })} placeholder="1Z…, TBA…, 9400…" autoCapitalize="characters" autoCorrect="off" className={`${box} font-mono`} />
          <button className="min-h-14 rounded-xl border-2 border-black px-4 font-bold">Check</button>
        </form>
        {p.carrier && <p className="font-semibold">{carrierLabel[p.carrier]}</p>}
      </section>

      <section aria-labelledby="m-h" className="mt-6 space-y-2">
        <h2 id="m-h" className="font-black">2. Ship Ahead code (SA-) or name</h2>
        {p.match ? (
          <div className="rounded-2xl border-2 border-green-700 p-4">
            <p className="font-mono text-2xl font-black">{p.match.code}</p>
            <p className="text-xl font-bold">{p.match.student}</p>
            <p className="mt-1">#{p.match.orderNumber} · {p.match.received} received so far{p.match.lastShelf ? ` · last shelf ${p.match.lastShelf}` : ''}</p>
            {p.matchedBy === 'name' && <p className="mt-2 rounded-lg bg-gold-500 px-3 py-1 font-bold">Matched by name: check the label with a second person.</p>}
            <button type="button" onClick={() => set({ match: null, matchedBy: null })} className="mt-3 font-bold underline">Change</button>
          </div>
        ) : (
          <>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); search() }}>
              <label htmlFor="q" className="sr-only">Ship Ahead code or student name</label>
              <input id="q" value={p.query} onChange={(e) => set({ query: e.target.value })} placeholder="48213 or Smith" inputMode="text" autoCorrect="off" className={box} />
              <button className="min-h-14 rounded-xl border-2 border-black px-4 font-bold">Find</button>
            </form>
            {p.results.length > 0 && (
              <ul className="space-y-2">
                {p.results.map((m) => (
                  <li key={m.orderId}>
                    <button type="button" onClick={() => pick(m, /\d{5}/.test(p.query) ? 'code' : 'name')} className="w-full rounded-xl border-2 border-black px-4 py-3 text-left">
                      <span className="font-mono font-black">{m.code}</span> · <span className="font-bold">{m.student}</span>
                      <span className="block text-sm text-stone-600">#{m.orderNumber} · {m.received} received</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <label className="flex min-h-12 items-center gap-3 font-bold">
              <input type="checkbox" checked={p.unmatched} onChange={(e) => set({ unmatched: e.target.checked })} className="h-6 w-6 accent-ink-900" />
              No code and no match: send to Unmatched
            </label>
            {p.unmatched && (
              <div>
                <label htmlFor="ln" className="mb-1 block font-bold">Name on the label</label>
                <input id="ln" value={p.labelName} onChange={(e) => set({ labelName: e.target.value })} className={box} />
              </div>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="s-h" className="mt-6">
        <h2 id="s-h" className="mb-2 font-black">3. Size</h2>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-labelledby="s-h">
          {SIZE_CLASSES.map((s) => (
            <button key={s.key} type="button" role="radio" aria-checked={p.size === s.key} onClick={() => set({ size: s.key })}
              className={`min-h-16 rounded-xl border-2 px-2 font-bold ${p.size === s.key ? 'border-ink-900 bg-ink-900 text-white' : 'border-black'}`}>
              {s.label}<span className="block text-sm font-semibold opacity-80">{s.hint}</span>
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="p-h" className="mt-6">
        <h2 id="p-h" className="mb-2 font-black">4. Photo of the label</h2>
        <div className="flex items-center gap-3">
          {p.photo && <img src={p.photo.preview} alt="Package label" className="h-24 w-24 rounded-xl object-cover" />}
          <label className="flex h-24 w-24 shrink-0 cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-black text-sm font-bold">
            <span className="text-3xl leading-none">+</span>{p.photo ? 'Retake' : 'Photo'}
            <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => photo(e.target.files?.[0])} />
          </label>
        </div>
      </section>

      <section className="mt-6 grid grid-cols-2 gap-3">
        <div><label htmlFor="pw" className="mb-1 block font-bold">Weight (lb)</label><input id="pw" inputMode="decimal" value={p.weight} onChange={(e) => set({ weight: e.target.value })} className={box} /></div>
        <div><label htmlFor="ps" className="mb-1 block font-bold">Shelf</label><input id="ps" value={p.shelf} onChange={(e) => set({ shelf: e.target.value.toUpperCase() })} className={box} /></div>
        <div className="col-span-2"><label htmlFor="pn" className="mb-1 block font-bold">Note (damage, etc.)</label><input id="pn" value={p.note} onChange={(e) => set({ note: e.target.value })} className={box} /></div>
      </section>

      {recent.length > 0 && (
        <section className="mt-8">
          <p className="mb-2 font-black">Received this session</p>
          <ul className="divide-y divide-stone-200 rounded-xl border border-stone-300">
            {recent.map((r) => <li key={r.id} className="flex justify-between gap-3 px-3 py-2"><span className="truncate">{r.who}</span><span className="shrink-0 font-mono text-stone-600">{r.shelf ?? ''}</span></li>)}
          </ul>
        </section>
      )}

      <div className="fixed inset-x-0 bottom-0 border-t-2 border-black bg-white p-3">
        <button type="button" disabled={busy || !ready} onClick={save} className="mx-auto block min-h-16 w-full max-w-lg rounded-2xl bg-green-700 text-2xl font-black text-white active:bg-green-800 disabled:opacity-40">
          {p.match || !p.unmatched ? 'Receive package' : 'Save to Unmatched'}
        </button>
      </div>

      {scanning && <Scanner kind="carrier" onCode={onTracking} onClose={() => setScanning(false)} />}
    </div>
  )
}
