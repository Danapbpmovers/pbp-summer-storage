'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { priceText } from '@/config/site'

// Shows the order's Ship Ahead tier and lets the family move up one.

interface Tier { code: string; name: string; included: number; amount_cents: number }

export default function ShipTierPanel({ orderId, current, received, upgrades, canChange }: { orderId: string; current: Tier | null; received: number; upgrades: Tier[]; canChange: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const included = current?.included ?? 0
  const over = Math.max(0, received - included)

  const move = async (t: Tier) => {
    if (!current || !confirm(`Move up to ${t.name} (up to ${t.included} packages) for ${priceText(t.amount_cents - current.amount_cents)}?`)) return
    setBusy(t.code); setErr('')
    const r = await fetch('/api/orders/ship-tier', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId, tier: t.code }) })
    const j = await r.json().catch(() => ({}))
    setBusy('')
    if (!r.ok) { setErr(j.error ?? 'Something went wrong.'); return }
    router.replace(`/app/orders/${orderId}?upgraded=1`); router.refresh()
  }

  return (
    <div className="panel">
      <h2 className="h3">{current?.code ? `${current.name} tier` : 'Packages included'}</h2>
      <p className="mt-1 text-stone-700"><strong>{received}</strong> of {included} packages received{over ? `, ${over} over (charged per package)` : ''}.</p>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-sand-100" aria-hidden>
        <div className={`h-full ${received > included ? 'bg-gold-500' : 'bg-ink-900'}`} style={{ width: `${included ? Math.min(100, (received / included) * 100) : 0}%` }} />
      </div>
      {canChange && current && upgrades.length > 0 && (
        <div className="mt-4 space-y-2">
          <p className="text-sm text-stone-600">Expecting more? Moving up costs the difference. Extra-package fees already charged aren’t refunded.</p>
          {upgrades.map((t) => (
            <button key={t.code} type="button" disabled={!!busy} onClick={() => move(t)} className="btn-outline btn-sm w-full justify-between">
              <span>Move up to {t.name} · up to {t.included}</span><span>{busy === t.code ? 'Working…' : `+${priceText(t.amount_cents - current.amount_cents)}`}</span>
            </button>
          ))}
        </div>
      )}
      {err && <p role="alert" className="mt-2 text-sm text-red-700">{err}</p>}
    </div>
  )
}
