-- =====================================================================
--  INVENTRA — Supabase database setup  (run once in Supabase → SQL Editor)
--
--  What this does
--   * Renames the OLD Inventra tables (products, sales, users) to legacy_*
--     so nothing is lost, and removes the plain-text password column.
--     Other tables in your project (e.g. an M-Pesa "payments" or a
--     "profiles" table) are NOT touched.
--   * Creates: staff_profiles, products, sales, sale_lines, sale_payments,
--     stock_movements, audit_log.
--   * Turns on Row Level Security so the public "anon" key can no
--     longer read or change anything. Every change goes through the
--     database functions below, which check the user's role and do the
--     arithmetic on the server inside one transaction.
--
--  Roles
--   super_admin : the developer. Everything an admin can do, plus manage
--                 admin accounts and read the activity (audit) log.
--   admin       : owner/manager. Products, stock, prices, cashiers,
--                 reports with profit, voiding sales.
--   user        : cashier. Sell, view stock (no buying prices), view
--                 sales and debts, receive debt payments.
--
--  Safe to re-run: every statement is "if not exists" / "or replace".
-- =====================================================================

-- Stop if the multi-business upgrade (04) has already been installed:
-- running this file again would put the old single-shop functions back.
do $$ begin
  if to_regclass('public.businesses') is not null then
    raise exception 'Inventra is already upgraded to multi-business (04_multi_business.sql). Do not run this file again.';
  end if;
end $$;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 0. Move the old tables out of the way (only if they are the OLD ones)
-- ---------------------------------------------------------------------
-- Rename a table to the first free legacy_<name>[_n] (never overwrites anything).
create or replace function pg_temp.inv_move_aside(t text) returns text language plpgsql as $f$
declare n int := 1; target text := 'legacy_' || t;
begin
  while to_regclass('public.' || target) is not null loop
    n := n + 1; target := 'legacy_' || t || '_' || n;
  end loop;
  execute format('alter table public.%I rename to %I', t, target);
  raise notice 'Old table % renamed to %', t, target;
  return target;
end $f$;

do $$
declare t text;
begin
  -- The old Inventra products / sales tables (anything without the new columns)
  if to_regclass('public.products') is not null and not exists (select 1 from information_schema.columns
       where table_schema='public' and table_name='products' and column_name='retail_price') then
    perform pg_temp.inv_move_aside('products');
  end if;
  if to_regclass('public.sales') is not null and not exists (select 1 from information_schema.columns
       where table_schema='public' and table_name='sales' and column_name='client_id') then
    perform pg_temp.inv_move_aside('sales');
  end if;
  -- The old Inventra users table with plain-text passwords
  if to_regclass('public.users') is not null and exists (select 1 from information_schema.columns
       where table_schema='public' and table_name='users' and column_name='password') then
    t := pg_temp.inv_move_aside('users');
    execute format('alter table public.%I drop column password', t);
  end if;
end $$;

-- Lock the legacy tables: nobody can read them through the API any more.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname='public' and tablename like 'legacy\_%' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------
create table if not exists public.staff_profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text not null,
  full_name   text,
  role        text not null default 'user' check (role in ('super_admin','admin','user')),
  active      boolean not null default false,   -- new sign-ups have NO access until an admin activates them
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.products (
  id               bigint generated always as identity primary key,
  name             text not null check (length(trim(name)) > 0),
  buying_price     numeric(12,2) not null default 0 check (buying_price >= 0),   -- weighted-average unit cost
  wholesale_price  numeric(12,2) check (wholesale_price >= 0),
  retail_price     numeric(12,2) not null check (retail_price >= 0),
  weight           numeric(12,3) check (weight >= 0),
  weight_unit      text,
  company          text,
  category         text,
  details          text,
  quantity         integer not null default 0 check (quantity >= 0),
  expiry_date      date,
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index if not exists inv_products_unique_active
  on public.products (lower(trim(name)), coalesce(weight,0), coalesce(weight_unit,''))
  where active;

create sequence if not exists public.receipt_seq;

create table if not exists public.sales (
  id              bigint generated always as identity primary key,
  receipt_no      text not null unique,
  client_id       uuid not null unique,                 -- makes retries / offline sync safe (no duplicates)
  sale_type       text not null check (sale_type in ('Retail','Wholesale')),
  payment_method  text not null check (payment_method in ('Cash','Mpesa','Card','Debt')),
  customer_name   text,
  debtor_name     text,
  debtor_phone    text,
  shop_name       text,
  subtotal        numeric(12,2) not null,
  discount_total  numeric(12,2) not null default 0,
  total           numeric(12,2) not null check (total >= 0),
  amount_paid     numeric(12,2) not null default 0 check (amount_paid >= 0),
  cash_tendered   numeric(12,2),
  change_given    numeric(12,2),
  balance         numeric(12,2) generated always as (total - amount_paid) stored,
  status          text generated always as (
                    case when voided then 'VOID'
                         when total - amount_paid <= 0 then 'PAID'
                         when amount_paid > 0 then 'PARTIAL'
                         else 'UNPAID' end) stored,
  voided          boolean not null default false,
  void_reason     text,
  voided_at       timestamptz,
  voided_by       uuid references auth.users(id),
  imported        boolean not null default false,
  created_at      timestamptz not null default now(),
  created_by      uuid references auth.users(id),
  constraint paid_not_more_than_total check (amount_paid <= total)
);
create index if not exists inv_sales_created_at_idx on public.sales (created_at desc);
create index if not exists inv_sales_debtor_idx on public.sales (lower(trim(debtor_name))) where total > amount_paid;

create table if not exists public.sale_lines (
  id            bigint generated always as identity primary key,
  sale_id       bigint not null references public.sales(id) on delete cascade,
  product_id    bigint references public.products(id),
  product_name  text not null,
  qty           integer not null check (qty > 0),
  unit_price    numeric(12,2) not null check (unit_price >= 0),
  discount      numeric(12,2) not null default 0 check (discount >= 0),
  line_total    numeric(12,2) not null check (line_total >= 0),
  unit_cost     numeric(12,2)                     -- cost at the moment of sale → profit
);
create index if not exists inv_sale_lines_sale_idx on public.sale_lines (sale_id);

create table if not exists public.sale_payments (
  id           bigint generated always as identity primary key,
  sale_id      bigint not null references public.sales(id) on delete cascade,
  batch_id     uuid,                              -- one id per "receive payment" action (idempotent)
  amount       numeric(12,2) not null check (amount > 0),
  method       text not null check (method in ('Cash','Mpesa','Card','Imported')),
  reference    text,                              -- M-Pesa transaction code etc.
  paid_at      timestamptz not null default now(),
  received_by  uuid references auth.users(id)
);
create index if not exists inv_sale_payments_sale_idx  on public.sale_payments (sale_id);
create index if not exists inv_sale_payments_batch_idx on public.sale_payments (batch_id);
create index if not exists inv_sale_payments_paid_at   on public.sale_payments (paid_at desc);

create table if not exists public.stock_movements (
  id          bigint generated always as identity primary key,
  product_id  bigint not null references public.products(id),
  change      integer not null,
  qty_after   integer not null,
  kind        text not null check (kind in ('opening','purchase','sale','adjustment','void','import')),
  unit_cost   numeric(12,2),
  reference   text,
  note        text,
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users(id)
);
create index if not exists inv_stock_movements_product_idx on public.stock_movements (product_id, created_at desc);

create table if not exists public.audit_log (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  actor        uuid,
  actor_email  text,
  action       text not null,
  details      jsonb
);

-- ---------------------------------------------------------------------
-- 2. Role helpers
-- ---------------------------------------------------------------------
create or replace function public.inv_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.staff_profiles where id = auth.uid() and active
$$;
create or replace function public.inv_is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.inv_role() in ('super_admin','admin','user'), false)
$$;
create or replace function public.inv_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.inv_role() in ('super_admin','admin'), false)
$$;
create or replace function public.inv_is_super_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.inv_role() = 'super_admin', false)
$$;

create or replace function public.inv_audit(p_action text, p_details jsonb) returns void
language sql security definer set search_path = public as $$
  insert into public.audit_log(actor, actor_email, action, details)
  values (auth.uid(), (select email from public.staff_profiles where id = auth.uid()), p_action, p_details)
$$;

-- New Supabase Auth accounts get a profile automatically (inactive, role user).
create or replace function public.inv_handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.staff_profiles(id, email, full_name)
  values (new.id, lower(new.email), nullif(new.raw_user_meta_data->>'full_name',''))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists inv_on_auth_user_created on auth.users;
create trigger inv_on_auth_user_created after insert on auth.users
  for each row execute function public.inv_handle_new_user();

-- Profiles for accounts that already exist in Authentication.
insert into public.staff_profiles(id, email, full_name)
select u.id, lower(u.email), nullif(u.raw_user_meta_data->>'full_name','')
from auth.users u
on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- 3. Row Level Security (read access only — writes go through functions)
-- ---------------------------------------------------------------------
alter table public.staff_profiles        enable row level security;
alter table public.products        enable row level security;
alter table public.sales           enable row level security;
alter table public.sale_lines      enable row level security;
alter table public.sale_payments        enable row level security;
alter table public.stock_movements enable row level security;
alter table public.audit_log       enable row level security;

revoke all on public.staff_profiles, public.products, public.sales, public.sale_lines,
              public.sale_payments, public.stock_movements, public.audit_log from anon;
revoke insert, update, delete, truncate on public.staff_profiles, public.products, public.sales,
              public.sale_lines, public.sale_payments, public.stock_movements, public.audit_log from authenticated;
grant select on public.staff_profiles, public.products, public.sales, public.sale_lines,
                public.sale_payments, public.stock_movements, public.audit_log to authenticated;

drop policy if exists profiles_read on public.staff_profiles;
create policy profiles_read on public.staff_profiles for select to authenticated
  using (id = auth.uid() or public.inv_is_admin());

drop policy if exists products_read on public.products;          -- full rows (with cost) for admins
create policy products_read on public.products for select to authenticated using (public.inv_is_admin());

drop policy if exists sales_read on public.sales;
create policy sales_read on public.sales for select to authenticated using (public.inv_is_staff());

drop policy if exists sale_items_read on public.sale_lines;       -- full rows (with cost) for admins
create policy sale_items_read on public.sale_lines for select to authenticated using (public.inv_is_admin());

drop policy if exists payments_read on public.sale_payments;
create policy payments_read on public.sale_payments for select to authenticated using (public.inv_is_staff());

drop policy if exists movements_read on public.stock_movements;
create policy movements_read on public.stock_movements for select to authenticated using (public.inv_is_admin());

drop policy if exists audit_read on public.audit_log;
create policy audit_read on public.audit_log for select to authenticated using (public.inv_is_super_admin());

-- Cashier-safe views: buying price / unit cost are hidden unless admin.
create or replace view public.product_list as
  select id, name,
         case when public.inv_is_admin() then buying_price end as buying_price,
         wholesale_price, retail_price, weight, weight_unit, company, category,
         details, quantity, expiry_date
  from public.products
  where active and public.inv_is_staff();

create or replace view public.sale_items_view as
  select id, sale_id, product_id, product_name, qty, unit_price, discount, line_total,
         case when public.inv_is_admin() then unit_cost end as unit_cost
  from public.sale_lines
  where public.inv_is_staff();

revoke all on public.product_list, public.sale_items_view from anon;
grant select on public.product_list, public.sale_items_view to authenticated;

-- Live updates for the stock and sales screens.
do $$
begin
  begin execute 'alter publication supabase_realtime add table public.products'; exception when others then null; end;
  begin execute 'alter publication supabase_realtime add table public.sales';    exception when others then null; end;
  begin execute 'alter publication supabase_realtime add table public.sale_payments'; exception when others then null; end;
end $$;

-- ---------------------------------------------------------------------
-- 4. User management
-- ---------------------------------------------------------------------
-- Admins activate / deactivate cashiers. Only the super admin can
-- manage admins. The super_admin role itself can only be given with SQL
-- (see 02_make_super_admin.sql), never from the app.
create or replace function public.admin_set_user(
  p_user uuid, p_role text, p_active boolean, p_full_name text default null)
returns public.staff_profiles
language plpgsql security definer set search_path = public as $$
declare
  me     text := public.inv_role();
  target public.staff_profiles;
begin
  if me not in ('admin','super_admin') or me is null then
    raise exception 'Only an admin can manage users';
  end if;
  select * into target from public.staff_profiles where id = p_user for update;
  if not found then
    raise exception 'User account not found (if the email was already registered, ask the super admin)';
  end if;
  if p_role not in ('admin','user') then
    raise exception 'Role must be admin or user';
  end if;
  if target.role = 'super_admin' then
    raise exception 'The super admin account cannot be changed from the app';
  end if;
  if p_user = auth.uid() then
    raise exception 'You cannot change your own role or status';
  end if;
  if me = 'admin' and (target.role = 'admin' or p_role = 'admin') then
    raise exception 'Only the super admin can create or change admin accounts';
  end if;

  update public.staff_profiles
     set role = p_role, active = p_active,
         full_name = coalesce(nullif(trim(p_full_name),''), full_name),
         updated_at = now()
   where id = p_user
  returning * into target;

  perform public.inv_audit('user.update', jsonb_build_object(
    'user', target.email, 'role', target.role, 'active', target.active));
  return target;
end $$;

-- ---------------------------------------------------------------------
-- 5. Products & stock (every quantity change leaves a movement record)
-- ---------------------------------------------------------------------
create or replace function public.inv_num(v text) returns numeric
language sql immutable as $$
  select case when nullif(trim(v),'') ~ '^-?[0-9]+(\.[0-9]+)?$' then trim(v)::numeric end
$$;

create or replace function public.save_product(p jsonb) returns public.products
language plpgsql security definer set search_path = public as $$
declare
  r        public.products;
  v_id     bigint := public.inv_num(p->>'id')::bigint;
  v_name   text := trim(coalesce(p->>'name',''));
  v_buy    numeric := round(coalesce(public.inv_num(p->>'buying_price'),-1), 2);
  v_whole  numeric := round(public.inv_num(p->>'wholesale_price'), 2);
  v_retail numeric := round(coalesce(public.inv_num(p->>'retail_price'),-1), 2);
  v_qty    numeric := coalesce(public.inv_num(p->>'quantity'), 0);
begin
  if not public.inv_is_admin() then raise exception 'Only an admin can add or edit products'; end if;
  if v_name = ''        then raise exception 'Product name is required'; end if;
  if v_buy < 0          then raise exception 'Buying price must be 0 or more'; end if;
  if v_retail < 0       then raise exception 'Retail price must be 0 or more'; end if;
  if v_whole is not null and v_whole < 0 then raise exception 'Wholesale price must be 0 or more'; end if;

  if v_id is null then
    if v_qty < 0 or v_qty <> trunc(v_qty) then raise exception 'Opening quantity must be a whole number, 0 or more'; end if;
    insert into public.products(name, buying_price, wholesale_price, retail_price, weight, weight_unit,
                                company, category, details, quantity, expiry_date)
    values (v_name, v_buy, v_whole, v_retail, public.inv_num(p->>'weight'), nullif(p->>'weight_unit',''),
            nullif(trim(p->>'company'),''), nullif(trim(p->>'category'),''), nullif(trim(p->>'details'),''),
            v_qty::int, nullif(p->>'expiry_date','')::date)
    returning * into r;
    if r.quantity > 0 then
      insert into public.stock_movements(product_id, change, qty_after, kind, unit_cost, note, created_by)
      values (r.id, r.quantity, r.quantity, 'opening', r.buying_price, 'Opening stock', auth.uid());
    end if;
    perform public.inv_audit('product.create', to_jsonb(r));
  else
    -- quantity is NOT edited here: use receive_stock or adjust_stock so it is recorded.
    update public.products set
      name = v_name, buying_price = v_buy, wholesale_price = v_whole, retail_price = v_retail,
      weight = public.inv_num(p->>'weight'), weight_unit = nullif(p->>'weight_unit',''),
      company = nullif(trim(p->>'company'),''), category = nullif(trim(p->>'category'),''),
      details = nullif(trim(p->>'details'),''), expiry_date = nullif(p->>'expiry_date','')::date,
      updated_at = now()
    where id = v_id and active
    returning * into r;
    if not found then raise exception 'Product not found'; end if;
    perform public.inv_audit('product.update', to_jsonb(r));
  end if;
  return r;
exception when unique_violation then
  raise exception 'A product with this name and size already exists';
end $$;

-- Goods received: adds stock and updates the weighted-average cost.
create or replace function public.receive_stock(p_product bigint, p_qty integer, p_unit_cost numeric, p_note text default null)
returns public.products
language plpgsql security definer set search_path = public as $$
declare r public.products;
begin
  if not public.inv_is_admin() then raise exception 'Only an admin can receive stock'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity received must be more than 0'; end if;
  if p_unit_cost is null or p_unit_cost < 0 then raise exception 'Unit cost must be 0 or more'; end if;
  select * into r from public.products where id = p_product and active for update;
  if not found then raise exception 'Product not found'; end if;

  update public.products set
    buying_price = round((quantity * buying_price + p_qty * p_unit_cost) / (quantity + p_qty), 2),
    quantity     = quantity + p_qty,
    updated_at   = now()
  where id = p_product returning * into r;

  insert into public.stock_movements(product_id, change, qty_after, kind, unit_cost, note, created_by)
  values (p_product, p_qty, r.quantity, 'purchase', round(p_unit_cost,2), nullif(trim(p_note),''), auth.uid());
  perform public.inv_audit('stock.receive', jsonb_build_object('product', r.name, 'qty', p_qty, 'unit_cost', p_unit_cost));
  return r;
end $$;

-- Stock take / damage / expiry: set the counted quantity, with a reason.
create or replace function public.adjust_stock(p_product bigint, p_new_qty integer, p_reason text)
returns public.products
language plpgsql security definer set search_path = public as $$
declare r public.products; v_old integer;
begin
  if not public.inv_is_admin() then raise exception 'Only an admin can adjust stock'; end if;
  if p_new_qty is null or p_new_qty < 0 then raise exception 'Counted quantity must be 0 or more'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'A reason is required for a stock adjustment'; end if;
  select quantity into v_old from public.products where id = p_product and active for update;
  if not found then raise exception 'Product not found'; end if;
  if v_old = p_new_qty then
    select * into r from public.products where id = p_product; return r;
  end if;
  update public.products set quantity = p_new_qty, updated_at = now() where id = p_product returning * into r;
  insert into public.stock_movements(product_id, change, qty_after, kind, unit_cost, note, created_by)
  values (p_product, p_new_qty - v_old, p_new_qty, 'adjustment', r.buying_price, trim(p_reason), auth.uid());
  perform public.inv_audit('stock.adjust', jsonb_build_object('product', r.name, 'from', v_old, 'to', p_new_qty, 'reason', p_reason));
  return r;
end $$;

-- "Delete" keeps history: the product is hidden, past sales still show it.
create or replace function public.archive_product(p_product bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  if not public.inv_is_admin() then raise exception 'Only an admin can delete products'; end if;
  update public.products set active = false, updated_at = now() where id = p_product and active
  returning name into v_name;
  if not found then raise exception 'Product not found'; end if;
  perform public.inv_audit('product.delete', jsonb_build_object('id', p_product, 'product', v_name));
end $$;

-- ---------------------------------------------------------------------
-- 6. Sales — all prices, totals and stock changes are done here
-- ---------------------------------------------------------------------
create or replace function public.create_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_client   uuid    := (p->>'client_id')::uuid;
  v_type     text    := coalesce(p->>'sale_type','Retail');
  v_method   text    := coalesce(p->>'payment_method','Cash');
  v_paid     numeric := round(coalesce(public.inv_num(p->>'amount_paid'),0), 2);
  v_tender   numeric := round(public.inv_num(p->>'cash_tendered'), 2);
  v_ref      text    := upper(nullif(trim(p->>'payment_reference'),''));
  v_debtor   text    := nullif(trim(p->>'debtor_name'),'');
  v_shop     text    := nullif(trim(p->>'shop_name'),'');
  v_sale     public.sales;
  v_item     jsonb;
  v_prod     public.products;
  v_qty      numeric;
  v_disc     numeric;
  v_price    numeric;
  v_line     numeric;
  v_subtotal numeric := 0;
  v_disc_tot numeric := 0;
  v_receipt  text;
  v_items    jsonb;
begin
  if not public.inv_is_staff() then raise exception 'Please log in again'; end if;
  if v_client is null then raise exception 'Missing sale id'; end if;

  -- Same sale sent twice (double click, offline retry): return the first one.
  select * into v_sale from public.sales where client_id = v_client;
  if found then return public.sale_json(v_sale.id); end if;

  if v_type   not in ('Retail','Wholesale')          then raise exception 'Invalid sale type'; end if;
  if v_method not in ('Cash','Mpesa','Card','Debt')  then raise exception 'Invalid payment method'; end if;
  if v_type = 'Wholesale' and v_shop is null         then raise exception 'Enter the wholesale shop name'; end if;
  if coalesce(jsonb_typeof(p->'items'),'') <> 'array' or jsonb_array_length(p->'items') = 0 then
    raise exception 'No products in the sale';
  end if;
  if (select count(*) <> count(distinct (e->>'product_id')) from jsonb_array_elements(p->'items') e) then
    raise exception 'The same product is listed twice — change its quantity instead';
  end if;

  insert into public.sales(receipt_no, client_id, sale_type, payment_method, customer_name, debtor_name,
                           debtor_phone, shop_name, subtotal, discount_total, total, amount_paid, created_by)
  values ('PENDING-' || v_client::text, v_client, v_type, v_method, nullif(trim(p->>'customer_name'),''), v_debtor,
          nullif(trim(p->>'debtor_phone'),''), v_shop, 0, 0, 0, 0, auth.uid())
  returning * into v_sale;

  -- Lock products in id order so two tills can't oversell the last unit.
  for v_item in
    select e from jsonb_array_elements(p->'items') e order by (e->>'product_id')::bigint
  loop
    v_qty  := public.inv_num(v_item->>'qty');
    v_disc := round(coalesce(public.inv_num(v_item->>'discount'),0), 2);

    select * into v_prod from public.products
     where id = (v_item->>'product_id')::bigint and active for update;
    if not found then raise exception 'A product in this sale no longer exists'; end if;
    if v_qty is null or v_qty <= 0 or v_qty <> trunc(v_qty) then
      raise exception 'Quantity for % must be a whole number above 0', v_prod.name;
    end if;
    if v_qty > v_prod.quantity then
      raise exception 'Not enough stock for %: only % left', v_prod.name, v_prod.quantity;
    end if;

    v_price := case when v_type = 'Wholesale' then coalesce(v_prod.wholesale_price, v_prod.retail_price)
                    else v_prod.retail_price end;
    if v_disc < 0 then raise exception 'Discount for % cannot be negative', v_prod.name; end if;
    if v_disc > round(v_qty * v_price, 2) then
      raise exception 'Discount for % is more than the line value', v_prod.name;
    end if;
    v_line := round(v_qty * v_price, 2) - v_disc;

    insert into public.sale_lines(sale_id, product_id, product_name, qty, unit_price, discount, line_total, unit_cost)
    values (v_sale.id, v_prod.id, v_prod.name, v_qty::int, v_price, v_disc, v_line, v_prod.buying_price);

    update public.products set quantity = quantity - v_qty::int, updated_at = now() where id = v_prod.id;
    insert into public.stock_movements(product_id, change, qty_after, kind, unit_cost, reference, created_by)
    values (v_prod.id, -v_qty::int, v_prod.quantity - v_qty::int, 'sale', v_prod.buying_price, v_sale.receipt_no, auth.uid());

    v_subtotal := v_subtotal + round(v_qty * v_price, 2);
    v_disc_tot := v_disc_tot + v_disc;
  end loop;

  -- Payment rules
  if v_paid < 0 then raise exception 'Amount paid cannot be negative'; end if;
  if v_paid > v_subtotal - v_disc_tot then
    raise exception 'Amount paid (%) is more than the total (%)', v_paid, v_subtotal - v_disc_tot;
  end if;
  if v_paid < v_subtotal - v_disc_tot and v_debtor is null then
    raise exception 'Enter the debtor name for the unpaid balance';
  end if;
  if v_method = 'Mpesa' and v_paid > 0 and (v_ref is null or v_ref !~ '^[A-Z0-9]{8,12}$') then
    raise exception 'Enter the M-Pesa transaction code from the confirmation message';
  end if;
  if v_method = 'Cash' and v_tender is not null and v_tender < v_paid then
    raise exception 'Cash received is less than the amount paid';
  end if;

  -- Receipt number is taken only once the sale is valid, so numbers have no gaps from rejected sales.
  v_receipt := 'RCPT-' || to_char(now() at time zone 'Africa/Nairobi', 'YYMMDD') || '-'
               || lpad(nextval('public.receipt_seq')::text, 5, '0');
  update public.stock_movements set reference = v_receipt where reference = v_sale.receipt_no;

  update public.sales set
    receipt_no = v_receipt,
    subtotal = v_subtotal, discount_total = v_disc_tot, total = v_subtotal - v_disc_tot,
    amount_paid = v_paid,
    cash_tendered = case when v_method = 'Cash' then coalesce(v_tender, v_paid) end,
    change_given  = case when v_method = 'Cash' then coalesce(v_tender, v_paid) - v_paid end
  where id = v_sale.id;

  if v_paid > 0 then
    insert into public.sale_payments(sale_id, batch_id, amount, method, reference, received_by)
    values (v_sale.id, v_client, v_paid,
            case when v_method = 'Debt' then 'Cash' else v_method end,  -- a deposit on a debt sale is cash
            v_ref, auth.uid());
  end if;

  perform public.inv_audit('sale.create', jsonb_build_object('receipt', v_receipt, 'total', v_subtotal - v_disc_tot));
  return public.sale_json(v_sale.id);
end $$;

-- One sale with its lines and payments, as JSON (cost only for admins).
create or replace function public.sale_json(p_sale bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(s) || jsonb_build_object(
    'items', coalesce((select jsonb_agg(jsonb_build_object(
                'product_id', i.product_id, 'product_name', i.product_name, 'qty', i.qty,
                'unit_price', i.unit_price, 'discount', i.discount, 'line_total', i.line_total,
                'unit_cost', case when public.inv_is_admin() then i.unit_cost end) order by i.id)
              from public.sale_lines i where i.sale_id = s.id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object(
                'amount', pm.amount, 'method', pm.method, 'reference', pm.reference, 'paid_at', pm.paid_at)
                order by pm.paid_at) from public.sale_payments pm where pm.sale_id = s.id), '[]'::jsonb))
  from public.sales s where s.id = p_sale and public.inv_is_staff()
$$;

-- Receive money against one receipt.
create or replace function public.record_payment(
  p_sale bigint, p_amount numeric, p_method text, p_reference text, p_batch uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.sales; v_amt numeric := round(p_amount, 2); v_ref text := upper(nullif(trim(p_reference),''));
begin
  if not public.inv_is_staff() then raise exception 'Please log in again'; end if;
  if p_batch is null then raise exception 'Missing payment id'; end if;
  if exists (select 1 from public.sale_payments where batch_id = p_batch) then
    return public.sale_json(p_sale);                    -- already recorded (retry)
  end if;
  select * into s from public.sales where id = p_sale for update;
  if not found     then raise exception 'Sale not found'; end if;
  if s.voided      then raise exception 'This sale was voided'; end if;
  if v_amt is null or v_amt <= 0 then raise exception 'Enter an amount above 0'; end if;
  if v_amt > s.balance then raise exception 'Payment (%) is more than the balance (%)', v_amt, s.balance; end if;
  if p_method not in ('Cash','Mpesa','Card') then raise exception 'Invalid payment method'; end if;
  if p_method = 'Mpesa' and (v_ref is null or v_ref !~ '^[A-Z0-9]{8,12}$') then
    raise exception 'Enter the M-Pesa transaction code';
  end if;

  insert into public.sale_payments(sale_id, batch_id, amount, method, reference, received_by)
  values (p_sale, p_batch, v_amt, p_method, v_ref, auth.uid());
  update public.sales set amount_paid = amount_paid + v_amt where id = p_sale;
  perform public.inv_audit('payment.create', jsonb_build_object('receipt', s.receipt_no, 'amount', v_amt, 'method', p_method));
  return public.sale_json(p_sale);
end $$;

-- Receive money from a debtor: pays their oldest receipts first.
create or replace function public.record_debtor_payment(
  p_debtor text, p_amount numeric, p_method text, p_reference text, p_batch uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_left  numeric := round(p_amount, 2);
  v_owed  numeric;
  v_ref   text := upper(nullif(trim(p_reference),''));
  v_pay   numeric;
  s       record;
  v_done  jsonb := '[]'::jsonb;
begin
  if not public.inv_is_staff() then raise exception 'Please log in again'; end if;
  if p_batch is null then raise exception 'Missing payment id'; end if;
  if exists (select 1 from public.sale_payments where batch_id = p_batch) then
    return jsonb_build_object('already_recorded', true);
  end if;
  if v_left is null or v_left <= 0 then raise exception 'Enter an amount above 0'; end if;
  if p_method not in ('Cash','Mpesa','Card') then raise exception 'Invalid payment method'; end if;
  if p_method = 'Mpesa' and (v_ref is null or v_ref !~ '^[A-Z0-9]{8,12}$') then
    raise exception 'Enter the M-Pesa transaction code';
  end if;

  select coalesce(sum(balance),0) into v_owed from public.sales
   where not voided and balance > 0 and lower(trim(debtor_name)) = lower(trim(p_debtor));
  if v_owed = 0 then raise exception 'No outstanding balance for %', p_debtor; end if;
  if v_left > v_owed then raise exception 'Payment (%) is more than what % owes (%)', v_left, p_debtor, v_owed; end if;

  for s in
    select id, receipt_no, balance from public.sales
     where not voided and balance > 0 and lower(trim(debtor_name)) = lower(trim(p_debtor))
     order by created_at, id
     for update
  loop
    exit when v_left <= 0;
    v_pay := least(v_left, s.balance);
    insert into public.sale_payments(sale_id, batch_id, amount, method, reference, received_by)
    values (s.id, p_batch, v_pay, p_method, v_ref, auth.uid());
    update public.sales set amount_paid = amount_paid + v_pay where id = s.id;
    v_left := v_left - v_pay;
    v_done := v_done || jsonb_build_object('receipt_no', s.receipt_no, 'amount', v_pay);
  end loop;

  perform public.inv_audit('payment.debtor', jsonb_build_object('debtor', p_debtor, 'amount', p_amount, 'allocations', v_done));
  return jsonb_build_object('allocations', v_done, 'remaining_debt', v_owed - round(p_amount,2));
end $$;

-- Cancel a sale: stock goes back, it drops out of all totals.
create or replace function public.void_sale(p_sale bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.sales; i record; v_after integer;
begin
  if not public.inv_is_admin() then raise exception 'Only an admin can void a sale'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'A reason is required'; end if;
  select * into s from public.sales where id = p_sale for update;
  if not found then raise exception 'Sale not found'; end if;
  if s.voided  then raise exception 'Sale is already voided'; end if;

  for i in select * from public.sale_lines where sale_id = p_sale and product_id is not null loop
    update public.products set quantity = quantity + i.qty, updated_at = now()
     where id = i.product_id returning quantity into v_after;
    insert into public.stock_movements(product_id, change, qty_after, kind, unit_cost, reference, note, created_by)
    values (i.product_id, i.qty, v_after, 'void', i.unit_cost, s.receipt_no, trim(p_reason), auth.uid());
  end loop;

  update public.sales set voided = true, void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid()
   where id = p_sale;
  perform public.inv_audit('sale.void', jsonb_build_object('receipt', s.receipt_no, 'reason', p_reason, 'total', s.total));
  return public.sale_json(p_sale);
end $$;

-- ---------------------------------------------------------------------
-- 7. Function permissions: logged-in users only, never the anon key
-- ---------------------------------------------------------------------
revoke execute on function
  public.inv_role(), public.inv_is_staff(), public.inv_is_admin(), public.inv_is_super_admin(),
  public.inv_audit(text, jsonb), public.inv_num(text), public.inv_handle_new_user(),
  public.admin_set_user(uuid, text, boolean, text),
  public.save_product(jsonb), public.receive_stock(bigint, integer, numeric, text),
  public.adjust_stock(bigint, integer, text), public.archive_product(bigint),
  public.create_sale(jsonb), public.sale_json(bigint),
  public.record_payment(bigint, numeric, text, text, uuid),
  public.record_debtor_payment(text, numeric, text, text, uuid),
  public.void_sale(bigint, text)
from public, anon;
grant execute on function
  public.inv_role(), public.inv_is_staff(), public.inv_is_admin(), public.inv_is_super_admin(),
  public.admin_set_user(uuid, text, boolean, text),
  public.save_product(jsonb), public.receive_stock(bigint, integer, numeric, text),
  public.adjust_stock(bigint, integer, text), public.archive_product(bigint),
  public.create_sale(jsonb), public.sale_json(bigint),
  public.record_payment(bigint, numeric, text, text, uuid),
  public.record_debtor_payment(text, numeric, text, text, uuid),
  public.void_sale(bigint, text)
to authenticated;
-- internal helpers stay private
revoke execute on function public.inv_audit(text, jsonb), public.inv_num(text), public.inv_handle_new_user() from authenticated;
