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
