'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { carrierLabel, carrierStatusText } from '@/lib/shipahead'

// Families paste tracking numbers for packages on the way; each one is matched when it arrives.

export interface ExpectedPackage {
  id: string
  tracking: string
  carrier: string | null
  retailer: string | null
  description: string | null
  carrier_status: string | null
  carrier_eta: string | null
  carrier_delivered_at: string | null
}

const RETAILERS = ['Amazon', 'Target', 'Walmart', 'IKEA', 'Other']
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

export default function ShipTrackingPanel({ orderId, expected, canEdit, tracked }: { orderId: string; expected: ExpectedPackage[]; canEdit: boolean; tracked: boolean }) {
  const router = useRouter()
  const [text, setText] = useState('')
  const [retailer, setRetailer] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const post = async (body: object) => {
    const r = await fetch('/api/orders/ship-tracking', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId, ...body }) })
    return { ok: r.ok, j: await r.json().catch(() => ({})) }
  }

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setMsg(null)
    const { ok, j } = await post({ text, retailer, description })
    setBusy(false)
    if (!ok) { setMsg({ ok: false, text: j.error ?? 'Something went wrong.' }); return }
    const parts = [
      j.added?.length && `Added ${plural(j.added.length, 'tracking number')}.`,
      j.matched?.length && `${plural(j.matched.length, 'package')} already at our warehouse ${j.matched.length === 1 ? 'is' : 'are'} now matched to your order.`,
      j.already?.length && `${plural(j.already.length, 'number')} ${j.already.length === 1 ? 'was' : 'were'} already on this order.`,
      j.elsewhere?.length && `${plural(j.elsewhere.length, 'number')} ${j.elsewhere.length === 1 ? 'is' : 'are'} already entered for another order: ${j.elsewhere.join(', ')}. Contact us if that’s a mistake.`,
      j.invalid?.length && `Skipped ${j.invalid.join(', ')}: not a tracking number.`,
    ].filter(Boolean)
    setMsg({ ok: !j.elsewhere?.length && !j.invalid?.length, text: parts.join(' ') })
    if (j.added?.length || j.matched?.length) { setText(''); setDescription(''); router.refresh() }
  }

  const remove = async (id: string) => {
    if (!confirm('Remove this tracking number?')) return
    const { ok, j } = await post({ remove: id })
    if (!ok) setMsg({ ok: false, text: j.error ?? 'Something went wrong.' })
    router.refresh()
  }

  return (
    <div className="mt-8">
      <h2 className="h3 text-lg">On the way ({expected.length})</h2>
      <p className="mt-1 text-sm text-stone-600">Add tracking numbers from your order emails. Each package then matches on its own when it arrives{tracked ? ', and you’ll see where it is before it reaches us' : ''}. The Ship Ahead code on the label still matters.</p>
      {!!expected.length && (
        <ul className="mt-3 divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white">
          {expected.map((p) => (
            <li key={p.id} className="flex items-start justify-between gap-3 px-4 py-3 text-sm">
              <div>
                <p className="font-semibold text-ink-900">{[p.retailer, p.description].filter(Boolean).join(' · ') || 'Package'}</p>
                <p className="font-mono text-xs text-stone-500">{p.carrier && p.carrier !== 'other' ? `${carrierLabel[p.carrier]} ` : ''}{p.tracking}</p>
                {tracked && <p className={`mt-0.5 ${p.carrier_status === 'delivered' || p.carrier_status === 'failure' || p.carrier_status === 'return_to_sender' ? 'font-semibold text-ink-900' : 'text-stone-600'}`}>{carrierStatusText(p)}</p>}
              </div>
              {canEdit && <button type="button" onClick={() => remove(p.id)} className="text-sm font-semibold text-pbp-700 underline">Remove</button>}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form onSubmit={add} className="mt-3 space-y-3 rounded-xl border border-stone-200 bg-white p-4">
          <label htmlFor="trk" className="label">Tracking numbers</label>
          <textarea id="trk" value={text} onChange={(e) => setText(e.target.value)} rows={3} required placeholder={'1Z999AA10123456784\nTBA123456789000'} className="input font-mono" />
          <p className="hint">One per line, or paste several at once.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="trk-store" className="label">Store (optional)</label>
              <select id="trk-store" value={retailer} onChange={(e) => setRetailer(e.target.value)} className="input">
                <option value="">—</option>
                {RETAILERS.map((r) => <option key={r}>{r}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="trk-what" className="label">What’s inside (optional)</label>
              <input id="trk-what" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={120} placeholder="Desk lamp" className="input" />
            </div>
          </div>
          <button disabled={busy} className="btn-primary btn-sm">{busy ? 'Adding…' : 'Add tracking numbers'}</button>
        </form>
      )}
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`mt-2 text-sm ${msg.ok ? 'text-green-800' : 'text-red-700'}`}>{msg.text}</p>}
    </div>
  )
}
