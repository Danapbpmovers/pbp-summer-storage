import type { Metadata } from 'next'
import Link from 'next/link'
import { priceText } from '@/config/site'
import { shipAheadAddress } from '@/lib/shipahead'
import { defaultCampusSlug, getCampusData } from '@/lib/campus'
import { CtaBand, PageHero, campusDates } from '@/components/ui'

export const revalidate = 300
export const metadata: Metadata = {
  title: 'Ship Ahead to Boston University',
  description: 'Ship online orders from Amazon, Target and Walmart to our warehouse before you arrive in Boston. We text you as each package arrives, store them and deliver when you get to campus.',
  alternates: { canonical: '/ship-ahead' },
}

export default async function ShipAhead() {
  const d = (await getCampusData(defaultCampusSlug))!
  const dates = campusDates(d)
  const fee = d.fees.find((f) => f.code === 'ship_ahead')
  const over = d.fees.find((f) => f.code === 'ship_ahead_oversize')
  const example = shipAheadAddress('Jamie Smith', 'SA-48213', d.campus.short_name)
  return (
    <>
      <PageHero eyebrow="Ship Ahead" title="Arrive in Boston to everything already waiting"
        intro={`Ship online orders and your own boxes to our warehouse before you arrive. We receive them, store them for up to a month and deliver when you get to campus${fee ? `, for ${priceText(fee.amount_cents)} per item` : ''}.`}>
        <Link href={`/book?campus=${d.campus.slug}&service=ship_ahead`} className="btn-primary">Start a Ship Ahead order</Link>
      </PageHero>
      <section className="wrap grid gap-10 py-14 lg:grid-cols-[1.4fr_1fr]">
        <div className="prose-site">
          <h2>How it works</h2>
          <ol>
            <li><strong>Book Ship Ahead.</strong> You get a Ship Ahead code, like <code>SA-48213</code>, for your student.</li>
            <li><strong>Order online and ship to our warehouse.</strong> Use the address below for every Amazon, Target, Walmart or IKEA order, with the code in the name. Save it once as an address and pick it at checkout.</li>
            <li><strong>We text you as packages arrive.</strong> Each package shows in your account with a photo, the day we receive it.</li>
            <li><strong>Request delivery</strong> in your account. We’ll confirm the date, time and where to pick up when you arrive.</li>
          </ol>
          <h2>Addressing rules</h2>
          <ul>
            <li><strong>The code goes in the name line</strong>, after your student’s name. That line always prints on the shipping label, so it’s how we match each package to your student, even when the retailer prints the buyer’s name.</li>
            <li>Use your mobile number as the phone number.</li>
            <li>Don’t choose Amazon Locker, Amazon Hub or store pickup: those packages never reach us.</li>
            <li>Retailer packaging is fine. Boxes you ship yourself need the same address on the carrier label, with the code written on two sides.</li>
            <li>A package without a code waits while we try to match it by name, and may be returned to the sender.</li>
          </ul>
          <h2>Deadline</h2>
          <p>For the fall semester, items must reach the warehouse <strong>by {dates.shipAheadArrival}</strong> for delivery during move-in. At other times of year, they must arrive 7 days before your requested delivery date.</p>
          <h2>Pricing</h2>
          <ul>
            {fee && <li>{priceText(fee.amount_cents)} per item. That includes receiving, up to one month of storage and weekday curbside delivery.</li>}
            {over && <li>{priceText(over.amount_cents)} extra per item over 50 lb or larger than 20×20×20 in.</li>}
          </ul>
        </div>
        <aside className="lg:pt-10">
          <div className="card bg-sand-50">
            <h2 className="h3">Ship to</h2>
            <p className="mt-3 font-mono text-[15px] leading-relaxed text-ink-900">
              {example.name}<br />{example.line1}<br />{example.line2}<br />{example.city}, {example.state} {example.zip}
            </p>
            <p className="hint mt-4">Example for a student named Jamie Smith. Your account shows your own code and address, with a copy button for each line.</p>
          </div>
        </aside>
      </section>
      <CtaBand title="Coming to Boston this fall?" href={`/book?campus=${d.campus.slug}&service=ship_ahead`} cta="Start Ship Ahead" />
    </>
  )
}
