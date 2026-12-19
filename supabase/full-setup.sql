-- Full database setup for a new, empty Supabase project: migrations 0001 to 0008 in one file.
-- Only for a project with no tables yet. For a project that already has 0001-0003, use ship-ahead-upgrade.sql.
-- Regenerate it if a migration changes:  cat supabase/migrations/000[1-8]*.sql

-- PackStoreShip — schema. Multi-campus from day one.
-- Apply with `supabase db push`, or paste into the Supabase SQL editor, then run 0002_seed.sql.

create extension if not exists "pgcrypto";

-- ============================================================ campuses & catalog

create table public.campuses (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  short_name text not null,
  timezone text not null default 'America/New_York',
  active boolean not null default true,
  bookable boolean not null default false,
  service_radius_miles numeric(4,1) not null default 1,
  in_room_pickup boolean not null default false,
  official_partner_copy text,
  official_partner_confirmed boolean not null default false,   -- copy only shows when true
  seo_title text,
  seo_description text,
  extended_storage_month_cents int,                             -- NEEDS_OWNER: unpublished rate, no default
  sort int not null default 0
);

create type public.location_type as enum ('store', 'move_out_station', 'move_in_station', 'warehouse', 'curbside_zone');

create table public.locations (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references public.campuses on delete cascade,
  type public.location_type not null,
  name text not null,
  address text,
  active boolean not null default true,
  sort int not null default 0
);

create table public.station_hours (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references public.campuses on delete cascade,
  date date not null,
  hours text not null,
  unique (campus_id, date)
);

create table public.catalog_items (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references public.campuses on delete cascade,
  category text not null,
  name text not null,
  price_cents int not null check (price_cents >= 0),
  note text,
  dimensions text,
  image_url text,
  service_types text[] not null default '{storage}',
  active boolean not null default true,
  sort int not null default 0,
  updated_at timestamptz not null default now()
);

create table public.fee_rules (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references public.campuses on delete cascade,
  code text not null,
  name text not null,
  amount_cents int not null check (amount_cents >= 0),
  unit text not null default 'flat' check (unit in ('flat', 'per_item', 'per_lb')),
  note text,
  included_qty int check (included_qty is null or included_qty > 0),   -- Ship Ahead tiers: packages included
  active boolean not null default true,
  sort int not null default 0,
  unique (campus_id, code)
);

create table public.insurance_plans (
  campus_id uuid primary key references public.campuses on delete cascade,
  included_cents int not null default 30000,
  addon_cents_per_100 int not null default 300,
  max_per_box_cents int,
  max_per_order_cents int,
  claim_window_days int not null default 3
);

create table public.calendar_windows (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references public.campuses on delete cascade,
  key text not null,
  label text not null,
  starts_on date not null,
  ends_on date,
  confirmed boolean not null default false,
  unique (campus_id, key)
);

-- Capacity-limited appointment slots (station drop-off windows, curbside routes, deliveries).
create type public.slot_kind as enum ('station_dropoff', 'curbside_pickup', 'delivery');

create table public.slots (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references public.campuses on delete cascade,
  location_id uuid references public.locations on delete cascade,
  kind public.slot_kind not null,
  date date not null,
  window_label text not null,
  capacity int not null check (capacity >= 0),
  booked int not null default 0 check (booked >= 0),
  constraint slot_not_overbooked check (booked <= capacity)
);
create index on public.slots (campus_id, kind, date);

create table public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  campus_id uuid references public.campuses on delete cascade,   -- null = all campuses
  percent_off int check (percent_off between 1 and 100),
  amount_off_cents int check (amount_off_cents > 0),
  expires_on date,
  max_uses int,
  uses int not null default 0,
  active boolean not null default true,
  check ((percent_off is null) <> (amount_off_cents is null))
);

-- ============================================================ people

create type public.user_role as enum ('customer', 'crew', 'campus_manager', 'finance', 'admin');

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  email text not null,
  first_name text not null default '',
  last_name text not null default '',
  phone text not null default '',
  student_id text,
  class_year text,
  campus_id uuid references public.campuses,
  account_type text not null default 'student' check (account_type in ('student', 'parent')),
  referral_source text,
  sms_consent boolean not null default false,
  sms_consent_at timestamptz,
  marketing_consent boolean not null default false,
  terms_accepted_at timestamptz,
  stripe_customer_id text,
  default_payment_method text check (default_payment_method in ('ach', 'card')),
  role public.user_role not null default 'customer',
  created_at timestamptz not null default now()
);

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare m jsonb := coalesce(new.raw_user_meta_data, '{}');
begin
  insert into public.profiles (id, email, first_name, last_name, phone, student_id, class_year, campus_id,
                               account_type, referral_source, sms_consent, sms_consent_at, marketing_consent, terms_accepted_at)
  values (
    new.id, new.email,
    coalesce(m->>'first_name', ''), coalesce(m->>'last_name', ''), coalesce(m->>'phone', ''),
    nullif(m->>'student_id', ''), nullif(m->>'class_year', ''),
    (select id from public.campuses where slug = m->>'campus_slug'),
    coalesce(nullif(m->>'account_type', ''), 'student'),
    nullif(m->>'referral_source', ''),
    coalesce((m->>'sms_consent')::boolean, false),
    case when (m->>'sms_consent')::boolean then now() end,
    coalesce((m->>'marketing_consent')::boolean, false),
    case when (m->>'terms_accepted')::boolean then now() end
  );
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.staff_role() returns public.user_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and role <> 'customer';
$$;

create function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select public.staff_role() is not null;
$$;

create function public.is_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.staff_role() in ('campus_manager', 'admin'), false);
$$;

create function public.protect_profile() returns trigger
language plpgsql as $$
begin
  -- auth.uid() is null for the service role (server code), which may set stripe_customer_id.
  if auth.uid() is not null and not public.is_manager()
     and (new.role is distinct from old.role or new.stripe_customer_id is distinct from old.stripe_customer_id) then
    raise exception 'Not allowed';
  end if;
  return new;
end $$;

create trigger profiles_protect before update on public.profiles
  for each row execute function public.protect_profile();

-- ============================================================ orders

create sequence public.order_number_seq start 270001;

create type public.order_status as enum
  ('reserved', 'pending_payment', 'confirmed', 'scheduled', 'received',
   'in_storage', 'delivery_requested', 'out_for_delivery', 'completed', 'cancelled');

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number int not null unique default nextval('public.order_number_seq'),
  customer_id uuid not null references public.profiles on delete restrict,
  campus_id uuid not null references public.campuses,
  service text not null check (service in ('storage', 'ship_ahead')),
  season text not null,
  status public.order_status not null default 'reserved',
  booked_by text not null default 'student' check (booked_by in ('student', 'parent')),
  student_first_name text not null default '',
  student_last_name text not null default '',
  student_email text,
  student_phone text,
  student_school_id text,
  dropoff_address text,
  declared_value_cents int not null default 30000,
  dropoff_method text not null default 'undecided' check (dropoff_method in ('station', 'curbside', 'undecided')),
  return_method text not null default 'undecided' check (return_method in ('on_campus', 'off_campus', 'ship', 'extended', 'undecided')),
  return_hall text,
  return_address text,
  proxy_name text,
  proxy_phone text,
  notes text,
  promo_code text,
  quoted_cents int not null default 0,
  paid_cents int not null default 0,
  delivery_hold boolean not null default false,
  early_withdrawal boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.orders (customer_id);
create index on public.orders (campus_id, status);

-- Parent/student collaborators on an order owner's account.
create table public.collaborators (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles on delete cascade,
  email text not null,
  user_id uuid references public.profiles on delete cascade,
  can_pay boolean not null default true,
  can_schedule boolean not null default true,
  can_edit_items boolean not null default false,
  invited_at timestamptz not null default now(),
  accepted_at timestamptz,
  unique (owner_id, email)
);

create function public.can_view_customer(customer uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select customer = auth.uid()
      or public.is_staff()
      or exists (
        select 1 from public.collaborators c
        where c.owner_id = customer
          and (c.user_id = auth.uid() or lower(c.email) = lower(auth.jwt()->>'email'))
      );
$$;

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders on delete cascade,
  catalog_item_id uuid references public.catalog_items on delete set null,
  name text not null,                 -- snapshot
  category text,
  unit_price_cents int not null,      -- snapshot
  label_code text not null unique,    -- printed as QR + text
  actual_name text,                   -- set by crew if it differs
  weight_lbs numeric(5,1),
  warehouse_bin text,
  photos text[] not null default '{}',
  status text not null default 'expected' check (status in ('expected', 'received', 'in_storage', 'out', 'delivered', 'missing')),
  received_at timestamptz,
  received_by uuid references public.profiles,
  created_at timestamptz not null default now()
);
create index on public.order_items (order_id);

create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders on delete cascade,
  kind public.slot_kind not null,
  slot_id uuid references public.slots,
  location_id uuid references public.locations,
  date date,
  window_label text,
  address text,
  hall text,
  status text not null default 'requested' check (status in ('requested', 'scheduled', 'completed', 'missed', 'cancelled')),
  notes text,
  created_at timestamptz not null default now()
);
create index on public.appointments (order_id);
create index on public.appointments (date, kind);

-- Charges and payments. One row per charge (booking, overage, fee, delivery…).
create table public.charges (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders on delete cascade,
  customer_id uuid not null references public.profiles,
  description text not null,
  amount_cents int not null,
  fee_code text,
  payment_method text check (payment_method in ('ach', 'card')),
  card_fee_cents int not null default 0,          -- dual pricing: card fee added on top of amount_cents
  status text not null default 'open' check (status in ('open', 'processing', 'paid', 'failed', 'refunded', 'void')),
  stripe_checkout_session_id text,
  stripe_payment_intent_id text,
  refunded_cents int not null default 0,
  created_by uuid references public.profiles,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
create index on public.charges (order_id);

create table public.shipments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders on delete cascade,
  direction text not null check (direction in ('inbound', 'outbound')),
  carrier text,
  tracking text,
  actual_cost_cents int,
  billed_cost_cents int,
  created_at timestamptz not null default now()
);

create table public.claims (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders on delete cascade,
  customer_id uuid not null references public.profiles,
  order_item_id uuid references public.order_items,
  description text not null,
  amount_claimed_cents int,
  photos text[] not null default '{}',
  status text not null default 'submitted' check (status in ('submitted', 'reviewing', 'approved', 'denied', 'paid')),
  created_at timestamptz not null default now()
);

create table public.message_log (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.profiles on delete cascade,
  order_id uuid references public.orders on delete cascade,
  channel text not null check (channel in ('email', 'sms')),
  template text not null,
  recipient text not null,
  subject text,
  body text not null,
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'logged_only')),
  provider_id text,
  created_at timestamptz not null default now()
);

create table public.audit_events (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles,
  action text not null,
  entity text not null,
  entity_id text,
  detail jsonb,
  created_at timestamptz not null default now()
);

create table public.reminder_signups (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  campus_slug text,
  created_at timestamptz not null default now()
);

-- ============================================================ booking a slot atomically

-- Called by the server (service role) when an order books a capacity slot.
create function public.book_slot(p_slot uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare ok boolean;
begin
  update public.slots set booked = booked + 1
   where id = p_slot and booked < capacity
  returning true into ok;
  return coalesce(ok, false);
end $$;
revoke execute on function public.book_slot(uuid) from public, anon, authenticated;

create function public.release_slot(p_slot uuid) returns void
language sql security definer set search_path = public as $$
  update public.slots set booked = greatest(booked - 1, 0) where id = p_slot;
$$;
revoke execute on function public.release_slot(uuid) from public, anon, authenticated;

create function public.use_promo(p_code text) returns void
language sql security definer set search_path = public as $$
  update public.promo_codes set uses = uses + 1 where upper(code) = upper(p_code);
$$;
revoke execute on function public.use_promo(text) from public, anon, authenticated;

-- ============================================================ row level security

do $$
declare t text;
begin
  foreach t in array array['campuses','locations','station_hours','catalog_items','fee_rules','insurance_plans','calendar_windows','slots',
                           'promo_codes','profiles','orders','collaborators','order_items','appointments','charges','shipments',
                           'claims','message_log','audit_events','reminder_signups']
  loop execute format('alter table public.%I enable row level security', t); end loop;
end $$;

-- Public reference data: everyone reads; managers write.
do $$
declare t text;
begin
  foreach t in array array['campuses','locations','station_hours','catalog_items','fee_rules','insurance_plans','calendar_windows','slots']
  loop
    execute format('create policy "public read" on public.%I for select using (true)', t);
    execute format('create policy "manager write" on public.%I for all using (public.is_manager()) with check (public.is_manager())', t);
  end loop;
end $$;

-- Promo codes are validated server-side; only managers see the table.
create policy "manager promos" on public.promo_codes for all using (public.is_manager()) with check (public.is_manager());

create policy "read profile" on public.profiles for select using (public.can_view_customer(id));
create policy "update own profile" on public.profiles for update using (id = auth.uid() or public.is_manager());

create policy "read orders" on public.orders for select using (public.can_view_customer(customer_id));
create policy "staff orders" on public.orders for all using (public.is_staff()) with check (public.is_staff());

create policy "owner collaborators" on public.collaborators for all using (owner_id = auth.uid() or public.is_staff()) with check (owner_id = auth.uid() or public.is_staff());
create policy "invitee sees invite" on public.collaborators for select using (user_id = auth.uid() or lower(email) = lower(auth.jwt()->>'email'));

create policy "read items" on public.order_items for select using (
  exists (select 1 from public.orders o where o.id = order_id and public.can_view_customer(o.customer_id)));
create policy "staff items" on public.order_items for all using (public.is_staff()) with check (public.is_staff());

create policy "read appts" on public.appointments for select using (
  exists (select 1 from public.orders o where o.id = order_id and public.can_view_customer(o.customer_id)));
create policy "staff appts" on public.appointments for all using (public.is_staff()) with check (public.is_staff());

create policy "read charges" on public.charges for select using (public.can_view_customer(customer_id));
create policy "staff charges" on public.charges for all using (public.is_staff()) with check (public.is_staff());

create policy "read shipments" on public.shipments for select using (
  exists (select 1 from public.orders o where o.id = order_id and public.can_view_customer(o.customer_id)));
create policy "staff shipments" on public.shipments for all using (public.is_staff()) with check (public.is_staff());

create policy "read claims" on public.claims for select using (public.can_view_customer(customer_id));
create policy "file own claim" on public.claims for insert with check (customer_id = auth.uid());
create policy "staff claims" on public.claims for all using (public.is_staff()) with check (public.is_staff());

create policy "read messages" on public.message_log for select using (public.can_view_customer(customer_id));
create policy "staff audit" on public.audit_events for select using (public.is_manager());
-- reminder_signups: inserted by the server only (service role); managers read.
create policy "manager reminders" on public.reminder_signups for select using (public.is_manager());

-- ============================================================ storage buckets

insert into storage.buckets (id, name, public) values ('intake-photos', 'intake-photos', false)
on conflict (id) do nothing;

create policy "staff upload intake photos" on storage.objects for insert
  with check (bucket_id = 'intake-photos' and public.is_staff());
create policy "view intake photos" on storage.objects for select
  using (bucket_id = 'intake-photos' and (public.is_staff() or exists (
    select 1 from public.orders o where o.id::text = split_part(name, '/', 1) and public.can_view_customer(o.customer_id))));
-- Generated by scripts/gen-seed.ts from src/data/seed.ts. Safe to re-run.

insert into public.campuses (slug, name, short_name, timezone, active, bookable, service_radius_miles, in_room_pickup, official_partner_copy, official_partner_confirmed, seo_title, seo_description, sort) values
  ('boston-university', 'Boston University', 'BU', 'America/New_York', true, true, 1, false, 'The UPS Store Storage Service is the only Boston University–approved storage and shipping service for BU students.', false, 'Boston University Summer Storage & Shipping | PackStoreShip', 'BU summer storage, ship-home and Ship Ahead for Boston University students. Drop off at on-campus Move-Out Stations or book curbside pickup. Since 1986.', 0),
  ('emerson-college', 'Emerson College', 'Emerson', 'America/New_York', true, false, 1, false, null, false, 'Emerson College Summer Storage | PackStoreShip', 'Summer storage and shipping for Emerson College students in Boston.', 1)
on conflict (slug) do nothing;

do $$ begin
if not exists (select 1 from public.catalog_items where campus_id = (select id from public.campuses where slug = 'boston-university')) then
insert into public.catalog_items (campus_id, category, name, price_cents, note, service_types, sort) values
  ((select id from public.campuses where slug = 'boston-university'), 'boxes', 'Large Box – 18×18×18 (3.4 cu ft)', 5500, null, array['storage']::text[], 0),
  ((select id from public.campuses where slug = 'boston-university'), 'boxes', 'Extra Large Box – 24×18×18 (4.5 cu ft)', 6500, null, array['storage']::text[], 1),
  ((select id from public.campuses where slug = 'boston-university'), 'bags', 'Blue Plastic Storage Bag', 6999, null, array['storage']::text[], 2),
  ((select id from public.campuses where slug = 'boston-university'), 'bags', 'Duffle – Standard (up to 32")', 6500, null, array['storage']::text[], 3),
  ((select id from public.campuses where slug = 'boston-university'), 'bags', 'Small Bag / Backpack / Carry-On', 5500, null, array['storage']::text[], 4),
  ((select id from public.campuses where slug = 'boston-university'), 'bags', 'Suitcase – Standard (up to 32")', 7999, null, array['storage']::text[], 5),
  ((select id from public.campuses where slug = 'boston-university'), 'bins', 'Plastic Bin / Tote – Standard', 5999, null, array['storage']::text[], 6),
  ((select id from public.campuses where slug = 'boston-university'), 'bins', 'Plastic Bin – 3 Drawer', 5999, null, array['storage']::text[], 7),
  ((select id from public.campuses where slug = 'boston-university'), 'bins', 'Plastic Bin – Under-Bed Flat', 6499, null, array['storage']::text[], 8),
  ((select id from public.campuses where slug = 'boston-university'), 'appliances', 'Dorm Fridge – Cube', 5999, 'Must be empty, defrosted and dry', array['storage']::text[], 9),
  ((select id from public.campuses where slug = 'boston-university'), 'appliances', 'Dorm Fridge – Tall', 7999, 'Must be empty, defrosted and dry', array['storage']::text[], 10),
  ((select id from public.campuses where slug = 'boston-university'), 'appliances', 'Microwave', 5999, null, array['storage']::text[], 11),
  ((select id from public.campuses where slug = 'boston-university'), 'appliances', 'Fan – Tower or Box', 4499, null, array['storage']::text[], 12),
  ((select id from public.campuses where slug = 'boston-university'), 'appliances', 'Vacuum', 4999, null, array['storage']::text[], 13),
  ((select id from public.campuses where slug = 'boston-university'), 'appliances', 'Printer (in box)', 5999, null, array['storage']::text[], 14),
  ((select id from public.campuses where slug = 'boston-university'), 'appliances', 'TV – Boxed, up to 44"', 8000, 'All TVs and monitors must be boxed', array['storage']::text[], 15),
  ((select id from public.campuses where slug = 'boston-university'), 'furniture', 'Chair – Folding Round', 4999, null, array['storage']::text[], 16),
  ((select id from public.campuses where slug = 'boston-university'), 'furniture', 'Chair – Gaming / Executive', 7999, null, array['storage']::text[], 17),
  ((select id from public.campuses where slug = 'boston-university'), 'furniture', 'Table / Nightstand – Small', 5999, null, array['storage']::text[], 18),
  ((select id from public.campuses where slug = 'boston-university'), 'furniture', 'Lamp – Floor / Standing', 4999, null, array['storage']::text[], 19),
  ((select id from public.campuses where slug = 'boston-university'), 'furniture', 'Mirror', 3999, null, array['storage']::text[], 20),
  ((select id from public.campuses where slug = 'boston-university'), 'furniture', 'Dry Erase / Cork Board', 4999, null, array['storage']::text[], 21),
  ((select id from public.campuses where slug = 'boston-university'), 'furniture', 'Rug – Small (3'' × 5'' or less)', 4999, null, array['storage']::text[], 22),
  ((select id from public.campuses where slug = 'boston-university'), 'furniture', 'Ironing Board', 4499, null, array['storage']::text[], 23),
  ((select id from public.campuses where slug = 'boston-university'), 'oversized', 'Bed Frame – Metal', 6999, null, array['storage']::text[], 24),
  ((select id from public.campuses where slug = 'boston-university'), 'oversized', 'Bookcase (over 36" tall)', 9999, null, array['storage']::text[], 25),
  ((select id from public.campuses where slug = 'boston-university'), 'oversized', 'Futon – Metal Frame and Mattress', 15000, null, array['storage']::text[], 26),
  ((select id from public.campuses where slug = 'boston-university'), 'oversized', 'Mattress – Twin', 12500, 'Must be in an approved mattress bag', array['storage']::text[], 27),
  ((select id from public.campuses where slug = 'boston-university'), 'oversized', 'Mattress – Full / Queen', 15000, 'Must be in an approved mattress bag', array['storage']::text[], 28),
  ((select id from public.campuses where slug = 'boston-university'), 'oversized', 'Sofa – 2 Cushion', 17500, null, array['storage']::text[], 29),
  ((select id from public.campuses where slug = 'boston-university'), 'sports', 'Bike', 7999, null, array['storage']::text[], 30),
  ((select id from public.campuses where slug = 'boston-university'), 'sports', 'Ski / Snowboard', 7500, null, array['storage']::text[], 31),
  ((select id from public.campuses where slug = 'boston-university'), 'sports', 'Skate or Longboard', 4999, null, array['storage']::text[], 32),
  ((select id from public.campuses where slug = 'boston-university'), 'sports', 'Guitar – Acoustic (in case)', 6999, null, array['storage']::text[], 33),
  ((select id from public.campuses where slug = 'boston-university'), 'sports', 'Guitar – Electric (in case only)', 6999, null, array['storage']::text[], 34),
  ((select id from public.campuses where slug = 'boston-university'), 'sports', 'Keyboard (under 36")', 6499, null, array['storage']::text[], 35),
  ((select id from public.campuses where slug = 'boston-university'), 'sports', 'Keyboard (over 36")', 7999, null, array['storage']::text[], 36),
  ((select id from public.campuses where slug = 'boston-university'), 'sports', 'Poster Tube / Triangle Box', 3999, null, array['storage']::text[], 37);
insert into public.locations (campus_id, type, name, address, sort) values
  ((select id from public.campuses where slug = 'boston-university'), 'move_out_station', 'Warren Towers', 'In front of the dorm', 0),
  ((select id from public.campuses where slug = 'boston-university'), 'move_out_station', 'West & StuVi II', '33 Harry Agganis Way, in front of StuVi II', 1),
  ((select id from public.campuses where slug = 'boston-university'), 'move_out_station', 'The Towers on Bay State Road', 'In front of the dorm, 140 Bay State Rd', 2),
  ((select id from public.campuses where slug = 'boston-university'), 'move_out_station', 'Kilachand Hall', 'Bay State Road, in front of the dorm', 3),
  ((select id from public.campuses where slug = 'boston-university'), 'move_out_station', 'Myles Standish Hall', 'Next to the Beacon Street entrance', 4),
  ((select id from public.campuses where slug = 'boston-university'), 'move_out_station', 'South Campus', 'Corner of Buswell St at Park Drive', 5),
  ((select id from public.campuses where slug = 'boston-university'), 'move_out_station', 'Fenway Campus', 'Room 103, 37 Pilgrim Rd', 6),
  ((select id from public.campuses where slug = 'boston-university'), 'store', 'The UPS Store – West Campus', '1089 Commonwealth Ave, Boston, MA 02215', 7),
  ((select id from public.campuses where slug = 'boston-university'), 'warehouse', 'Warehouse', '100 Adams Road #4, Clinton, MA 01510', 8);
end if; end $$;

insert into public.fee_rules (campus_id, code, name, amount_cents, unit, note, included_qty, sort) values
  ((select id from public.campuses where slug = 'boston-university'), 'pickup_nonpeak', 'Pickup – non-peak dates', 10000, 'flat', 'Curbside pickup is free on peak move-out dates.', null, 0),
  ((select id from public.campuses where slug = 'boston-university'), 'delivery_weekday', 'Delivery – weekday, non-peak', 10000, 'flat', null, null, 1),
  ((select id from public.campuses where slug = 'boston-university'), 'delivery_saturday', 'Delivery – Saturday, non-peak', 12500, 'flat', null, null, 2),
  ((select id from public.campuses where slug = 'boston-university'), 'delivery_sunday', 'Delivery – Sunday, non-peak', 15000, 'flat', null, null, 3),
  ((select id from public.campuses where slug = 'boston-university'), 'delivery_evening', 'Evening delivery 5–7pm (additional)', 5999, 'flat', null, null, 4),
  ((select id from public.campuses where slug = 'boston-university'), 'offcampus_delivery', 'Off-campus delivery, peak move-in, 9am–5pm', 9999, 'flat', null, null, 5),
  ((select id from public.campuses where slug = 'boston-university'), 'ship_ahead_tier_10', 'Ship Ahead Starter – up to 10 packages', 24900, 'flat', 'Receiving, storage until move-in and curbside delivery.', 10, 6),
  ((select id from public.campuses where slug = 'boston-university'), 'ship_ahead_tier_20', 'Ship Ahead Standard – up to 20 packages', 40000, 'flat', 'Receiving, storage until move-in and curbside delivery.', 20, 7),
  ((select id from public.campuses where slug = 'boston-university'), 'ship_ahead_extra', 'Ship Ahead extra package – over your tier', 3999, 'per_item', 'Charged as each extra package arrives.', null, 8),
  ((select id from public.campuses where slug = 'boston-university'), 'ship_ahead_oversize', 'Ship Ahead oversize package', 2500, 'per_item', 'Over 50 lb or longer than 36 in on any side.', null, 9),
  ((select id from public.campuses where slug = 'boston-university'), 'ship_ahead_late', 'Ship Ahead late package – after the deadline', 1500, 'per_item', 'Arrives after the deadline, before your delivery.', null, 10),
  ((select id from public.campuses where slug = 'boston-university'), 'ship_ahead_after_delivery', 'Ship Ahead package after delivery', 2500, 'per_item', 'Arrives after your delivery; goes out on the next delivery run.', null, 11),
  ((select id from public.campuses where slug = 'boston-university'), 'late_scheduling', 'Late scheduling', 3999, 'flat', null, null, 12),
  ((select id from public.campuses where slug = 'boston-university'), 'missed_appointment', 'Missed appointment / rescheduling', 4999, 'flat', null, null, 13),
  ((select id from public.campuses where slug = 'boston-university'), 'shrinkwrap', 'Shrinkwrap – per item', 799, 'per_item', null, null, 14),
  ((select id from public.campuses where slug = 'boston-university'), 'unthawed_fridge', 'Unthawed fridge', 5000, 'per_item', null, null, 15),
  ((select id from public.campuses where slug = 'boston-university'), 'overweight', 'Overweight box – per lb over 50 lb', 125, 'per_lb', 'Maximum box weight is 75 lb.', null, 16),
  ((select id from public.campuses where slug = 'boston-university'), 'late_payment', 'Late payment', 2500, 'flat', 'Plus $5 per week overdue.', null, 17)
on conflict (campus_id, code) do nothing;

insert into public.insurance_plans (campus_id, included_cents, addon_cents_per_100, max_per_box_cents, max_per_order_cents, claim_window_days) values
  ((select id from public.campuses where slug = 'boston-university'), 30000, 300, 50000, 150000, 3)
on conflict (campus_id) do nothing;

insert into public.calendar_windows (campus_id, key, label, starts_on, ends_on) values
  ((select id from public.campuses where slug = 'boston-university'), 'peak_move_out', 'Peak move-out (free curbside pickup)', '2027-05-01', '2027-05-09'),
  ((select id from public.campuses where slug = 'boston-university'), 'move_out_stations', 'On-campus Move-Out Stations open', '2027-05-01', '2027-05-08'),
  ((select id from public.campuses where slug = 'boston-university'), 'early_withdrawal_before', 'Mark "Early Withdrawal" if you need items back before', '2027-07-01', null),
  ((select id from public.campuses where slug = 'boston-university'), 'delivery_request_deadline', 'Fall delivery requests due (on campus)', '2027-08-02', null),
  ((select id from public.campuses where slug = 'boston-university'), 'offcampus_request_deadline', 'Fall delivery requests due (off campus)', '2027-08-05', null),
  ((select id from public.campuses where slug = 'boston-university'), 'ship_ahead_arrival', 'Ship Ahead items must reach the warehouse by', '2027-08-10', null),
  ((select id from public.campuses where slug = 'boston-university'), 'fall_delivery_window', 'Fall storage delivery window', '2027-08-20', '2027-09-10'),
  ((select id from public.campuses where slug = 'boston-university'), 'peak_move_in', 'Peak move-in (free on-campus delivery 9am–5pm)', '2027-08-23', '2027-08-30')
on conflict (campus_id, key) do nothing;

insert into public.station_hours (campus_id, date, hours) values
  ((select id from public.campuses where slug = 'boston-university'), '2027-05-01', '12pm – 4pm'),
  ((select id from public.campuses where slug = 'boston-university'), '2027-05-02', '12pm – 4pm'),
  ((select id from public.campuses where slug = 'boston-university'), '2027-05-03', '12pm – 4pm'),
  ((select id from public.campuses where slug = 'boston-university'), '2027-05-04', '12pm – 4pm'),
  ((select id from public.campuses where slug = 'boston-university'), '2027-05-05', '10am – 5pm'),
  ((select id from public.campuses where slug = 'boston-university'), '2027-05-06', '10am – 5pm'),
  ((select id from public.campuses where slug = 'boston-university'), '2027-05-07', '9am – 5pm'),
  ((select id from public.campuses where slug = 'boston-university'), '2027-05-08', '9am – 1pm (select stations)')
on conflict (campus_id, date) do nothing;

-- Default capacity: 120 drop-offs per station per day during move-out stations,
-- and 40 curbside pickups per window. Adjust in /admin/calendar.
insert into public.slots (campus_id, location_id, kind, date, window_label, capacity)
select l.campus_id, l.id, 'station_dropoff', h.date, h.hours, 120
  from public.locations l join public.station_hours h on h.campus_id = l.campus_id
 where l.type in ('move_out_station', 'store') and l.campus_id = (select id from public.campuses where slug = 'boston-university')
   and not exists (select 1 from public.slots s where s.location_id = l.id and s.date = h.date);
insert into public.slots (campus_id, kind, date, window_label, capacity)
select (select id from public.campuses where slug = 'boston-university'), 'curbside_pickup', d::date, w, 40
  from generate_series('2027-05-01'::date, '2027-05-09'::date, '1 day') d, unnest(array['9am – 12pm', '12pm – 3pm', '3pm – 6pm']) w
 where not exists (select 1 from public.slots s where s.campus_id = (select id from public.campuses where slug = 'boston-university') and s.kind = 'curbside_pickup' and s.date = d::date and s.window_label = w);

-- After you sign up, make yourself an admin:
-- update public.profiles set role = 'admin' where email = 'you@example.com';
-- Crew intake, claims workflow and promo admin. Run after 0001 and 0002.

-- ------------------------------------------------------------ delivery date (starts the claim window)
alter table public.orders add column if not exists delivered_at timestamptz;

create or replace function public.stamp_delivered() returns trigger
language plpgsql as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed' and new.delivered_at is null then
    new.delivered_at := now();
  end if;
  return new;
end $$;

drop trigger if exists orders_stamp_delivered on public.orders;
create trigger orders_stamp_delivered before update on public.orders
  for each row execute function public.stamp_delivered();

-- ------------------------------------------------------------ intake exceptions logged by crew
alter table public.order_items add column if not exists exceptions text[] not null default '{}';
alter table public.order_items add column if not exists intake_note text;

-- ------------------------------------------------------------ claims workflow
alter table public.claims add column if not exists approved_cents int;
alter table public.claims add column if not exists resolution text;
alter table public.claims add column if not exists reviewed_by uuid references public.profiles;
alter table public.claims add column if not exists updated_at timestamptz not null default now();
alter table public.claims add column if not exists filed_by uuid references public.profiles;
alter table public.claims add column if not exists kind text not null default 'damaged' check (kind in ('damaged', 'missing'));
create index if not exists claims_status_idx on public.claims (status, created_at);

-- Claims are created by the server after it checks access and the claim window,
-- so customers no longer insert directly.
drop policy if exists "file own claim" on public.claims;

-- ------------------------------------------------------------ promo usage visibility for staff
create index if not exists promo_codes_code_idx on public.promo_codes (upper(code));

-- ------------------------------------------------------------ claim photos bucket
insert into storage.buckets (id, name, public) values ('claim-photos', 'claim-photos', false)
on conflict (id) do nothing;

-- Path convention for both buckets: <order_id>/<...>. Customers may upload claim photos
-- for orders they can see; staff can see everything.
create policy "customers upload claim photos" on storage.objects for insert
  with check (bucket_id = 'claim-photos' and exists (
    select 1 from public.orders o where o.id::text = split_part(name, '/', 1) and public.can_view_customer(o.customer_id)));
create policy "view claim photos" on storage.objects for select
  using (bucket_id = 'claim-photos' and (public.is_staff() or exists (
    select 1 from public.orders o where o.id::text = split_part(name, '/', 1) and public.can_view_customer(o.customer_id))));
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
