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
