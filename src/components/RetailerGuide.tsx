// How to save the Ship Ahead address at the big retailers. Plain <details> so it works without JS.

const GUIDES: { name: string; steps: string[] }[] = [
  { name: 'Amazon', steps: [
    'Go to Account → Your Addresses → Add address.',
    'Full name: the student’s name and the SA- code, exactly as shown above.',
    'Address line 2: “Ship Ahead BU” and the code. Save it, and pick this address at checkout every time.',
    'Don’t choose Amazon Locker, Hub or a pickup point. Those never reach us.',
  ] },
  { name: 'Target', steps: [
    'Go to Account → Addresses → Add address (or add it at checkout).',
    'Put the SA- code in the last name field after the student’s last name, and in Apt/Suite.',
    'Choose Shipping, not Order Pickup or Drive Up.',
  ] },
  { name: 'Walmart', steps: [
    'Go to Account → Addresses → Add address.',
    'Name: the student’s name with the SA- code. Apt/Suite: “Ship Ahead BU” and the code.',
    'Choose Shipping at checkout, not Pickup or Delivery from store.',
  ] },
  { name: 'IKEA', steps: [
    'Enter the address at checkout and pick parcel or truck delivery to the address.',
    'Put the SA- code in the name and in Address line 2.',
    'Large flat-pack boxes over 50 lb or 36 in long are charged the oversize fee.',
  ] },
]

export default function RetailerGuide() {
  return (
    <div className="space-y-2">
      {GUIDES.map((g) => (
        <details key={g.name} className="rounded-xl border border-stone-200 bg-white px-4 py-3">
          <summary className="cursor-pointer font-semibold">{g.name}</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-stone-700">{g.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        </details>
      ))}
      <p className="text-sm text-stone-600">Any other store works the same way: the code goes in the name and in line 2. Send one order per box if you can, and don’t use gift wrap that hides the label.</p>
    </div>
  )
}
