import type { Metadata } from 'next'
import Link from 'next/link'
import { priceText } from '@/config/site'
import { shipAheadAddress } from '@/lib/shipahead'
import { SHIP_AHEAD_FEES, shipTiers, tierShortName } from '@/lib/pricing'
import RetailerGuide from '@/components/RetailerGuide'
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
  const tiers = shipTiers(d.fees)
  const fee = (code: string) => d.fees.find((f) => f.code === code)
  const late = fee('ship_ahead_late')
  const feeText: Record<string, string> = {
    ship_ahead_extra: 'each package over your tier',
    ship_ahead_oversize: 'each package over 50 lb or longer than 36 in',
    ship_ahead_late: `each package that arrives after ${dates.shipAheadArrival}`,
    ship_ahead_after_delivery: 'each package that arrives after your delivery',
  }
  const example = shipAheadAddress('Jamie Smith', 'SA-48213', d.campus.short_name)
  return (
    <>
      <PageHero eyebrow="Ship Ahead" title="Arrive in Boston to everything already waiting"
        intro={`Ship online orders and your own boxes to our warehouse before you arrive. We receive them, store them for up to a month and deliver when you get to campus${tiers.length ? `, from ${priceText(tiers[0].amount_cents)} for up to ${tiers[0].included_qty} packages` : ''}.`}>
        <Link href={`/book?campus=${d.campus.slug}&service=ship_ahead`} className="btn-primary">Start a Ship Ahead order</Link>
      </PageHero>
      <section className="wrap grid gap-10 py-14 lg:grid-cols-[1.4fr_1fr]">
        <div className="prose-site">
          <h2>How it works</h2>
          <ol>
            <li><strong>Book Ship Ahead.</strong> You get a Ship Ahead code, like <code>SA-48213</code>, for your student.</li>
            <li><strong>Order online and ship to our warehouse.</strong> Use the address below for every Amazon, Target, Walmart or IKEA order, with the code in the name. Save it once as an address and pick it at checkout.</li>
            <li><strong>We text you as packages arrive.</strong> Each package shows in your account with a photo, the day we receive it. Paste tracking numbers from your order emails into your account, and you’ll see what’s still on the way.</li>
            <li><strong>Book a delivery window</strong> in your account, from July 1. Pick a two-hour window on a move-in day and add your hall and a mobile number. We text the day before, when we’re 15 minutes away and when we arrive, and we bring everything to your hall entrance. Please be there: after 15 minutes we take the packages back and you rebook. We don’t carry packages into rooms.</li>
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
          <p>For the fall semester, items must reach the warehouse <strong>by {dates.shipAheadArrival}</strong> for delivery during move-in. Later packages are still accepted and delivered{late ? <>, with a {priceText(late.amount_cents)} late fee per package</> : null}.</p>
          <h2>Pricing</h2>
          <p>Pick a tier by how many packages you expect. Each tier includes receiving, a text and photo for every package, storage until move-in and curbside delivery.</p>
          <ul>
            {tiers.map((t) => <li key={t.code}><strong>{tierShortName(t.name)}:</strong> up to {t.included_qty} packages, {priceText(t.amount_cents)}</li>)}
          </ul>
          <p>You can move up a tier from your account at any time before delivery, for the difference. Fees per package, charged to your saved payment method:</p>
          <ul>
            {SHIP_AHEAD_FEES.map((c) => fee(c)).filter((f) => !!f).map((f) => <li key={f!.code}>{priceText(f!.amount_cents)} for {feeText[f!.code]}</li>)}
          </ul>
          <h2>Damage and loss</h2>
          <p>Ship Ahead has no damage coverage. We photograph every package as it arrives and hand it over unopened, so check the retailer’s or carrier’s own protection for anything valuable. See the <Link href="/terms#ship-ahead">Ship Ahead terms</Link>.</p>
          <h2>Saving the address at your store</h2>
          <RetailerGuide />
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
