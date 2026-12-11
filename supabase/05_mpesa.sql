-- =====================================================================
--  INVENTRA — M-Pesa for every business (run AFTER 04_multi_business.sql)
--
--  * Each business saves its own Daraja details (Paybill or Till,
--    consumer key/secret, passkey). The secret values can be written by
--    the owner but are NEVER readable from the app — only the "mpesa"
--    Edge Function (server side) uses them.
--  * Every M-Pesa prompt (STK push) is recorded; Safaricom's confirmation
--    fills in the M-Pesa code and amount automatically.
--  * Every M-Pesa payment is checked when it is saved:
--      - the same M-Pesa code can never be used twice in a business;
--      - if the code belongs to a confirmed prompt, the payment is marked
--        "confirmed" (and can't be for more than was actually paid);
--      - if the business turns on "Only accept confirmed M-Pesa payments",
--        unconfirmed codes are refused.
--  Safe to re-run.
-- =====================================================================

-- Stop if 06_mpesa_branches.sql has already been installed (it replaces this file).
do $$ begin
  if to_regclass('public.mpesa_accounts') is not null then
    raise exception 'M-Pesa is already upgraded (06_mpesa_branches.sql). Do not run this file again.';
  end if;
end $$;

create table if not exists public.mpesa_settings (
  business_id        bigint primary key references public.businesses(id) on delete cascade,
  environment        text not null default 'sandbox' check (environment in ('sandbox','production')),
  shortcode_type     text not null default 'paybill' check (shortcode_type in ('paybill','till')),
  shortcode          text,            -- Paybill number, or the Store / Head-office number for a Till
  till_number        text,            -- Till number (Buy Goods); PartyB
  account_reference  text,
  consumer_key       text,
  consumer_secret    text,
  passkey            text,
  require_confirmed  boolean not null default false,
  active             boolean not null default false,
  updated_at         timestamptz not null default now(),
  updated_by         uuid
);
alter table public.mpesa_settings enable row level security;
revoke all on public.mpesa_settings from anon, authenticated;     -- no policies: unreadable from the app

create table if not exists public.mpesa_requests (
  id                   uuid primary key default gen_random_uuid(),
  business_id          bigint not null references public.businesses(id),
  branch_id            bigint references public.branches(id),
  requested_by         uuid references auth.users(id),
  phone                text not null,
  amount               numeric(12,2) not null check (amount > 0),
  account_reference    text,
  merchant_request_id  text,
  checkout_request_id  text unique,
  token_hash           text,           -- secret in the callback URL (hashed); never sent to the app
  status               text not null default 'pending'
                       check (status in ('pending','success','failed','cancelled','timeout')),
  result_code          integer,
  result_desc          text,
  mpesa_receipt        text,
  paid_amount          numeric(12,2),
  paid_phone           text,
  transaction_date     text,
  used_batch           uuid,           -- the payment this confirmation was used for
  created_at           timestamptz not null default now(),
  completed_at         timestamptz
);
create unique index if not exists inv_mpesa_receipt on public.mpesa_requests (business_id, mpesa_receipt) where mpesa_receipt is not null;
create index if not exists inv_mpesa_req_biz on public.mpesa_requests (business_id, created_at desc);

alter table public.mpesa_requests enable row level security;
revoke all on public.mpesa_requests from anon, authenticated;
grant select (id, business_id, branch_id, requested_by, phone, amount, account_reference, checkout_request_id, status,
              result_code, result_desc, mpesa_receipt, paid_amount, paid_phone, transaction_date, used_batch, created_at, completed_at)
  on public.mpesa_requests to authenticated;
drop policy if exists mpesa_req_read on public.mpesa_requests;
create policy mpesa_req_read on public.mpesa_requests for select to authenticated
  using (business_id = public.inv_business() and (branch_id is null or public.inv_can_branch(branch_id)));
do $$ begin
  begin execute 'alter publication supabase_realtime add table public.mpesa_requests'; exception when others then null; end;
end $$;

alter table public.sale_payments add column if not exists mpesa_request_id uuid references public.mpesa_requests(id);
alter table public.sale_payments add column if not exists mpesa_confirmed  boolean not null default false;
create index if not exists inv_payments_ref on public.sale_payments (business_id, upper(reference)) where reference is not null;

-- ---------------------------------------------------------------------
-- Settings: owner saves; secrets are kept if left blank
-- ---------------------------------------------------------------------
create or replace function public.save_mpesa_settings(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_biz bigint := public.inv_business(); v_type text := coalesce(nullif(p->>'shortcode_type',''),'paybill');
        v_env text := coalesce(nullif(p->>'environment',''),'sandbox'); v_active boolean := coalesce((p->>'active')::boolean,false);
        s public.mpesa_settings;
begin
  if not public.inv_is_owner() then raise exception 'Only the business owner can change M-Pesa settings'; end if;
  if v_env not in ('sandbox','production') then raise exception 'Invalid environment'; end if;
  if v_type not in ('paybill','till') then raise exception 'Choose Paybill or Till'; end if;
  if nullif(trim(p->>'shortcode'),'') is not null and trim(p->>'shortcode') !~ '^[0-9]{5,8}$' then
    raise exception 'The shortcode must be 5 to 8 digits';
  end if;
  if v_type = 'till' and nullif(trim(p->>'till_number'),'') is not null and trim(p->>'till_number') !~ '^[0-9]{5,8}$' then
    raise exception 'The till number must be 5 to 8 digits';
  end if;

  insert into public.mpesa_settings(business_id) values (v_biz) on conflict do nothing;
  update public.mpesa_settings set
    environment = v_env, shortcode_type = v_type,
    shortcode = nullif(trim(p->>'shortcode'),''),
    till_number = case when v_type = 'till' then nullif(trim(p->>'till_number'),'') end,
    account_reference = nullif(left(trim(p->>'account_reference'), 12),''),
    consumer_key    = coalesce(nullif(trim(p->>'consumer_key'),''), consumer_key),
    consumer_secret = coalesce(nullif(trim(p->>'consumer_secret'),''), consumer_secret),
    passkey         = coalesce(nullif(trim(p->>'passkey'),''), passkey),
    require_confirmed = coalesce((p->>'require_confirmed')::boolean,false),
    active = v_active, updated_at = now(), updated_by = auth.uid()
  where business_id = v_biz returning * into s;

  if s.active and (s.shortcode is null or s.consumer_key is null or s.consumer_secret is null or s.passkey is null
                   or (s.shortcode_type = 'till' and s.till_number is null)) then
    raise exception 'Fill in the shortcode%, consumer key, consumer secret and passkey before turning M-Pesa on',
      case when s.shortcode_type = 'till' then ', till number' else '' end;
  end if;
  perform public.inv_audit('mpesa.settings', jsonb_build_object('environment', s.environment, 'type', s.shortcode_type,
          'shortcode', s.shortcode, 'till', s.till_number, 'active', s.active, 'require_confirmed', s.require_confirmed));
  return public.get_mpesa_settings();
end $$;

-- What the app may see: managers get the details with secrets masked; cashiers only on/off.
create or replace function public.get_mpesa_settings() returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when not public.inv_is_staff() then null
    when s.business_id is null then jsonb_build_object('active', false, 'require_confirmed', false)
    when not public.inv_is_admin() then jsonb_build_object('active', s.active, 'require_confirmed', s.require_confirmed,
                                                           'shortcode_type', s.shortcode_type)
    else jsonb_build_object(
      'active', s.active, 'require_confirmed', s.require_confirmed, 'environment', s.environment,
      'shortcode_type', s.shortcode_type, 'shortcode', s.shortcode, 'till_number', s.till_number,
      'account_reference', s.account_reference,
      'consumer_key_set', s.consumer_key is not null,
      'consumer_key_hint', case when s.consumer_key is not null then '…' || right(s.consumer_key, 4) end,
      'consumer_secret_set', s.consumer_secret is not null,
      'passkey_set', s.passkey is not null,
      'updated_at', s.updated_at)
  end
  from (select 1) x left join public.mpesa_settings s on s.business_id = public.inv_business()
$$;

-- ---------------------------------------------------------------------
-- Check every M-Pesa payment as it is saved (sales, debt payments)
-- ---------------------------------------------------------------------
create or replace function public.inv_check_mpesa_payment() returns trigger
language plpgsql security definer set search_path = public as $$
declare r public.mpesa_requests; v_used numeric; v_required boolean; v_other text;
begin
  if new.method <> 'Mpesa' or new.reference is null then return new; end if;
  new.reference := upper(trim(new.reference));

  -- the same code on another payment (not the same payment action) = refused
  select s.receipt_no into v_other from public.sale_payments pm join public.sales s on s.id = pm.sale_id
   where pm.business_id = new.business_id and upper(pm.reference) = new.reference and pm.method = 'Mpesa'
     and pm.batch_id is distinct from new.batch_id and not s.voided
   limit 1;
  if v_other is not null then
    raise exception 'M-Pesa code % was already used on receipt %', new.reference, v_other;
  end if;

  select * into r from public.mpesa_requests
   where business_id = new.business_id and mpesa_receipt = new.reference and status = 'success' for update;
  if found then
    if r.used_batch is not null and r.used_batch is distinct from new.batch_id then
      raise exception 'M-Pesa code % was already used', new.reference;
    end if;
    select coalesce(sum(amount),0) into v_used from public.sale_payments where batch_id = new.batch_id and mpesa_request_id = r.id;
    if v_used + new.amount > r.paid_amount then
      raise exception 'M-Pesa code % paid only %, which is less than %', new.reference, r.paid_amount, v_used + new.amount;
    end if;
    update public.mpesa_requests set used_batch = new.batch_id where id = r.id;
    new.mpesa_request_id := r.id;
    new.mpesa_confirmed := true;
  else
    select require_confirmed into v_required from public.mpesa_settings where business_id = new.business_id and active;
    if coalesce(v_required, false) then
      raise exception 'M-Pesa code % is not confirmed by Safaricom. Send the M-Pesa prompt and wait for confirmation.', new.reference;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists inv_check_mpesa on public.sale_payments;
create trigger inv_check_mpesa before insert on public.sale_payments
  for each row execute function public.inv_check_mpesa_payment();

-- When a sale is voided its M-Pesa confirmation can be used again.
create or replace function public.inv_release_mpesa() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.voided and not old.voided then
    update public.mpesa_requests set used_batch = null
     where id in (select mpesa_request_id from public.sale_payments where sale_id = new.id and mpesa_request_id is not null)
       and not exists (select 1 from public.sale_payments pm join public.sales s on s.id = pm.sale_id
                        where pm.mpesa_request_id = mpesa_requests.id and s.id <> new.id and not s.voided);
  end if;
  return new;
end $$;
drop trigger if exists inv_release_mpesa on public.sales;
create trigger inv_release_mpesa after update of voided on public.sales
  for each row execute function public.inv_release_mpesa();

-- Recent M-Pesa payments for this branch that are confirmed but not yet used on a sale
-- (customer paid, cashier hasn't finished the sale) — shown on the Sell page.
create or replace function public.unused_mpesa_payments(p_branch bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'mpesa_receipt', mpesa_receipt, 'paid_amount', paid_amount,
           'paid_phone', paid_phone, 'completed_at', completed_at) order by completed_at desc), '[]'::jsonb)
  from public.mpesa_requests
  where business_id = public.inv_business() and public.inv_can_branch(p_branch) and branch_id = p_branch
    and status = 'success' and used_batch is null and completed_at > now() - interval '1 day'
$$;

revoke execute on function public.save_mpesa_settings(jsonb), public.get_mpesa_settings(),
  public.inv_check_mpesa_payment(), public.inv_release_mpesa(), public.unused_mpesa_payments(bigint) from public, anon;
grant execute on function public.save_mpesa_settings(jsonb), public.get_mpesa_settings(), public.unused_mpesa_payments(bigint) to authenticated;
