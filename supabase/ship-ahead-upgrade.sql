-- Ship Ahead upgrade: migrations 0004 to 0008 in one file, for the Supabase SQL Editor.
-- Safe to run more than once. Run it before the Ship Ahead code goes live. Regenerate it if 0004–0008 change:
--   cat supabase/migrations/000[4-8]*.sql

-- Ship Ahead phase 1: a code per Ship Ahead order, and one row per package received.
-- Run after 0001–0003.
--
-- Parents put the code (SA- plus 5 digits) in the name line of every online order, so each
-- package can be matched to the student even when the retailer prints the buyer's name.
-- The SA- prefix keeps it apart from item label codes (PSS- plus 7 characters).

-- ------------------------------------------------------------ Ship Ahead code on the order
alter table public.orders add column if not exists ship_code text;
create unique index if not exists orders_ship_code_key on public.orders (ship_code);

create or replace function public.new_ship_code() returns text
language plpgsql as $$
declare c text;
begin
  loop
    c := 'SA-' || lpad((10000 + floor(random() * 90000))::int::text, 5, '0');
    exit when not exists (select 1 from public.orders where ship_code = c);
  end loop;
  return c;
end $$;

create or replace function public.assign_ship_code() returns trigger
language plpgsql as $$
begin
  if new.service = 'ship_ahead' and new.ship_code is null then
    new.ship_code := public.new_ship_code();
  end if;
  return new;
end $$;

drop trigger if exists orders_assign_ship_code on public.orders;
create trigger orders_assign_ship_code before insert or update of service on public.orders
  for each row execute function public.assign_ship_code();

-- Existing Ship Ahead orders get a code too.
update public.orders set ship_code = public.new_ship_code() where service = 'ship_ahead' and ship_code is null;

-- ------------------------------------------------------------ packages
-- One row per package with its own carrier label. order_id is null while a package is unmatched.
create table if not exists public.ship_packages (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.orders on delete set null,
  campus_id uuid references public.campuses,
  status text not null default 'received'
    check (status in ('expected', 'received', 'unmatched', 'on_truck', 'delivered', 'returned')),
  matched_by text check (matched_by in ('code', 'tracking', 'name', 'office')),
  tracking text,                    -- normalised carrier tracking number
  carrier text,                     -- ups, usps, fedex, amazon, dhl, other
  retailer text,
  label_name text,                  -- name as printed on the label (for unmatched packages)
  size_class text check (size_class in ('small', 'medium', 'large', 'oversize')),
  weight_lbs numeric(5,1),
  shelf text,
  photos text[] not null default '{}',
  note text,
  received_at timestamptz,
  received_by uuid references public.profiles,
  matched_at timestamptz,
  matched_by_staff uuid references public.profiles,
  created_at timestamptz not null default now()
);
create index if not exists ship_packages_order_idx on public.ship_packages (order_id, received_at);
create index if not exists ship_packages_status_idx on public.ship_packages (status, received_at);
-- A tracking number is received once; a second scan finds the first row.
create unique index if not exists ship_packages_tracking_key on public.ship_packages (tracking) where tracking is not null;

alter table public.ship_packages enable row level security;

drop policy if exists "read packages" on public.ship_packages;
create policy "read packages" on public.ship_packages for select using (
  order_id is not null and exists (select 1 from public.orders o where o.id = order_id and public.can_view_customer(o.customer_id)));
drop policy if exists "staff packages" on public.ship_packages;
create policy "staff packages" on public.ship_packages for all using (public.is_staff()) with check (public.is_staff());

-- Package photos live in intake-photos under packages/<package id>/…, so a package keeps its
-- photos when it is matched to an order later. Staff can already upload and view any path
-- in the bucket (0001); this lets the family see photos of their own packages.
drop policy if exists "view package photos" on storage.objects;
create policy "view package photos" on storage.objects for select
  using (bucket_id = 'intake-photos' and split_part(name, '/', 1) = 'packages' and exists (
    select 1 from public.ship_packages p join public.orders o on o.id = p.order_id
    where p.id::text = split_part(name, '/', 2) and public.can_view_customer(o.customer_id)));

-- ------------------------------------------------------------ fall 2027 arrival deadline
-- Owner decision (Dec 2026): Ship Ahead packages must arrive by August 10; later ones pay a late fee.
-- Still editable in Admin → Dates & capacity.
update public.calendar_windows set starts_on = '2027-08-10'
 where key = 'ship_ahead_arrival' and starts_on = '2027-08-05';
-- Ship Ahead phase 2: package tiers, per-package fees and the no-liability acknowledgment.
-- Run after 0004. Prices are fee rules, editable in Admin → Prices (enter the ACH price;
-- the listed card price is 3% more).

-- ------------------------------------------------------------ tiers are fee rules with a package count
alter table public.fee_rules add column if not exists included_qty int check (included_qty is null or included_qty > 0);

insert into public.fee_rules (campus_id, code, name, amount_cents, unit, note, included_qty, sort)
select c.id, v.code, v.name, v.amount_cents, v.unit, v.note, v.included_qty, v.sort
from public.campuses c
cross join (values
  ('ship_ahead_tier_10', 'Ship Ahead Starter – up to 10 packages', 24900, 'flat', 'Receiving, storage until move-in and curbside delivery.', 10, 20),
  ('ship_ahead_tier_20', 'Ship Ahead Standard – up to 20 packages', 40000, 'flat', 'Receiving, storage until move-in and curbside delivery.', 20, 21),
  ('ship_ahead_extra', 'Ship Ahead extra package – over your tier', 3999, 'per_item', 'Charged as each extra package arrives.', null, 23),
  ('ship_ahead_late', 'Ship Ahead late package – after the deadline', 1500, 'per_item', 'Arrives after the deadline, before your delivery.', null, 24),
  ('ship_ahead_after_delivery', 'Ship Ahead package after delivery', 2500, 'per_item', 'Arrives after your delivery; goes out on the next delivery run.', null, 25)
) as v(code, name, amount_cents, unit, note, included_qty, sort)
where c.slug = 'boston-university'
on conflict (campus_id, code) do nothing;

-- Oversize is now per package: over 50 lb or longer than 36 in, $25.
update public.fee_rules set name = 'Ship Ahead oversize package', note = 'Over 50 lb or longer than 36 in on any side.'
 where code = 'ship_ahead_oversize' and name = 'Ship Ahead oversize – per item';
update public.fee_rules set amount_cents = 2500 where code = 'ship_ahead_oversize' and amount_cents = 1500;

-- Tier prices: Starter $249, Standard $400; extra packages at the old $39.99 per item.
-- Only rows still at the first draft prices change, so edits made in Admin are kept.
update public.fee_rules f set amount_cents = v.new_cents, active = true
  from (values ('ship_ahead_tier_10', 19900, 24900), ('ship_ahead_tier_10', 37900, 24900), ('ship_ahead_tier_10', 39990, 24900),
               ('ship_ahead_tier_20', 34900, 40000), ('ship_ahead_tier_20', 74900, 40000),
               ('ship_ahead_extra', 1500, 3999), ('ship_ahead_extra', 3700, 3999)) as v(code, old_cents, new_cents)
 where f.code = v.code and f.amount_cents = v.old_cents;

-- No Max tier: Standard plus extra packages covers large orders. Earlier drafts of this file added one.
update public.fee_rules set active = false where code = 'ship_ahead_tier_35';

-- The per-item price is replaced by tiers. Orders booked before keep working.
update public.fee_rules set active = false where code = 'ship_ahead';

-- ------------------------------------------------------------ the tier on the order
alter table public.orders add column if not exists ship_tier text;
alter table public.orders add column if not exists ship_included int;
alter table public.orders add column if not exists liability_waiver_at timestamptz;

-- Orders booked per item: the packages they paid for are their allowance.
update public.orders o set ship_included = (select count(*) from public.order_items i where i.order_id = o.id)
 where o.service = 'ship_ahead' and o.ship_included is null;

-- ------------------------------------------------------------ fees applied to each package
alter table public.ship_packages add column if not exists fees text[] not null default '{}';
create index if not exists charges_open_fee_idx on public.charges (status, fee_code) where status = 'open';
-- Ship Ahead phase 3: tracking numbers families enter ahead of time, carrier status from a
-- tracking service (EasyPost), and reminders. Run after 0005.

-- ------------------------------------------------------------ what families enter, and what the carrier says
alter table public.ship_packages add column if not exists description text;          -- "Desk lamp", typed by the family
alter table public.ship_packages add column if not exists added_by uuid references public.profiles;
alter table public.ship_packages add column if not exists tracker_id text;            -- tracking service's id
alter table public.ship_packages add column if not exists carrier_status text;        -- pre_transit, in_transit, out_for_delivery, delivered, …
alter table public.ship_packages add column if not exists carrier_eta date;
alter table public.ship_packages add column if not exists carrier_delivered_at timestamptz;
alter table public.ship_packages add column if not exists carrier_checked_at timestamptz;
alter table public.ship_packages add column if not exists not_scanned_alert_at timestamptz; -- "carrier says delivered, we haven't scanned it" email sent

create index if not exists ship_packages_expected_idx on public.ship_packages (carrier_checked_at) where status = 'expected';

-- ------------------------------------------------------------ one-time reminders per order
alter table public.orders add column if not exists ship_deadline_reminder_at timestamptz;
alter table public.orders add column if not exists ship_near_limit_at timestamptz;

-- ------------------------------------------------------------ office dashboard: one row per Ship Ahead order
-- security_invoker: the view applies the caller's row-level security, so only staff see every order.
create or replace view public.ship_ahead_order_stats with (security_invoker = true) as
select o.id, o.campus_id, o.ship_code, o.order_number, o.student_first_name, o.student_last_name, o.status,
       o.ship_tier, o.ship_included, o.created_at,
       count(p.id) filter (where p.status in ('received', 'on_truck', 'delivered'))::int as received,
       count(p.id) filter (where p.status = 'expected')::int as expected,
       count(p.id) filter (where p.status = 'expected' and p.carrier_status = 'delivered')::int as carrier_delivered,
       max(p.received_at) as last_received_at,
       (select coalesce(sum(c.amount_cents), 0) from public.charges c
         where c.order_id = o.id and c.status = 'open' and c.fee_code like 'ship\_ahead%')::int as open_fee_cents,
       (select count(*) from public.charges c where c.order_id = o.id and c.status = 'failed')::int as failed_charges
  from public.orders o
  left join public.ship_packages p on p.order_id = o.id
 where o.service = 'ship_ahead'
 group by o.id;

revoke all on public.ship_ahead_order_stats from anon;
grant select on public.ship_ahead_order_stats to authenticated;
-- Ship Ahead phase 4: curbside delivery at move-in. Families book a 2-hour window with the hall and
-- the person meeting the truck; crew loads, texts, hands over with a photo. Run after 0006.

-- ------------------------------------------------------------ delivery windows are slots
alter table public.slots add column if not exists service text check (service is null or service = 'ship_ahead');
create unique index if not exists slots_ship_ahead_key on public.slots (campus_id, date, window_label) where service = 'ship_ahead';

-- BU move-in windows (peak move-in dates), 10 orders per window. Adjust in Admin → Dates & capacity.
insert into public.slots (campus_id, kind, service, date, window_label, capacity)
select c.id, 'delivery', 'ship_ahead', d::date, w, 10
  from public.campuses c
  join public.calendar_windows cw on cw.campus_id = c.id and cw.key = 'peak_move_in'
  cross join lateral generate_series(cw.starts_on, coalesce(cw.ends_on, cw.starts_on), '1 day') d
  cross join unnest(array['9am – 11am', '11am – 1pm', '1pm – 3pm', '3pm – 5pm']) w
 where c.slug = 'boston-university'
on conflict do nothing;

-- Families can book from this date (staff any time).
insert into public.calendar_windows (campus_id, key, label, starts_on)
select id, 'ship_ahead_delivery_booking', 'Ship Ahead delivery windows open', '2027-07-01' from public.campuses where slug = 'boston-university'
on conflict (campus_id, key) do nothing;

-- Booking uses book_slot / release_slot from 0001.

-- ------------------------------------------------------------ the delivery itself
alter table public.appointments add column if not exists contact_name text;
alter table public.appointments add column if not exists contact_phone text;
alter table public.appointments add column if not exists contact_sms_ok boolean not null default false;
alter table public.appointments add column if not exists truck text;
alter table public.appointments add column if not exists day_before_text_at timestamptz;
alter table public.appointments add column if not exists hall_reminder_at timestamptz;
alter table public.appointments add column if not exists near_text_at timestamptz;
alter table public.appointments add column if not exists arrived_at timestamptz;
alter table public.appointments add column if not exists delivered_at timestamptz;
alter table public.appointments add column if not exists delivered_by uuid references public.profiles;
alter table public.appointments add column if not exists handover_photo text;      -- intake-photos/<order id>/handover/…
alter table public.appointments add column if not exists package_count int;
create index if not exists appointments_slot_idx on public.appointments (slot_id) where status in ('requested', 'scheduled');

alter table public.ship_packages add column if not exists delivery_id uuid references public.appointments on delete set null;
alter table public.ship_packages add column if not exists on_truck_at timestamptz;
alter table public.ship_packages add column if not exists delivered_at timestamptz;

-- "Delivery windows are open" email, once per order.
alter table public.orders add column if not exists ship_delivery_invite_at timestamptz;
-- Office tools: waived fees and bulk delivery texts.

-- A manager can waive an open or failed fee. The charge becomes 'void' and keeps who, when and why.
alter table public.charges add column if not exists void_reason text;
alter table public.charges add column if not exists voided_at timestamptz;
alter table public.charges add column if not exists voided_by uuid references public.profiles;

-- Reports and bulk texts read charges and appointments by order and fee type.
create index if not exists charges_fee_code_idx on public.charges (fee_code, status);
