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
