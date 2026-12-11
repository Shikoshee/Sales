-- =====================================================================
--  INVENTRA — M-Pesa per branch + direct Till/Paybill payments + speed
--  (run AFTER 05_mpesa.sql)
--
--  * A business can have ONE M-Pesa account for all branches, or give a
--    branch its own Paybill/Till. A branch without its own account uses
--    the business's "all branches" account.
--  * Payments customers send to the Till/Paybill themselves (no prompt)
--    are received from Safaricom automatically (C2B) and appear at the
--    till with the customer's name and amount.
--  * app_context(): one quick call that gives a page everything it needs
--    about the logged-in user (faster page loads).
--  Your existing M-Pesa settings are moved across. Safe to re-run.
-- =====================================================================

create table if not exists public.mpesa_accounts (
  id                 uuid primary key default gen_random_uuid(),
  business_id        bigint not null references public.businesses(id) on delete cascade,
  branch_id          bigint references public.branches(id) on delete cascade,   -- null = all branches
  environment        text not null default 'sandbox' check (environment in ('sandbox','production')),
  shortcode_type     text not null default 'paybill' check (shortcode_type in ('paybill','till')),
  shortcode          text,
  till_number        text,
  account_reference  text,
  consumer_key       text,
  consumer_secret    text,
  passkey            text,
  active             boolean not null default false,
  c2b_token_hash     text,
  c2b_status         text,
  c2b_registered_at  timestamptz,
  updated_at         timestamptz not null default now(),
  updated_by         uuid
);
create unique index if not exists inv_mpesa_acc_default on public.mpesa_accounts (business_id) where branch_id is null;
create unique index if not exists inv_mpesa_acc_branch  on public.mpesa_accounts (branch_id) where branch_id is not null;
alter table public.mpesa_accounts enable row level security;
revoke all on public.mpesa_accounts from anon, authenticated;       -- secrets: server only

alter table public.businesses add column if not exists mpesa_require_confirmed boolean not null default false;

-- move the old single-account settings across
do $$
begin
  if to_regclass('public.mpesa_settings') is not null then
    insert into public.mpesa_accounts(business_id, branch_id, environment, shortcode_type, shortcode, till_number,
                                      account_reference, consumer_key, consumer_secret, passkey, active, updated_at, updated_by)
    select business_id, null, environment, shortcode_type, shortcode, till_number, account_reference,
           consumer_key, consumer_secret, passkey, active, updated_at, updated_by
    from public.mpesa_settings s
    where not exists (select 1 from public.mpesa_accounts a where a.business_id = s.business_id and a.branch_id is null);
    update public.businesses b set mpesa_require_confirmed = s.require_confirmed
      from public.mpesa_settings s where s.business_id = b.id;
    drop function if exists public.save_mpesa_settings(jsonb);
    drop function if exists public.get_mpesa_settings();
    drop table public.mpesa_settings;
  end if;
end $$;

-- payments now record where they came from and who paid
alter table public.mpesa_requests add column if not exists source     text not null default 'stk';
alter table public.mpesa_requests add column if not exists payer_name text;
alter table public.mpesa_requests add column if not exists account_id uuid references public.mpesa_accounts(id) on delete set null;
alter table public.mpesa_requests alter column phone drop not null;
alter table public.mpesa_requests drop constraint if exists mpesa_requests_source_check;
alter table public.mpesa_requests add constraint mpesa_requests_source_check check (source in ('stk','c2b'));
grant select (source, payer_name, account_id) on public.mpesa_requests to authenticated;

-- ---------------------------------------------------------------------
-- Which account a branch uses: its own, else the business's default
-- ---------------------------------------------------------------------
create or replace function public.inv_mpesa_account(p_business bigint, p_branch bigint) returns public.mpesa_accounts
language sql stable security definer set search_path = public as $$
  select * from public.mpesa_accounts
   where business_id = p_business and active and (branch_id = p_branch or branch_id is null)
   order by branch_id is null limit 1
$$;

-- For the Sell page: is M-Pesa on for this branch?
create or replace function public.get_mpesa_status(p_branch bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a public.mpesa_accounts; b public.businesses;
begin
  if not public.inv_can_branch(p_branch) then return jsonb_build_object('active', false); end if;
  select * into b from public.businesses where id = public.inv_business();
  a := public.inv_mpesa_account(b.id, p_branch);
  return jsonb_build_object('active', a.id is not null, 'require_confirmed', b.mpesa_require_confirmed,
    'shortcode_type', a.shortcode_type,
    'pay_to', case when a.id is null then null when a.shortcode_type = 'till' then 'Till ' || a.till_number else 'Paybill ' || a.shortcode end,
    'own_account', coalesce(a.branch_id is not null, false), 'direct_payments', coalesce(a.c2b_status = 'registered', false));
end $$;

-- For Settings: all accounts, secrets masked
create or replace function public.get_mpesa_accounts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.inv_is_admin() then raise exception 'Managers only'; end if;
  return jsonb_build_object(
    'require_confirmed', (select mpesa_require_confirmed from public.businesses where id = public.inv_business()),
    'accounts', coalesce((select jsonb_agg(jsonb_build_object(
        'id', a.id, 'branch_id', a.branch_id, 'branch_name', br.name, 'environment', a.environment,
        'shortcode_type', a.shortcode_type, 'shortcode', a.shortcode, 'till_number', a.till_number,
        'account_reference', a.account_reference, 'active', a.active,
        'consumer_key_set', a.consumer_key is not null, 'consumer_key_hint', '…' || right(a.consumer_key, 4),
        'consumer_secret_set', a.consumer_secret is not null, 'passkey_set', a.passkey is not null,
        'c2b_status', a.c2b_status, 'c2b_registered_at', a.c2b_registered_at, 'updated_at', a.updated_at)
      order by a.branch_id nulls first) from public.mpesa_accounts a left join public.branches br on br.id = a.branch_id
      where a.business_id = public.inv_business()), '[]'::jsonb));
end $$;

-- Save one account. p.branch_id null/"" = all branches. Blank secrets keep the saved ones.
create or replace function public.save_mpesa_account(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_biz bigint := public.inv_business(); v_id uuid := nullif(p->>'id','')::uuid;
        v_branch bigint := public.inv_num(p->>'branch_id')::bigint;
        v_type text := coalesce(nullif(p->>'shortcode_type',''),'paybill'); v_env text := coalesce(nullif(p->>'environment',''),'sandbox');
        a public.mpesa_accounts;
begin
  if not public.inv_is_owner() then raise exception 'Only the business owner can change M-Pesa settings'; end if;
  if v_env not in ('sandbox','production') then raise exception 'Invalid environment'; end if;
  if v_type not in ('paybill','till') then raise exception 'Choose Paybill or Till'; end if;
  if v_branch is not null and not exists (select 1 from public.branches where id = v_branch and business_id = v_biz) then
    raise exception 'Branch not found';
  end if;
  if nullif(trim(p->>'shortcode'),'') is not null and trim(p->>'shortcode') !~ '^[0-9]{5,8}$' then raise exception 'The shortcode must be 5 to 8 digits'; end if;
  if v_type = 'till' and nullif(trim(p->>'till_number'),'') is not null and trim(p->>'till_number') !~ '^[0-9]{5,8}$' then
    raise exception 'The till number must be 5 to 8 digits';
  end if;

  if v_id is null then
    insert into public.mpesa_accounts(business_id, branch_id) values (v_biz, v_branch) returning id into v_id;
  end if;
  update public.mpesa_accounts set
    branch_id = v_branch, environment = v_env, shortcode_type = v_type,
    shortcode = nullif(trim(p->>'shortcode'),''),
    till_number = case when v_type = 'till' then nullif(trim(p->>'till_number'),'') end,
    account_reference = nullif(left(regexp_replace(coalesce(p->>'account_reference',''), '[^A-Za-z0-9 ]', '', 'g'), 12), ''),
    consumer_key    = coalesce(nullif(trim(p->>'consumer_key'),''), consumer_key),
    consumer_secret = coalesce(nullif(trim(p->>'consumer_secret'),''), consumer_secret),
    passkey         = coalesce(nullif(trim(p->>'passkey'),''), passkey),
    active = coalesce((p->>'active')::boolean, false),
    -- a changed shortcode/till needs the direct-payment link registering again
    c2b_status = case when shortcode is distinct from nullif(trim(p->>'shortcode'),'') then null else c2b_status end,
    updated_at = now(), updated_by = auth.uid()
  where id = v_id and business_id = v_biz returning * into a;
  if not found then raise exception 'Account not found'; end if;

  if a.active and (a.shortcode is null or a.consumer_key is null or a.consumer_secret is null or a.passkey is null
                   or (a.shortcode_type = 'till' and a.till_number is null)) then
    raise exception 'Fill in the shortcode%, consumer key, consumer secret and passkey before turning this account on',
      case when a.shortcode_type = 'till' then ', till number' else '' end;
  end if;
  perform public.inv_audit('mpesa.account', jsonb_build_object('branch', coalesce((select name from public.branches where id = a.branch_id), 'All branches'),
          'type', a.shortcode_type, 'shortcode', a.shortcode, 'till', a.till_number, 'environment', a.environment, 'active', a.active));
  return public.get_mpesa_accounts();
exception when unique_violation then
  raise exception 'That branch (or "All branches") already has an M-Pesa account — edit it instead';
end $$;

create or replace function public.delete_mpesa_account(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.inv_is_owner() then raise exception 'Only the business owner can change M-Pesa settings'; end if;
  delete from public.mpesa_accounts where id = p_id and business_id = public.inv_business();
  if not found then raise exception 'Account not found'; end if;
  perform public.inv_audit('mpesa.account_delete', jsonb_build_object('id', p_id));
  return public.get_mpesa_accounts();
end $$;

create or replace function public.set_mpesa_require_confirmed(p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.inv_is_owner() then raise exception 'Only the business owner can change M-Pesa settings'; end if;
  update public.businesses set mpesa_require_confirmed = coalesce(p_on, false) where id = public.inv_business();
  perform public.inv_audit('mpesa.require_confirmed', jsonb_build_object('active', p_on));
end $$;

-- ---------------------------------------------------------------------
-- Payment checks now read the business setting
-- ---------------------------------------------------------------------
create or replace function public.inv_check_mpesa_payment() returns trigger
language plpgsql security definer set search_path = public as $$
declare r public.mpesa_requests; v_used numeric; v_required boolean; v_other text;
begin
  if new.method <> 'Mpesa' or new.reference is null then return new; end if;
  new.reference := upper(trim(new.reference));

  select s.receipt_no into v_other from public.sale_payments pm join public.sales s on s.id = pm.sale_id
   where pm.business_id = new.business_id and upper(pm.reference) = new.reference and pm.method = 'Mpesa'
     and pm.batch_id is distinct from new.batch_id and not s.voided
   limit 1;
  if v_other is not null then raise exception 'M-Pesa code % was already used on receipt %', new.reference, v_other; end if;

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
    select mpesa_require_confirmed into v_required from public.businesses where id = new.business_id;
    if coalesce(v_required, false) then
      raise exception 'M-Pesa code % has not been received from Safaricom. Wait for the payment to show on the till, or send the M-Pesa prompt.', new.reference;
    end if;
  end if;
  return new;
end $$;

-- Payments received but not yet used on a sale, for this branch's account(s): shown live at the till.
drop function if exists public.unused_mpesa_payments(bigint);
create or replace function public.unused_mpesa_payments(p_branch bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'mpesa_receipt', r.mpesa_receipt, 'paid_amount', r.paid_amount,
           'payer_name', r.payer_name, 'paid_phone', r.paid_phone, 'source', r.source, 'completed_at', r.completed_at)
           order by r.completed_at desc), '[]'::jsonb)
  from public.mpesa_requests r
  where r.business_id = public.inv_business() and public.inv_can_branch(p_branch)
    and (r.branch_id = p_branch or r.branch_id is null)
    and r.status = 'success' and r.mpesa_receipt is not null and r.used_batch is null
    and r.completed_at > now() - interval '2 days'
$$;

-- ---------------------------------------------------------------------
-- Speed: everything a page needs about the user in ONE call
-- ---------------------------------------------------------------------
create or replace function public.app_context() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'profile', to_jsonb(p) || jsonb_build_object('business', to_jsonb(b) - 'next_receipt_no'),
    'branches', case when b.id is not null and (b.status = 'active' or p.role = 'super_admin')
                     then coalesce((select jsonb_agg(to_jsonb(br) order by br.name) from public.branches br where br.business_id = b.id), '[]'::jsonb)
                     else '[]'::jsonb end)
  from public.staff_profiles p left join public.businesses b on b.id = p.business_id
  where p.id = auth.uid()
$$;

revoke execute on function public.inv_mpesa_account(bigint, bigint), public.get_mpesa_status(bigint), public.get_mpesa_accounts(),
  public.save_mpesa_account(jsonb), public.delete_mpesa_account(uuid), public.set_mpesa_require_confirmed(boolean),
  public.unused_mpesa_payments(bigint), public.app_context() from public, anon;
grant execute on function public.get_mpesa_status(bigint), public.get_mpesa_accounts(), public.save_mpesa_account(jsonb),
  public.delete_mpesa_account(uuid), public.set_mpesa_require_confirmed(boolean), public.unused_mpesa_payments(bigint),
  public.app_context() to authenticated;
