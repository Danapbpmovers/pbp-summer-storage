-- Office tools: waived fees and bulk delivery texts.

-- A manager can waive an open or failed fee. The charge becomes 'void' and keeps who, when and why.
alter table public.charges add column if not exists void_reason text;
alter table public.charges add column if not exists voided_at timestamptz;
alter table public.charges add column if not exists voided_by uuid references public.profiles;

-- Reports and bulk texts read charges and appointments by order and fee type.
create index if not exists charges_fee_code_idx on public.charges (fee_code, status);
