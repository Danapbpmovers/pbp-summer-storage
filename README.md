# PackStoreShip — student storage site

The new packstoreship.com: Boston student summer storage, Ship Ahead and shipping.
It runs as The UPS Store 0983 program with PBP Movers, legal entity **Piece by Piece Movers LLC**.

**Stack:** Next.js 15 (App Router) + TypeScript + Tailwind 4, Supabase (Postgres, auth, storage),
Stripe (Checkout + saved payment methods), Resend (email), Twilio (SMS). Hosted on Vercel.

## What's here

| Area | Routes |
| --- | --- |
| Marketing | `/`, `/schools`, `/schools/[slug]`, `/how-it-works`, `/pricing` (live calculator), `/ship-ahead`, `/shipping`, `/for-parents`, `/packing-guidelines`, `/faq`, `/about`, `/contact`, `/employment`, `/reviews`, `/terms`, `/privacy` (drafts) |
| Booking | `/book`: 6 steps (school → you → items → coverage → schedule → review & pay), sticky live total, student/parent toggle, “reserve now, add items later”, saved progress |
| Customer | `/app` (orders), `/app/orders/[id]` (timeline, items, charges, pay, request delivery), `/app/orders/[id]/labels` (QR labels to print), `/app/settings` (share with a parent or student) |
| Staff | `/admin` (overview + open owner questions), `/admin/packages` (Ship Ahead unmatched queue), `/admin/orders` (search, status, delivery hold, intake, add charge / charge saved card, refunds), `/admin/claims` (claims queue), `/admin/promos` (promo codes), `/admin/catalog` (prices), `/admin/calendar` (dates + slot capacity), `/api/admin/export` (CSV) |
| Crew | `/crew`: phone screen for stations and the warehouse. Scan a QR label with the camera (or type the code), take intake photos, log weight and bin, add unthawed-fridge or shrinkwrap fees, add items that weren't booked, and mark items received. Over 50 lb adds the overweight fee automatically. |
| Ship Ahead | Each Ship Ahead order gets a code (`SA-` + 5 digits) that families put in the name line of every online order. Crew receives packages in `/crew` → Ship Ahead packages (scan or type the tracking number, match the code, size, label photo, shelf); families get a text and see each package with its photo on the order page. Packages without a code go to `/admin/packages` for the office to match. Families pick a tier (Starter 10 / Standard 20 packages, `fee_rules` rows `ship_ahead_tier_*` with `included_qty`), accept the no-liability terms at booking, and can move up a tier on the order page. Extra, oversize, late and after-delivery package fees are added as packages are received and charged to the saved payment method by a daily cron. Families can paste tracking numbers on the order page; the crew's scan matches them, and a number for a package already waiting unmatched matches it at once. `/admin/ship-ahead` is the office dashboard (daily receiving, orders over their tier, fees due, packages the carrier marked delivered that we haven't scanned). **Delivery:** families book a move-in delivery window (BU move-in days, 4 two-hour windows, capacity 10 each, set in `/admin/calendar`; booking opens on the `ship_ahead_delivery_booking` date) with hall, contact and text consent; drop-off is at the hall entrance, never in-room. `/admin/ship-ahead/delivery` prints the truck list by window and hall and assigns trucks. Crew use `/crew` → Deliver: scan each package onto the truck, tap "15 min away" and "Arrived" (texts go out), take a hand-over photo to mark the stop delivered, or mark a no-show 15 minutes after arriving (packages go back on the shelf and the family is asked to rebook). **Office tools:** managers can waive an unpaid fee with a reason the family sees (order page → Charges), text every open stop on a delivery day, window or truck (delivery lists → Text these stops), and see the season report at `/admin/ship-ahead/report` (orders, money by fee type, packages, deliveries, no-shows) with an orders CSV. |

### Pricing rules

- **Dual pricing, shown as an ACH discount (Massachusetts):** the listed price everywhere is the **card** price.
  Paying by **bank transfer (ACH)** shows an "ACH discount" and pays the stored price. Stored prices are the ACH
  amounts (e.g. $55.00), and the listed card price is stored + 3% (e.g. $56.65). Savings are shown in dollars,
  not as a percent. Set in `src/config/site.ts` → `payments`.
- Prices, fees, coverage, dates, stations and capacity are all data in Supabase, editable in `/admin` with no deploy.
- `src/lib/pricing.ts` is the single pricing engine. The browser uses it for the live cart, and the server re-runs it
  against database prices before charging. It never trusts the browser's total.
- Boxes and materials are sold: add them in Admin → Prices under “Boxes & supplies to buy”.

### Branding

`show_ups_affiliation` in `src/config/site.ts` controls every The UPS Store mention. Colors are tokens in
`src/app/globals.css` (`@theme`). Drop official logo files in `public/` and swap `src/components/Brand.tsx`.

## Set up

1. **Supabase:** create a project, then in the SQL editor run `supabase/migrations/0001_schema.sql`,
   `0002_seed.sql`, `0003_crew_claims_promos.sql`, `0004_ship_ahead_packages.sql`, `0005_ship_ahead_tiers.sql`, `0006_ship_ahead_tracking.sql`, `0007_ship_ahead_delivery.sql`, then `0008_office_tools.sql`. In Auth → URL configuration, set the site URL and add `https://<your-domain>/auth/callback`.
2. **Env:** copy `.env.example` to `.env.local` and fill in the Supabase URL, anon key and service-role key.
3. **Make yourself admin:** book once or sign up, then run
   `update public.profiles set role = 'admin' where email = 'you@…';`
4. **Stripe (your existing account):** add `STRIPE_SECRET_KEY`. Enable **ACH Direct Debit** (us_bank_account) under
   Payment methods. Add a webhook to `https://<your-domain>/api/stripe/webhook` with the events listed at the top of
   `src/app/api/stripe/webhook/route.ts`, and put its signing secret in `STRIPE_WEBHOOK_SECRET`.
   - **Use a restricted key** (`rk_…`) instead of the full secret key. Permissions needed: Checkout Sessions
     (write), Customers (write), PaymentIntents (write), PaymentMethods (read), Refunds (write). Mark
     `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` as **Sensitive** in Vercel.
   - **Stripe library:** `stripe` 23 (API version `2026-11-18.endive`). Checkout uses `allowed_payment_method_types`
     or a Payment Method Configuration (the old `payment_method_types` list no longer exists) and tags each flow with
     an `integration_identifier`. The webhook reads only fields that are stable across API versions.
   - **Lock each price tier** with two Payment Method Configurations (Settings → Payments → Payment methods):
     one with only ACH Direct Debit (`STRIPE_PMC_ACH`), one with cards and wallets but not ACH
     (`STRIPE_PMC_CARD`). Without them the site falls back to an explicit card / bank list.
5. **Email / SMS (optional):** `RESEND_API_KEY`, and for texts `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`,
   `TWILIO_API_KEY_SECRET`, and `TWILIO_MESSAGING_SERVICE_SID` (or `TWILIO_FROM_NUMBER`). Texts go only to customers
   who opted in; ones written 9pm–8am Eastern are scheduled for 8:05am when a Messaging Service is set. Without keys,
   messages are recorded in `message_log`.
6. **Ship Ahead fee charging:** set `CRON_SECRET` (any long random string) in Vercel. `vercel.json` runs
   `/api/cron/ship-ahead-charges` daily; it charges open Ship Ahead fees older than 2 hours to the saved payment method.
   `/api/cron/ship-ahead-tracking` runs daily too: carrier status, a "delivered but not scanned" email after a day,
   one reminder two weeks before the arrival deadline, the "delivery windows are open" email, a reminder to add the
   hall when a window is 3 days out, and the day-before delivery text and email.
   **Carrier tracking (optional):** set `EASYPOST_API_KEY` to show "in transit / delivered by carrier" on tracking
   numbers families enter. Try a test key (`EZTK…`) first. Without a key, tracking numbers still match packages.
7. `npm install && npm run dev`

Without Supabase keys the public site still runs, using the built-in seed catalog in `src/data/seed.ts`.
Booking, accounts and admin show a “not connected yet” notice.

## Editing the seed

`src/data/seed.ts` is the source for the initial catalog. After changing it, run `npm run gen:seed` to regenerate
`supabase/migrations/0002_seed.sql`. The SQL is safe to re-run.

## Not built yet (next phases)

Message templates, reviews collection, UPS rate quotes, paying approved claims through Stripe (claims are marked
paid by hand today), Boston College / storagebc.com campus, and migrating accounts from the old site.

## Claims

Customers report damage or loss from their order page once it's delivered. The window is the campus
`claim_window_days` (3 by default), counted from `delivered_at`, which is set when staff mark the order Completed.
Damage claims require photos. Staff review in `/admin/claims` next to the intake photos taken at drop-off, set
status and the approved amount, and can email the customer on each status change.
