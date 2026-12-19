'use client'
export default function PrintButton() {
  return <button type="button" onClick={() => window.print()} className="btn-outline btn-sm no-print">Print</button>
}
