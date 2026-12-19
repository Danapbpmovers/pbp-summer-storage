'use client'
import { useState } from 'react'
import { addressText, type ShipAddress } from '@/lib/shipahead'

// The address families save in Amazon, Target and Walmart, one field per line with a copy button,
// because each retailer's form splits the address the same way.

function Copy({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" aria-label={`Copy ${label}`} className="btn-outline btn-sm shrink-0"
      onClick={async () => { await navigator.clipboard.writeText(value).catch(() => {}); setDone(true); setTimeout(() => setDone(false), 1500) }}>
      {done ? 'Copied' : 'Copy'}
    </button>
  )
}

export default function ShipAddressCard({ address, code }: { address: ShipAddress; code: string }) {
  const rows: [string, string][] = [
    ['Full name', address.name],
    ['Address line 1', address.line1],
    ['Address line 2', address.line2],
    ['City', address.city],
    ['State', address.state],
    ['ZIP', address.zip],
  ]
  return (
    <div className="panel">
      <p className="eyebrow">Your Ship Ahead code</p>
      <p className="mt-1 font-mono text-3xl font-black text-ink-900">{code}</p>
      <h2 className="h3 mt-5">Ship every order to this address</h2>
      <p className="mt-1 text-sm text-stone-600">Save it once in Amazon, Target and Walmart and choose it at checkout. Keep the code in the name: it’s how we match each package to your student.</p>
      <dl className="mt-4 divide-y divide-stone-100 rounded-xl border border-stone-200">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-3 px-3 py-2">
            <div className="min-w-0"><dt className="text-xs font-semibold uppercase tracking-wide text-stone-500">{k}</dt><dd className="truncate font-mono text-[15px] text-ink-900">{v}</dd></div>
            <Copy value={v} label={k} />
          </div>
        ))}
      </dl>
      <div className="mt-3 flex justify-end"><Copy value={addressText(address)} label="whole address" /></div>
      <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-stone-700">
        <li>Use your mobile number as the phone number.</li>
        <li>Don’t choose Amazon Locker, Amazon Hub or store pickup.</li>
        <li>Retailer packaging is fine. Boxes you ship yourself need this address on the carrier label and the code written on two sides.</li>
      </ul>
    </div>
  )
}
