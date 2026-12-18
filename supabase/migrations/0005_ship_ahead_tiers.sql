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
  ('ship_ahead_tier_35', 'Ship Ahead Max – up to 35 packages', 139965, 'flat', 'Receiving, storage until move-in and curbside delivery.', 35, 22),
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

-- Tier prices: Starter $249, Standard $400; Max and extra packages at the old $39.99 per item.
-- Only rows still at the first draft prices change, so edits made in Admin are kept.
update public.fee_rules f set amount_cents = v.new_cents, active = true
  from (values ('ship_ahead_tier_10', 19900, 24900), ('ship_ahead_tier_10', 37900, 24900), ('ship_ahead_tier_10', 39990, 24900),
               ('ship_ahead_tier_20', 34900, 40000), ('ship_ahead_tier_20', 74900, 40000),
               ('ship_ahead_tier_35', 49900, 139965), ('ship_ahead_tier_35', 129900, 139965),
               ('ship_ahead_extra', 1500, 3999), ('ship_ahead_extra', 3700, 3999)) as v(code, old_cents, new_cents)
 where f.code = v.code and f.amount_cents = v.old_cents;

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
