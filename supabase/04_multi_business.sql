-- =====================================================================
--  INVENTRA v2 — one system for many businesses (run AFTER 01, 02, 03)
--
--  Adds
--   * Businesses (agrovet, chemist, supermarket, general shop, ...).
--     Each business sees only its own data. New businesses register
--     themselves and wait for the super admin (developer) to approve.
--   * Branches: separate stock per branch, transfers between branches.
--   * Units & packs: stock is kept in a base unit (piece, tablet, kg, ...)
--     and sold in any pack (box of 100, strip of 10, crate of 24, bag of 70 kg).
--     Decimal quantities for loose goods (0.5 kg).
--   * Barcodes: every pack size can have its own barcode.
--   * VAT: standard / zero-rated / exempt per product, prices include VAT.
--   * Batches & expiry: stock is held in batches with their own expiry and
--     cost; sales take the batch that expires first (FEFO), expired stock
--     can't be sold, and profit uses the real cost of the batch sold.
--   * Prescription-only products need a prescription reference to sell.
--
--  Roles
--   super_admin : developer — approves/suspends businesses, can open any
--                 business for support. Not tied to one business.
--   owner       : runs one business — settings, branches, admins, everything.
--   admin       : manager — products, stock, prices, cashiers, reports.
--   user        : cashier — sells and takes payments at ONE branch.
--
--  The shop already in the system becomes the first business (with a
--  "Main Branch"), its admins become owners. Safe to re-run.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Businesses and branches
-- ---------------------------------------------------------------------
create table if not exists public.businesses (
  id                 bigint generated always as identity primary key,
  name               text not null check (length(trim(name)) > 0),
  business_type      text not null default 'general'
                     check (business_type in ('agrovet','chemist','supermarket','general','small_shop','hardware','other')),
  phone              text,
  email              text,
  address            text,
  kra_pin            text,
  receipt_footer     text default 'Thank you for shopping with us!',
  currency           text not null default 'KES',
  vat_registered     boolean not null default false,
  standard_vat_rate  numeric(5,2) not null default 16 check (standard_vat_rate >= 0 and standard_vat_rate < 100),
  status             text not null default 'pending' check (status in ('pending','active','suspended')),
  next_receipt_no    bigint not null default 1,
  created_at         timestamptz not null default now(),
  created_by         uuid references auth.users(id)
);

create table if not exists public.branches (
  id           bigint generated always as identity primary key,
  business_id  bigint not null references public.businesses(id) on delete cascade,
  name         text not null check (length(trim(name)) > 0),
  location     text,
  phone        text,
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);
create unique index if not exists inv_branches_unique on public.branches (business_id, lower(trim(name)));

-- ---------------------------------------------------------------------
-- 2. Staff belong to a business (and cashiers to a branch)
-- ---------------------------------------------------------------------
alter table public.staff_profiles add column if not exists business_id bigint references public.businesses(id);
alter table public.staff_profiles add column if not exists branch_id   bigint references public.branches(id);
alter table public.staff_profiles drop constraint if exists staff_profiles_role_check;
alter table public.staff_profiles add constraint staff_profiles_role_check
  check (role in ('super_admin','owner','admin','user'));

-- ---------------------------------------------------------------------
-- 3. Products, units/packs, branch stock, batches
-- ---------------------------------------------------------------------
alter table public.products add column if not exists business_id       bigint references public.businesses(id);
alter table public.products add column if not exists sku               text;
alter table public.products add column if not exists base_unit         text not null default 'pcs';
alter table public.products add column if not exists allow_decimal     boolean not null default false;
alter table public.products add column if not exists vat_category      text not null default 'standard';
alter table public.products add column if not exists prescription_only boolean not null default false;
alter table public.products add column if not exists track_expiry      boolean not null default false;
alter table public.products add column if not exists reorder_level     numeric(14,3) not null default 0;
alter table public.products drop constraint if exists products_vat_category_check;
alter table public.products add constraint products_vat_category_check check (vat_category in ('standard','zero','exempt'));

create table if not exists public.product_units (
  id               bigint generated always as identity primary key,
  business_id      bigint not null references public.businesses(id),
  product_id       bigint not null references public.products(id),
  name             text not null check (length(trim(name)) > 0),
  factor           numeric(14,3) not null check (factor > 0),      -- how many base units are in this pack
  barcode          text,
  retail_price     numeric(12,2) not null check (retail_price >= 0),
  wholesale_price  numeric(12,2) check (wholesale_price >= 0),
  is_base          boolean not null default false,
  active           boolean not null default true
);
create unique index if not exists inv_units_one_base on public.product_units (product_id) where is_base and active;
create unique index if not exists inv_units_name     on public.product_units (product_id, lower(trim(name))) where active;
create unique index if not exists inv_units_barcode  on public.product_units (business_id, barcode) where barcode is not null and active;

create table if not exists public.branch_stock (
  business_id  bigint not null references public.businesses(id),
  branch_id    bigint not null references public.branches(id),
  product_id   bigint not null references public.products(id),
  quantity     numeric(14,3) not null default 0 check (quantity >= 0),   -- in base units, = sum of batches
  primary key (branch_id, product_id)
);

create table if not exists public.stock_batches (
  id           bigint generated always as identity primary key,
  business_id  bigint not null references public.businesses(id),
  branch_id    bigint not null references public.branches(id),
  product_id   bigint not null references public.products(id),
  batch_no     text,
  expiry_date  date,
  quantity     numeric(14,3) not null check (quantity >= 0),             -- base units left in this batch
  unit_cost    numeric(14,4) not null default 0 check (unit_cost >= 0),  -- cost per base unit
  source       text,
  received_at  timestamptz not null default now()
);
create index if not exists inv_batches_fefo on public.stock_batches (branch_id, product_id, expiry_date, received_at, id) where quantity > 0;

-- ---------------------------------------------------------------------
-- 4. Sales side
-- ---------------------------------------------------------------------
alter table public.sales add column if not exists business_id      bigint references public.businesses(id);
alter table public.sales add column if not exists branch_id        bigint references public.branches(id);
alter table public.sales add column if not exists prescription_ref text;
alter table public.sales add column if not exists prescriber       text;
alter table public.sales add column if not exists vat_total        numeric(12,2) not null default 0;
alter table public.sales drop constraint if exists sales_receipt_no_key;
create unique index if not exists inv_sales_receipt_unique on public.sales (business_id, receipt_no);
create index if not exists inv_sales_business_time on public.sales (business_id, created_at desc);

-- sale_lines: quantities can now be decimals and in any pack
drop view if exists public.sale_items_view;
drop view if exists public.product_list;
alter table public.sale_lines alter column qty type numeric(14,3);
alter table public.sale_lines add column if not exists business_id bigint references public.businesses(id);
alter table public.sale_lines add column if not exists unit_id     bigint references public.product_units(id);
alter table public.sale_lines add column if not exists unit_name   text not null default 'pcs';
alter table public.sale_lines add column if not exists factor      numeric(14,3) not null default 1;
alter table public.sale_lines add column if not exists base_qty    numeric(14,3);
alter table public.sale_lines add column if not exists vat_category text;
alter table public.sale_lines add column if not exists vat_rate    numeric(5,2) not null default 0;
alter table public.sale_lines add column if not exists vat_amount  numeric(12,2) not null default 0;
alter table public.sale_lines add column if not exists cost_total  numeric(14,2);
alter table public.sale_lines alter column unit_cost type numeric(14,4);

create table if not exists public.sale_line_batches (
  id           bigint generated always as identity primary key,
  sale_line_id bigint not null references public.sale_lines(id) on delete cascade,
  batch_id     bigint not null references public.stock_batches(id),
  qty          numeric(14,3) not null check (qty > 0),
  unit_cost    numeric(14,4) not null
);
create index if not exists inv_slb_line on public.sale_line_batches (sale_line_id);

alter table public.sale_payments  add column if not exists business_id bigint references public.businesses(id);
alter table public.audit_log      add column if not exists business_id bigint;
alter table public.stock_movements add column if not exists business_id bigint references public.businesses(id);
alter table public.stock_movements add column if not exists branch_id   bigint references public.branches(id);
alter table public.stock_movements add column if not exists batch_id    bigint references public.stock_batches(id);
alter table public.stock_movements alter column change    type numeric(14,3);
alter table public.stock_movements alter column qty_after type numeric(14,3);
alter table public.stock_movements alter column unit_cost type numeric(14,4);
alter table public.stock_movements drop constraint if exists stock_movements_kind_check;
alter table public.stock_movements add constraint stock_movements_kind_check
  check (kind in ('opening','purchase','sale','adjustment','void','import','transfer_in','transfer_out','write_off'));

-- ---------------------------------------------------------------------
-- 5. Move the existing shop into business #1
-- ---------------------------------------------------------------------
do $$
declare v_biz bigint; v_branch bigint; p record; v_unit bigint;
begin
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='products' and column_name='retail_price') then

    select id into v_biz from public.businesses order by id limit 1;
    if v_biz is null and not exists (select 1 from public.products) and not exists (select 1 from public.sales)
       and not exists (select 1 from public.staff_profiles where role in ('admin','user')) then
      -- brand-new installation: nothing to move, businesses will register themselves
      alter table public.products drop column if exists quantity;
      alter table public.products drop column if exists buying_price;
      alter table public.products drop column if exists wholesale_price;
      alter table public.products drop column if exists retail_price;
      alter table public.products drop column if exists expiry_date;
      return;
    end if;
    if v_biz is null then
      insert into public.businesses(name, business_type, status)
      values ('ADONAI AGROVET', 'agrovet', 'active') returning id into v_biz;
    end if;
    select id into v_branch from public.branches where business_id = v_biz order by id limit 1;
    if v_branch is null then
      insert into public.branches(business_id, name) values (v_biz, 'Main Branch') returning id into v_branch;
    end if;

    update public.staff_profiles set business_id = v_biz where business_id is null and active and role in ('admin','user');
    update public.staff_profiles set role = 'owner' where business_id = v_biz and role = 'admin';
    update public.staff_profiles set branch_id = v_branch where business_id = v_biz and role = 'user' and branch_id is null;

    update public.products set business_id = v_biz where business_id is null;
    for p in select * from public.products where business_id = v_biz loop
      if not exists (select 1 from public.product_units where product_id = p.id) then
        insert into public.product_units(business_id, product_id, name, factor, retail_price, wholesale_price, is_base, active)
        values (v_biz, p.id, 'pcs', 1, p.retail_price, p.wholesale_price, true, p.active);
      end if;
      if p.expiry_date is not null then
        update public.products set track_expiry = true where id = p.id;
      end if;
      insert into public.branch_stock(business_id, branch_id, product_id, quantity)
      values (v_biz, v_branch, p.id, p.quantity) on conflict do nothing;
      if p.quantity > 0 then
        insert into public.stock_batches(business_id, branch_id, product_id, expiry_date, quantity, unit_cost, source)
        values (v_biz, v_branch, p.id, p.expiry_date, p.quantity, p.buying_price, 'Moved from v1');
      end if;
    end loop;

    update public.sales set business_id = v_biz, branch_id = v_branch where business_id is null;
    update public.sale_lines l set business_id = v_biz, base_qty = coalesce(l.base_qty, l.qty),
           cost_total = coalesce(l.cost_total, round(l.qty * coalesce(l.unit_cost,0), 2)),
           unit_id = coalesce(l.unit_id, (select u.id from public.product_units u where u.product_id = l.product_id and u.is_base limit 1))
     where l.business_id is null;
    update public.sale_payments set business_id = v_biz where business_id is null;
    update public.stock_movements set business_id = v_biz, branch_id = v_branch where business_id is null;
    update public.audit_log set business_id = v_biz where business_id is null;

    -- receipt numbers continue from the last one
    update public.businesses set next_receipt_no = greatest(next_receipt_no,
           coalesce((select max(nullif(regexp_replace(receipt_no, '^.*-', ''), '')::bigint)
                       from public.sales where business_id = v_biz and receipt_no ~ '^RCPT-[0-9]{6}-[0-9]+$'), 0) + 1)
     where id = v_biz;

    -- old single-shop columns are replaced by units, batches and branch stock
    alter table public.products drop column if exists quantity;
    alter table public.products drop column if exists buying_price;
    alter table public.products drop column if exists wholesale_price;
    alter table public.products drop column if exists retail_price;
    alter table public.products drop column if exists expiry_date;
  end if;
end $$;

alter table public.products alter column business_id set not null;
drop index if exists public.inv_products_unique_active;
create unique index if not exists inv_products_unique_v2
  on public.products (business_id, lower(trim(name)), coalesce(weight,0), coalesce(weight_unit,'')) where active;
create unique index if not exists inv_products_sku on public.products (business_id, lower(sku)) where sku is not null and active;

-- old v1 functions whose signatures change
drop function if exists public.receive_stock(bigint, integer, numeric, text);
drop function if exists public.adjust_stock(bigint, integer, text);
drop function if exists public.admin_set_user(uuid, text, boolean, text);
drop function if exists public.save_product(jsonb);          -- now returns jsonb

-- ---------------------------------------------------------------------
-- 6. Who am I? (role, business, branch)
-- ---------------------------------------------------------------------
create or replace function public.inv_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.staff_profiles where id = auth.uid() and active
$$;
create or replace function public.inv_is_super_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.inv_role() = 'super_admin', false)
$$;
-- The business this user works in right now (only if it is active,
-- or if the user is the super admin who opened it for support).
create or replace function public.inv_business() returns bigint
language sql stable security definer set search_path = public as $$
  select p.business_id from public.staff_profiles p join public.businesses b on b.id = p.business_id
   where p.id = auth.uid() and p.active and (b.status = 'active' or p.role = 'super_admin')
$$;
create or replace function public.inv_is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select public.inv_business() is not null
$$;
create or replace function public.inv_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select public.inv_is_staff() and coalesce(public.inv_role() in ('super_admin','owner','admin'), false)
$$;
create or replace function public.inv_is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select public.inv_is_staff() and coalesce(public.inv_role() in ('super_admin','owner'), false)
$$;
-- Cashiers are tied to one branch; managers see all branches (null).
create or replace function public.inv_branch() returns bigint
language sql stable security definer set search_path = public as $$
  select case when role = 'user' then branch_id end from public.staff_profiles where id = auth.uid() and active
$$;
create or replace function public.inv_can_branch(p_branch bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select public.inv_is_staff()
     and exists (select 1 from public.branches where id = p_branch and business_id = public.inv_business())
     and (public.inv_branch() is null or public.inv_branch() = p_branch)
$$;

create or replace function public.inv_audit(p_action text, p_details jsonb) returns void
language sql security definer set search_path = public as $$
  insert into public.audit_log(actor, actor_email, action, details, business_id)
  values (auth.uid(), (select email from public.staff_profiles where id = auth.uid()), p_action, p_details, public.inv_business())
$$;

create or replace function public.inv_today() returns date
language sql stable as $$ select (now() at time zone 'Africa/Nairobi')::date $$;

-- ---------------------------------------------------------------------
-- 7. Row Level Security — every row is fenced to its business
-- ---------------------------------------------------------------------
alter table public.businesses        enable row level security;
alter table public.branches          enable row level security;
alter table public.product_units     enable row level security;
alter table public.branch_stock      enable row level security;
alter table public.stock_batches     enable row level security;
alter table public.sale_line_batches enable row level security;

revoke all on public.businesses, public.branches, public.product_units, public.branch_stock,
              public.stock_batches, public.sale_line_batches from anon;
revoke insert, update, delete, truncate on public.businesses, public.branches, public.product_units,
              public.branch_stock, public.stock_batches, public.sale_line_batches from authenticated;
grant select on public.businesses, public.branches, public.product_units, public.branch_stock,
                public.stock_batches, public.sale_line_batches to authenticated;

drop policy if exists biz_read on public.businesses;
create policy biz_read on public.businesses for select to authenticated using (
  public.inv_is_super_admin()
  or id = (select business_id from public.staff_profiles where id = auth.uid() and active));

drop policy if exists branches_read on public.branches;
create policy branches_read on public.branches for select to authenticated
  using (business_id = public.inv_business());

drop policy if exists profiles_read on public.staff_profiles;
create policy profiles_read on public.staff_profiles for select to authenticated using (
  id = auth.uid() or public.inv_is_super_admin()
  or (public.inv_is_admin() and business_id = public.inv_business()));

drop policy if exists products_read on public.products;
create policy products_read on public.products for select to authenticated
  using (business_id = public.inv_business());

drop policy if exists units_read on public.product_units;
create policy units_read on public.product_units for select to authenticated
  using (business_id = public.inv_business());

drop policy if exists branch_stock_read on public.branch_stock;
create policy branch_stock_read on public.branch_stock for select to authenticated
  using (business_id = public.inv_business() and public.inv_can_branch(branch_id));

drop policy if exists batches_read on public.stock_batches;          -- costs: managers only
create policy batches_read on public.stock_batches for select to authenticated
  using (business_id = public.inv_business() and public.inv_is_admin());

drop policy if exists sales_read on public.sales;
create policy sales_read on public.sales for select to authenticated
  using (business_id = public.inv_business() and public.inv_can_branch(branch_id));

drop policy if exists sale_items_read on public.sale_lines;          -- costs: managers only
create policy sale_items_read on public.sale_lines for select to authenticated
  using (business_id = public.inv_business() and public.inv_is_admin());

drop policy if exists slb_read on public.sale_line_batches;
create policy slb_read on public.sale_line_batches for select to authenticated using (
  public.inv_is_admin() and exists (select 1 from public.sale_lines l where l.id = sale_line_id and l.business_id = public.inv_business()));

drop policy if exists payments_read on public.sale_payments;
create policy payments_read on public.sale_payments for select to authenticated using (
  business_id = public.inv_business()
  and exists (select 1 from public.sales s where s.id = sale_id and public.inv_can_branch(s.branch_id)));

drop policy if exists movements_read on public.stock_movements;
create policy movements_read on public.stock_movements for select to authenticated
  using (business_id = public.inv_business() and public.inv_is_admin());

drop policy if exists audit_read on public.audit_log;
create policy audit_read on public.audit_log for select to authenticated
  using (public.inv_is_super_admin() or (business_id = public.inv_business() and public.inv_is_owner()));

-- Sale lines for every staff member, cost hidden unless manager.
create view public.sale_items_view as
  select l.id, l.sale_id, l.product_id, l.product_name, l.unit_id, l.unit_name, l.factor, l.qty, l.base_qty,
         l.unit_price, l.discount, l.line_total, l.vat_category, l.vat_rate, l.vat_amount,
         case when public.inv_is_admin() then l.unit_cost end  as unit_cost,
         case when public.inv_is_admin() then l.cost_total end as cost_total
  from public.sale_lines l join public.sales s on s.id = l.sale_id
  where l.business_id = public.inv_business() and public.inv_can_branch(s.branch_id);
revoke all on public.sale_items_view from anon;
grant select on public.sale_items_view to authenticated;

do $$
begin
  begin execute 'alter publication supabase_realtime add table public.branch_stock'; exception when others then null; end;
end $$;

-- ---------------------------------------------------------------------
-- 8. Business registration, settings, branches, platform admin
-- ---------------------------------------------------------------------
-- A newly signed-up person registers their business. It stays "pending"
-- until the super admin approves it.
create or replace function public.register_business(p jsonb) returns public.businesses
language plpgsql security definer set search_path = public as $$
declare me public.staff_profiles; b public.businesses; v_branch bigint;
begin
  select * into me from public.staff_profiles where id = auth.uid() for update;
  if not found then raise exception 'Please log in first'; end if;
  if me.business_id is not null then raise exception 'Your account already belongs to a business'; end if;
  if me.role = 'super_admin' then raise exception 'The super admin cannot own a business'; end if;
  if coalesce(trim(p->>'name'),'') = '' then raise exception 'Enter the business name'; end if;

  insert into public.businesses(name, business_type, phone, email, address, kra_pin, status, created_by)
  values (trim(p->>'name'), coalesce(nullif(p->>'business_type',''),'general'), nullif(trim(p->>'phone'),''),
          coalesce(nullif(trim(p->>'email'),''), me.email), nullif(trim(p->>'address'),''),
          nullif(upper(trim(p->>'kra_pin')),''), 'pending', auth.uid())
  returning * into b;
  insert into public.branches(business_id, name, location)
  values (b.id, coalesce(nullif(trim(p->>'branch_name'),''), 'Main Branch'), nullif(trim(p->>'address'),''))
  returning id into v_branch;

  update public.staff_profiles set business_id = b.id, branch_id = null, role = 'owner', active = true,
         full_name = coalesce(nullif(trim(p->>'owner_name'),''), full_name), updated_at = now()
   where id = auth.uid();
  insert into public.audit_log(actor, actor_email, action, details, business_id)
  values (auth.uid(), me.email, 'business.register', jsonb_build_object('name', b.name, 'type', b.business_type), b.id);
  return b;
end $$;

create or replace function public.save_business(p jsonb) returns public.businesses
language plpgsql security definer set search_path = public as $$
declare b public.businesses; v_rate numeric := coalesce(public.inv_num(p->>'standard_vat_rate'), 16);
begin
  if not public.inv_is_owner() then raise exception 'Only the business owner can change business settings'; end if;
  if coalesce(trim(p->>'name'),'') = '' then raise exception 'Enter the business name'; end if;
  if v_rate < 0 or v_rate >= 100 then raise exception 'VAT rate must be between 0 and 99'; end if;
  update public.businesses set
    name = trim(p->>'name'),
    business_type = coalesce(nullif(p->>'business_type',''), business_type),
    phone = nullif(trim(p->>'phone'),''), email = nullif(trim(p->>'email'),''),
    address = nullif(trim(p->>'address'),''), kra_pin = nullif(upper(trim(p->>'kra_pin')),''),
    receipt_footer = nullif(trim(p->>'receipt_footer'),''),
    vat_registered = coalesce((p->>'vat_registered')::boolean, false),
    standard_vat_rate = v_rate
  where id = public.inv_business() returning * into b;
  perform public.inv_audit('business.update', to_jsonb(b) - 'next_receipt_no');
  return b;
end $$;

create or replace function public.save_branch(p jsonb) returns public.branches
language plpgsql security definer set search_path = public as $$
declare r public.branches; v_id bigint := public.inv_num(p->>'id')::bigint;
        v_active boolean := coalesce((p->>'active')::boolean, true);
begin
  if not public.inv_is_owner() then raise exception 'Only the business owner can manage branches'; end if;
  if coalesce(trim(p->>'name'),'') = '' then raise exception 'Enter the branch name'; end if;
  if v_id is null then
    insert into public.branches(business_id, name, location, phone)
    values (public.inv_business(), trim(p->>'name'), nullif(trim(p->>'location'),''), nullif(trim(p->>'phone'),''))
    returning * into r;
  else
    if not v_active and not exists (select 1 from public.branches where business_id = public.inv_business()
                                    and active and id <> v_id) then
      raise exception 'You need at least one open branch';
    end if;
    if not v_active and exists (select 1 from public.branch_stock where branch_id = v_id and quantity > 0) then
      raise exception 'Move or write off this branch''s stock before closing it';
    end if;
    update public.branches set name = trim(p->>'name'), location = nullif(trim(p->>'location'),''),
           phone = nullif(trim(p->>'phone'),''), active = v_active
     where id = v_id and business_id = public.inv_business() returning * into r;
    if not found then raise exception 'Branch not found'; end if;
  end if;
  perform public.inv_audit('branch.save', to_jsonb(r));
  return r;
exception when unique_violation then raise exception 'A branch with this name already exists';
end $$;

-- Super admin: list, approve, suspend, and open a business for support.
create or replace function public.platform_businesses() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.inv_is_super_admin() then raise exception 'Super admin only'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', b.id, 'name', b.name, 'business_type', b.business_type, 'status', b.status, 'phone', b.phone,
      'email', b.email, 'created_at', b.created_at,
      'owner', (select string_agg(coalesce(full_name, email) || ' <' || email || '>', ', ')
                  from public.staff_profiles where business_id = b.id and role = 'owner'),
      'staff', (select count(*) from public.staff_profiles where business_id = b.id and role <> 'super_admin'),
      'branches', (select count(*) from public.branches where business_id = b.id and active),
      'products', (select count(*) from public.products where business_id = b.id and active),
      'sales_30d', (select coalesce(sum(total),0) from public.sales where business_id = b.id and not voided
                      and created_at > now() - interval '30 days')
    ) order by b.status = 'pending' desc, b.created_at desc) from public.businesses b), '[]'::jsonb);
end $$;

create or replace function public.platform_set_status(p_business bigint, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.inv_is_super_admin() then raise exception 'Super admin only'; end if;
  if p_status not in ('pending','active','suspended') then raise exception 'Invalid status'; end if;
  update public.businesses set status = p_status where id = p_business;
  if not found then raise exception 'Business not found'; end if;
  insert into public.audit_log(actor, actor_email, action, details, business_id)
  values (auth.uid(), (select email from public.staff_profiles where id = auth.uid()), 'business.status',
          jsonb_build_object('status', p_status), p_business);
end $$;

-- p_business null = leave the business (back to the platform page)
create or replace function public.platform_open_business(p_business bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.inv_is_super_admin() then raise exception 'Super admin only'; end if;
  if p_business is not null and not exists (select 1 from public.businesses where id = p_business) then
    raise exception 'Business not found';
  end if;
  update public.staff_profiles set business_id = p_business, branch_id = null, updated_at = now() where id = auth.uid();
  if p_business is not null then
    insert into public.audit_log(actor, actor_email, action, details, business_id)
    values (auth.uid(), (select email from public.staff_profiles where id = auth.uid()), 'support.open', '{}'::jsonb, p_business);
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 9. Staff management
-- ---------------------------------------------------------------------
-- owner: manages admins and cashiers. admin: manages cashiers.
-- super admin: anything, including owners. Cashiers need a branch.
create or replace function public.admin_set_user(
  p_user uuid, p_role text, p_active boolean, p_full_name text default null, p_branch bigint default null)
returns public.staff_profiles
language plpgsql security definer set search_path = public as $$
declare
  me     text := public.inv_role();
  v_biz  bigint := public.inv_business();
  target public.staff_profiles;
begin
  if not public.inv_is_admin() then raise exception 'Only a manager can manage users'; end if;
  select * into target from public.staff_profiles where id = p_user for update;
  if not found then raise exception 'User account not found'; end if;
  if p_user = auth.uid() then raise exception 'You cannot change your own role or status'; end if;
  if target.role = 'super_admin' then raise exception 'The super admin account cannot be changed from the app'; end if;
  -- an account just created by this manager joins this business
  if target.business_id is null then
    if target.created_at < now() - interval '1 day' then
      raise exception 'This account belongs to nobody yet — ask the person to register or ask the super admin';
    end if;
  elsif target.business_id <> v_biz then
    raise exception 'This user belongs to another business';
  end if;
  if p_role not in ('owner','admin','user') then raise exception 'Role must be owner, admin or user'; end if;
  if (p_role = 'owner' or target.role = 'owner') and me <> 'super_admin' then
    raise exception 'Only the super admin can create or change an owner';
  end if;
  if (p_role = 'admin' or target.role = 'admin') and me not in ('owner','super_admin') then
    raise exception 'Only the owner can create or change managers';
  end if;
  if p_role = 'user' and p_branch is null then raise exception 'Choose the branch this cashier works at'; end if;
  if p_branch is not null and not exists (select 1 from public.branches where id = p_branch and business_id = v_biz and active) then
    raise exception 'Branch not found';
  end if;

  update public.staff_profiles
     set business_id = v_biz, role = p_role, active = p_active, branch_id = p_branch,
         full_name = coalesce(nullif(trim(p_full_name),''), full_name), updated_at = now()
   where id = p_user returning * into target;
  perform public.inv_audit('user.update', jsonb_build_object(
    'user', target.email, 'role', target.role, 'active', target.active, 'branch', p_branch));
  return target;
end $$;

-- ---------------------------------------------------------------------
-- 10. Products and units
-- ---------------------------------------------------------------------
-- p: {id?, name, sku, category, company, details, weight, weight_unit, base_unit,
--     allow_decimal, vat_category, prescription_only, track_expiry, reorder_level,
--     units: [{id?, name, factor, barcode, retail_price, wholesale_price, is_base}]}
create or replace function public.save_product(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_biz   bigint := public.inv_business();
  v_id    bigint := public.inv_num(p->>'id')::bigint;
  r       public.products;
  u       jsonb;
  v_keep  bigint[] := '{}';
  v_uid   bigint;
  v_bases int;
  v_base_name text := coalesce(nullif(trim(p->>'base_unit'),''), 'pcs');
  v_factor numeric; v_retail numeric; v_whole numeric;
begin
  if not public.inv_is_admin() then raise exception 'Only a manager can add or edit products'; end if;
  if coalesce(trim(p->>'name'),'') = '' then raise exception 'Product name is required'; end if;
  if coalesce(p->>'vat_category','standard') not in ('standard','zero','exempt') then raise exception 'Invalid VAT category'; end if;
  if jsonb_typeof(p->'units') <> 'array' or jsonb_array_length(p->'units') = 0 then raise exception 'Add at least one selling unit'; end if;
  select count(*) into v_bases from jsonb_array_elements(p->'units') e where coalesce((e->>'is_base')::boolean, false);
  if v_bases <> 1 then raise exception 'Exactly one unit must be the base unit'; end if;
  if coalesce(public.inv_num(p->>'reorder_level'),0) < 0 then raise exception 'Reorder level cannot be negative'; end if;

  if v_id is null then
    insert into public.products(business_id, name, sku, category, company, details, weight, weight_unit, base_unit,
                                allow_decimal, vat_category, prescription_only, track_expiry, reorder_level)
    values (v_biz, trim(p->>'name'), nullif(trim(p->>'sku'),''), nullif(trim(p->>'category'),''),
            nullif(trim(p->>'company'),''), nullif(trim(p->>'details'),''), public.inv_num(p->>'weight'),
            nullif(p->>'weight_unit',''), v_base_name, coalesce((p->>'allow_decimal')::boolean, false),
            coalesce(nullif(p->>'vat_category',''),'standard'), coalesce((p->>'prescription_only')::boolean, false),
            coalesce((p->>'track_expiry')::boolean, false), coalesce(public.inv_num(p->>'reorder_level'),0))
    returning * into r;
  else
    update public.products set
      name = trim(p->>'name'), sku = nullif(trim(p->>'sku'),''), category = nullif(trim(p->>'category'),''),
      company = nullif(trim(p->>'company'),''), details = nullif(trim(p->>'details'),''),
      weight = public.inv_num(p->>'weight'), weight_unit = nullif(p->>'weight_unit',''), base_unit = v_base_name,
      allow_decimal = coalesce((p->>'allow_decimal')::boolean, false),
      vat_category = coalesce(nullif(p->>'vat_category',''),'standard'),
      prescription_only = coalesce((p->>'prescription_only')::boolean, false),
      track_expiry = coalesce((p->>'track_expiry')::boolean, false),
      reorder_level = coalesce(public.inv_num(p->>'reorder_level'),0), updated_at = now()
    where id = v_id and business_id = v_biz and active returning * into r;
    if not found then raise exception 'Product not found'; end if;
  end if;

  -- units: base first so the unique "one base" index is never broken mid-way
  update public.product_units set is_base = false where product_id = r.id and is_base;
  for u in select e from jsonb_array_elements(p->'units') e
           order by coalesce((e->>'is_base')::boolean,false) desc loop
    v_factor := case when coalesce((u->>'is_base')::boolean,false) then 1 else public.inv_num(u->>'factor') end;
    v_retail := round(public.inv_num(u->>'retail_price'), 2);
    v_whole  := round(public.inv_num(u->>'wholesale_price'), 2);
    if v_factor is null or v_factor <= 0 then raise exception 'Each pack must contain more than 0 %', v_base_name; end if;
    if v_retail is null or v_retail < 0 then raise exception 'Enter a retail price for %', coalesce(u->>'name', v_base_name); end if;
    if v_whole is not null and v_whole < 0 then raise exception 'Wholesale price cannot be negative'; end if;
    v_uid := public.inv_num(u->>'id')::bigint;
    if v_uid is not null then
      update public.product_units set
        name = case when coalesce((u->>'is_base')::boolean,false) then v_base_name else trim(u->>'name') end,
        factor = v_factor, barcode = nullif(trim(u->>'barcode'),''), retail_price = v_retail,
        wholesale_price = v_whole, is_base = coalesce((u->>'is_base')::boolean,false), active = true
      where id = v_uid and product_id = r.id returning id into v_uid;
    end if;
    if v_uid is null then
      insert into public.product_units(business_id, product_id, name, factor, barcode, retail_price, wholesale_price, is_base)
      values (v_biz, r.id,
              case when coalesce((u->>'is_base')::boolean,false) then v_base_name else trim(u->>'name') end,
              v_factor, nullif(trim(u->>'barcode'),''), v_retail, v_whole, coalesce((u->>'is_base')::boolean,false))
      returning id into v_uid;
    end if;
    v_keep := v_keep || v_uid;
  end loop;
  update public.product_units set active = false where product_id = r.id and not (id = any(v_keep));

  perform public.inv_audit(case when v_id is null then 'product.create' else 'product.update' end,
                           jsonb_build_object('product', r.name, 'id', r.id));
  return public.catalog_item(r.id, null);
exception when unique_violation then
  raise exception 'Duplicate: a product with this name/size or code, a pack with this name, or a barcode is already used';
end $$;

create or replace function public.archive_product(p_product bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  if not public.inv_is_admin() then raise exception 'Only a manager can delete products'; end if;
  if exists (select 1 from public.branch_stock where product_id = p_product and quantity > 0) then
    raise exception 'This product still has stock. Write it off or sell it first.';
  end if;
  update public.products set active = false, updated_at = now()
   where id = p_product and business_id = public.inv_business() and active returning name into v_name;
  if not found then raise exception 'Product not found'; end if;
  update public.product_units set active = false where product_id = p_product;
  perform public.inv_audit('product.delete', jsonb_build_object('id', p_product, 'product', v_name));
end $$;

-- One product as the app sees it (units, stock at a branch, nearest expiry; costs only for managers).
create or replace function public.catalog_item(p_product bigint, p_branch bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(pr) - 'business_id' || jsonb_build_object(
    'units', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'factor', u.factor,
               'barcode', u.barcode, 'retail_price', u.retail_price, 'wholesale_price', u.wholesale_price,
               'is_base', u.is_base) order by u.factor)
             from public.product_units u where u.product_id = pr.id and u.active), '[]'::jsonb),
    'quantity', coalesce((select quantity from public.branch_stock where product_id = pr.id and branch_id = p_branch), 0),
    'sellable', coalesce((select sum(quantity) from public.stock_batches where product_id = pr.id and branch_id = p_branch
                            and quantity > 0 and (expiry_date is null or expiry_date >= public.inv_today())), 0),
    'expired_qty', coalesce((select sum(quantity) from public.stock_batches where product_id = pr.id and branch_id = p_branch
                            and quantity > 0 and expiry_date < public.inv_today()), 0),
    'next_expiry', (select min(expiry_date) from public.stock_batches where product_id = pr.id and branch_id = p_branch
                      and quantity > 0 and expiry_date >= public.inv_today()),
    'avg_cost', case when public.inv_is_admin() then
                  (select round(sum(quantity*unit_cost)/nullif(sum(quantity),0), 4) from public.stock_batches
                    where product_id = pr.id and branch_id = p_branch and quantity > 0) end,
    'last_cost', case when public.inv_is_admin() then
                  (select unit_cost from public.stock_batches where product_id = pr.id
                    order by received_at desc, id desc limit 1) end)
  from public.products pr
  where pr.id = p_product and pr.business_id = public.inv_business()
$$;

-- Whole catalogue for one branch (used by Stock and Sell pages) — one query, fast for big shops.
create or replace function public.get_catalog(p_branch bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_biz bigint := public.inv_business(); v_admin boolean := public.inv_is_admin(); v_today date := public.inv_today();
begin
  if not public.inv_can_branch(p_branch) then raise exception 'You cannot open this branch'; end if;
  return coalesce((
    with u as (
      select product_id, jsonb_agg(jsonb_build_object('id', id, 'name', name, 'factor', factor, 'barcode', barcode,
               'retail_price', retail_price, 'wholesale_price', wholesale_price, 'is_base', is_base) order by factor) units
      from public.product_units where business_id = v_biz and active group by product_id),
    bt as (
      select product_id,
             sum(quantity) filter (where expiry_date is null or expiry_date >= v_today) sellable,
             sum(quantity) filter (where expiry_date < v_today) expired_qty,
             min(expiry_date) filter (where expiry_date >= v_today) next_expiry,
             round(sum(quantity*unit_cost)/nullif(sum(quantity),0), 4) avg_cost
      from public.stock_batches where branch_id = p_branch and quantity > 0 group by product_id),
    lc as (
      select distinct on (product_id) product_id, unit_cost from public.stock_batches
      where business_id = v_biz order by product_id, received_at desc, id desc)
    select jsonb_agg(to_jsonb(pr) - 'business_id' || jsonb_build_object(
             'units', coalesce(u.units, '[]'::jsonb),
             'quantity', coalesce(bs.quantity, 0),
             'sellable', coalesce(bt.sellable, 0),
             'expired_qty', coalesce(bt.expired_qty, 0),
             'next_expiry', bt.next_expiry,
             'avg_cost', case when v_admin then bt.avg_cost end,
             'last_cost', case when v_admin then lc.unit_cost end)
           order by lower(pr.name))
    from public.products pr
    left join u  on u.product_id = pr.id
    left join bt on bt.product_id = pr.id
    left join lc on lc.product_id = pr.id
    left join public.branch_stock bs on bs.product_id = pr.id and bs.branch_id = p_branch
    where pr.business_id = v_biz and pr.active), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- 11. Stock: receive, take from batches (FEFO), adjust, write off, transfer
-- ---------------------------------------------------------------------
-- Locks the branch/product stock row; every stock change goes through here first.
create or replace function public.inv_lock_stock(p_branch bigint, p_product bigint) returns numeric
language plpgsql security definer set search_path = public as $$
declare q numeric;
begin
  insert into public.branch_stock(business_id, branch_id, product_id, quantity)
  values (public.inv_business(), p_branch, p_product, 0) on conflict do nothing;
  select quantity into q from public.branch_stock where branch_id = p_branch and product_id = p_product for update;
  return q;
end $$;

-- Takes p_qty base units out of a branch's batches, earliest expiry first,
-- never expired ones. Returns [{batch_id, qty, unit_cost, batch_no, expiry_date}].
create or replace function public.inv_take_fefo(p_branch bigint, p_product bigint, p_qty numeric, p_allow_expired boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare left_q numeric := p_qty; b record; take numeric; out jsonb := '[]'::jsonb;
begin
  if (select coalesce(sum(quantity),0) from public.stock_batches
       where branch_id = p_branch and product_id = p_product and quantity > 0
         and (p_allow_expired or expiry_date is null or expiry_date >= public.inv_today())) < p_qty then
    return null;                                     -- not enough usable stock: change nothing
  end if;
  for b in select * from public.stock_batches
            where branch_id = p_branch and product_id = p_product and quantity > 0
              and (p_allow_expired or expiry_date is null or expiry_date >= public.inv_today())
            order by expiry_date nulls last, received_at, id
            for update
  loop
    exit when left_q <= 0;
    take := least(left_q, b.quantity);
    update public.stock_batches set quantity = quantity - take where id = b.id;
    out := out || jsonb_build_object('batch_id', b.id, 'qty', take, 'unit_cost', b.unit_cost,
                                     'batch_no', b.batch_no, 'expiry_date', b.expiry_date);
    left_q := left_q - take;
  end loop;
  if left_q > 0 then return null; end if;          -- not enough usable stock
  update public.branch_stock set quantity = quantity - p_qty where branch_id = p_branch and product_id = p_product;
  return out;
end $$;

-- p: {branch_id, product_id, unit_id, qty, unit_cost (per that unit), batch_no, expiry_date, note}
create or replace function public.receive_stock(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_branch bigint := public.inv_num(p->>'branch_id')::bigint;
  pr public.products; un public.product_units;
  v_qty numeric := public.inv_num(p->>'qty');
  v_cost numeric := public.inv_num(p->>'unit_cost');
  v_base numeric; v_batch bigint; v_after numeric;
  v_exp date := nullif(p->>'expiry_date','')::date;
begin
  if not public.inv_is_admin() then raise exception 'Only a manager can receive stock'; end if;
  if not public.inv_can_branch(v_branch) then raise exception 'Choose a valid branch'; end if;
  select * into pr from public.products where id = public.inv_num(p->>'product_id')::bigint and business_id = public.inv_business() and active;
  if not found then raise exception 'Product not found'; end if;
  select * into un from public.product_units where id = public.inv_num(p->>'unit_id')::bigint and product_id = pr.id and active;
  if not found then raise exception 'Choose the pack/unit received'; end if;
  if v_qty is null or v_qty <= 0 then raise exception 'Quantity received must be more than 0'; end if;
  if v_cost is null or v_cost < 0 then raise exception 'Enter the buying price'; end if;
  v_base := round(v_qty * un.factor, 3);
  if not pr.allow_decimal and v_base <> trunc(v_base) then
    raise exception '% is counted in whole %', pr.name, pr.base_unit;
  end if;
  if pr.track_expiry and v_exp is null then raise exception 'Enter the expiry date for %', pr.name; end if;
  if v_exp is not null and v_exp < public.inv_today() then raise exception 'This batch has already expired'; end if;

  perform public.inv_lock_stock(v_branch, pr.id);
  insert into public.stock_batches(business_id, branch_id, product_id, batch_no, expiry_date, quantity, unit_cost, source)
  values (public.inv_business(), v_branch, pr.id, nullif(upper(trim(p->>'batch_no')),''), v_exp, v_base,
          round(v_cost / un.factor, 4), nullif(trim(p->>'note'),''))
  returning id into v_batch;
  update public.branch_stock set quantity = quantity + v_base where branch_id = v_branch and product_id = pr.id
  returning quantity into v_after;
  insert into public.stock_movements(business_id, branch_id, product_id, batch_id, change, qty_after, kind, unit_cost, note, created_by)
  values (public.inv_business(), v_branch, pr.id, v_batch, v_base, v_after, 'purchase', round(v_cost / un.factor, 4),
          nullif(trim(p->>'note'),''), auth.uid());
  perform public.inv_audit('stock.receive', jsonb_build_object('product', pr.name, 'qty', v_qty, 'unit', un.name,
          'unit_cost', v_cost, 'batch', p->>'batch_no', 'expiry', v_exp, 'branch', v_branch));
  return public.catalog_item(pr.id, v_branch);
end $$;

-- Stock take: set the counted quantity (base units).
create or replace function public.adjust_stock(p_branch bigint, p_product bigint, p_new_qty numeric, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare pr public.products; v_old numeric; v_diff numeric; v_cost numeric; v_taken jsonb; v_batch bigint;
begin
  if not public.inv_is_admin() then raise exception 'Only a manager can adjust stock'; end if;
  if not public.inv_can_branch(p_branch) then raise exception 'Choose a valid branch'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'A reason is required for a stock adjustment'; end if;
  select * into pr from public.products where id = p_product and business_id = public.inv_business() and active;
  if not found then raise exception 'Product not found'; end if;
  if p_new_qty is null or p_new_qty < 0 then raise exception 'Counted quantity must be 0 or more'; end if;
  if not pr.allow_decimal and p_new_qty <> trunc(p_new_qty) then raise exception 'Count % in whole %', pr.name, pr.base_unit; end if;

  v_old := public.inv_lock_stock(p_branch, p_product);
  v_diff := round(p_new_qty - v_old, 3);
  if v_diff = 0 then return public.catalog_item(p_product, p_branch); end if;
  if v_diff < 0 then
    v_taken := public.inv_take_fefo(p_branch, p_product, -v_diff, true);
    if v_taken is null then raise exception 'Stock records are out of line — contact support'; end if;
    v_cost := (select sum((e->>'qty')::numeric * (e->>'unit_cost')::numeric) / -v_diff from jsonb_array_elements(v_taken) e);
  else
    select unit_cost into v_cost from public.stock_batches where product_id = p_product
     order by received_at desc, id desc limit 1;
    insert into public.stock_batches(business_id, branch_id, product_id, batch_no, quantity, unit_cost, source)
    values (public.inv_business(), p_branch, p_product, 'ADJ', v_diff, coalesce(v_cost,0), 'Stock take: ' || trim(p_reason))
    returning id into v_batch;
    update public.branch_stock set quantity = quantity + v_diff where branch_id = p_branch and product_id = p_product;
  end if;
  insert into public.stock_movements(business_id, branch_id, product_id, batch_id, change, qty_after, kind, unit_cost, note, created_by)
  values (public.inv_business(), p_branch, p_product, v_batch, v_diff, p_new_qty, 'adjustment', v_cost, trim(p_reason), auth.uid());
  perform public.inv_audit('stock.adjust', jsonb_build_object('product', pr.name, 'from', v_old, 'to', p_new_qty,
          'reason', p_reason, 'branch', p_branch));
  return public.catalog_item(p_product, p_branch);
end $$;

-- Remove expired / damaged stock from one batch.
create or replace function public.write_off_batch(p_batch bigint, p_qty numeric, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.stock_batches; v_after numeric;
begin
  if not public.inv_is_admin() then raise exception 'Only a manager can write off stock'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'A reason is required'; end if;
  select * into b from public.stock_batches where id = p_batch and business_id = public.inv_business();
  if not found or not public.inv_can_branch(b.branch_id) then raise exception 'Batch not found'; end if;
  perform public.inv_lock_stock(b.branch_id, b.product_id);
  select * into b from public.stock_batches where id = p_batch for update;
  if p_qty is null or p_qty <= 0 or p_qty > b.quantity then raise exception 'Write-off must be between 0 and %', b.quantity; end if;
  update public.stock_batches set quantity = quantity - p_qty where id = p_batch;
  update public.branch_stock set quantity = quantity - p_qty where branch_id = b.branch_id and product_id = b.product_id
  returning quantity into v_after;
  insert into public.stock_movements(business_id, branch_id, product_id, batch_id, change, qty_after, kind, unit_cost, note, created_by)
  values (b.business_id, b.branch_id, b.product_id, b.id, -p_qty, v_after, 'write_off', b.unit_cost, trim(p_reason), auth.uid());
  perform public.inv_audit('stock.write_off', jsonb_build_object('batch', b.batch_no, 'qty', p_qty, 'reason', p_reason,
          'value', round(p_qty * b.unit_cost, 2)));
  return public.catalog_item(b.product_id, b.branch_id);
end $$;

-- Move stock between branches, keeping batch numbers, expiry and cost.
create or replace function public.transfer_stock(p_product bigint, p_from bigint, p_to bigint, p_qty numeric, p_note text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare pr public.products; v_taken jsonb; e jsonb; v_new bigint; v_after_from numeric; v_after_to numeric;
begin
  if not public.inv_is_admin() then raise exception 'Only a manager can transfer stock'; end if;
  if p_from = p_to then raise exception 'Choose two different branches'; end if;
  if not public.inv_can_branch(p_from) or not public.inv_can_branch(p_to) then raise exception 'Choose valid branches'; end if;
  if not exists (select 1 from public.branches where id = p_to and active) then raise exception 'The receiving branch is closed'; end if;
  select * into pr from public.products where id = p_product and business_id = public.inv_business() and active;
  if not found then raise exception 'Product not found'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be more than 0'; end if;
  if not pr.allow_decimal and p_qty <> trunc(p_qty) then raise exception 'Transfer % in whole %', pr.name, pr.base_unit; end if;

  -- lock both rows in a fixed order (no deadlocks)
  perform public.inv_lock_stock(least(p_from,p_to), p_product);
  perform public.inv_lock_stock(greatest(p_from,p_to), p_product);
  v_taken := public.inv_take_fefo(p_from, p_product, p_qty, false);
  if v_taken is null then raise exception 'Not enough usable stock of % at the sending branch', pr.name; end if;
  select quantity into v_after_from from public.branch_stock where branch_id = p_from and product_id = p_product;

  for e in select * from jsonb_array_elements(v_taken) loop
    insert into public.stock_batches(business_id, branch_id, product_id, batch_no, expiry_date, quantity, unit_cost, source)
    values (public.inv_business(), p_to, p_product, e->>'batch_no', (e->>'expiry_date')::date, (e->>'qty')::numeric,
            (e->>'unit_cost')::numeric, 'Transfer from branch ' || p_from)
    returning id into v_new;
    update public.branch_stock set quantity = quantity + (e->>'qty')::numeric
     where branch_id = p_to and product_id = p_product returning quantity into v_after_to;
    insert into public.stock_movements(business_id, branch_id, product_id, batch_id, change, qty_after, kind, unit_cost, note, created_by)
    values (public.inv_business(), p_from, p_product, (e->>'batch_id')::bigint, -(e->>'qty')::numeric, v_after_from,
            'transfer_out', (e->>'unit_cost')::numeric, nullif(trim(p_note),''), auth.uid()),
           (public.inv_business(), p_to, p_product, v_new, (e->>'qty')::numeric, v_after_to,
            'transfer_in', (e->>'unit_cost')::numeric, nullif(trim(p_note),''), auth.uid());
  end loop;
  perform public.inv_audit('stock.transfer', jsonb_build_object('product', pr.name, 'qty', p_qty, 'from', p_from, 'to', p_to));
  return public.catalog_item(p_product, p_from);
end $$;

-- ---------------------------------------------------------------------
-- 12. Sales
-- ---------------------------------------------------------------------
-- p: {client_id, branch_id, sale_type, payment_method, amount_paid, cash_tendered, payment_reference,
--     customer_name, debtor_name, debtor_phone, shop_name, prescription_ref, prescriber,
--     items: [{product_id, unit_id, qty, discount}]}
create or replace function public.create_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_biz    public.businesses;
  v_client uuid    := (p->>'client_id')::uuid;
  v_branch bigint  := public.inv_num(p->>'branch_id')::bigint;
  v_type   text    := coalesce(p->>'sale_type','Retail');
  v_method text    := coalesce(p->>'payment_method','Cash');
  v_paid   numeric := round(coalesce(public.inv_num(p->>'amount_paid'),0), 2);
  v_tender numeric := round(public.inv_num(p->>'cash_tendered'), 2);
  v_ref    text    := upper(nullif(trim(p->>'payment_reference'),''));
  v_debtor text    := nullif(trim(p->>'debtor_name'),'');
  v_shop   text    := nullif(trim(p->>'shop_name'),'');
  v_rx     text    := nullif(trim(p->>'prescription_ref'),'');
  v_sale   public.sales;
  v_item   jsonb;
  pr       public.products;
  un       public.product_units;
  v_qty numeric; v_base numeric; v_disc numeric; v_price numeric; v_gross numeric; v_line numeric;
  v_rate numeric; v_vat numeric; v_taken jsonb; v_cost numeric; v_line_id bigint; v_after numeric;
  v_subtotal numeric := 0; v_disc_tot numeric := 0; v_vat_tot numeric := 0;
  v_receipt text; v_pid bigint;
begin
  if not public.inv_is_staff() then raise exception 'Please log in again'; end if;
  if v_client is null then raise exception 'Missing sale id'; end if;
  select * into v_sale from public.sales where client_id = v_client;
  if found then return public.sale_json(v_sale.id); end if;           -- already recorded (retry / offline sync)

  if v_branch is null or not public.inv_can_branch(v_branch) then raise exception 'You cannot sell from this branch'; end if;
  if not exists (select 1 from public.branches where id = v_branch and active) then raise exception 'This branch is closed'; end if;
  if v_type   not in ('Retail','Wholesale')         then raise exception 'Invalid sale type'; end if;
  if v_method not in ('Cash','Mpesa','Card','Debt') then raise exception 'Invalid payment method'; end if;
  if v_type = 'Wholesale' and v_shop is null        then raise exception 'Enter the wholesale customer / shop name'; end if;
  if coalesce(jsonb_typeof(p->'items'),'') <> 'array' or jsonb_array_length(p->'items') = 0 then
    raise exception 'No products in the sale';
  end if;
  if (select count(*) <> count(distinct (e->>'product_id', e->>'unit_id')) from jsonb_array_elements(p->'items') e) then
    raise exception 'The same product and pack is listed twice — change its quantity instead';
  end if;

  select * into v_biz from public.businesses where id = public.inv_business();

  insert into public.sales(business_id, branch_id, receipt_no, client_id, sale_type, payment_method, customer_name,
                           debtor_name, debtor_phone, shop_name, prescription_ref, prescriber,
                           subtotal, discount_total, total, amount_paid, created_by)
  values (v_biz.id, v_branch, 'PENDING-' || v_client::text, v_client, v_type, v_method, nullif(trim(p->>'customer_name'),''),
          v_debtor, nullif(trim(p->>'debtor_phone'),''), v_shop, v_rx, nullif(trim(p->>'prescriber'),''),
          0, 0, 0, 0, auth.uid())
  returning * into v_sale;

  -- lock every product's stock row first, in id order (two tills can't oversell)
  for v_pid in select distinct (e->>'product_id')::bigint from jsonb_array_elements(p->'items') e order by 1 loop
    perform public.inv_lock_stock(v_branch, v_pid);
  end loop;

  for v_item in select e from jsonb_array_elements(p->'items') e
                order by (e->>'product_id')::bigint, (e->>'unit_id')::bigint
  loop
    select * into pr from public.products where id = (v_item->>'product_id')::bigint and business_id = v_biz.id and active;
    if not found then raise exception 'A product in this sale no longer exists'; end if;
    select * into un from public.product_units where id = (v_item->>'unit_id')::bigint and product_id = pr.id and active;
    if not found then raise exception 'The pack chosen for % no longer exists', pr.name; end if;
    if pr.prescription_only and v_rx is null then
      raise exception '% is prescription-only — enter the prescription number', pr.name;
    end if;

    v_qty  := round(public.inv_num(v_item->>'qty'), 3);
    v_disc := round(coalesce(public.inv_num(v_item->>'discount'),0), 2);
    if v_qty is null or v_qty <= 0 then raise exception 'Quantity for % must be above 0', pr.name; end if;
    v_base := round(v_qty * un.factor, 3);
    if not pr.allow_decimal and v_base <> trunc(v_base) then
      raise exception '% is sold in whole % only', pr.name, pr.base_unit;
    end if;

    v_price := case when v_type = 'Wholesale' then coalesce(un.wholesale_price, un.retail_price) else un.retail_price end;
    v_gross := round(v_qty * v_price, 2);
    if v_disc < 0       then raise exception 'Discount for % cannot be negative', pr.name; end if;
    if v_disc > v_gross then raise exception 'Discount for % is more than the line value', pr.name; end if;
    v_line := v_gross - v_disc;

    v_rate := case when not v_biz.vat_registered then 0
                   when pr.vat_category = 'standard' then v_biz.standard_vat_rate else 0 end;
    v_vat  := round(v_line * v_rate / (100 + v_rate), 2);          -- prices include VAT

    v_taken := public.inv_take_fefo(v_branch, pr.id, v_base, false);
    if v_taken is null then
      raise exception 'Not enough stock for %: only % % available%', pr.name,
        (select coalesce(sum(quantity),0) from public.stock_batches where branch_id = v_branch and product_id = pr.id
            and quantity > 0 and (expiry_date is null or expiry_date >= public.inv_today())),
        pr.base_unit,
        case when exists (select 1 from public.stock_batches where branch_id = v_branch and product_id = pr.id
                            and quantity > 0 and expiry_date < public.inv_today())
             then ' (expired stock cannot be sold)' else '' end;
    end if;
    v_cost := round((select sum((x->>'qty')::numeric * (x->>'unit_cost')::numeric) from jsonb_array_elements(v_taken) x), 2);

    insert into public.sale_lines(sale_id, business_id, product_id, product_name, unit_id, unit_name, factor, qty, base_qty,
                                  unit_price, discount, line_total, vat_category, vat_rate, vat_amount, unit_cost, cost_total)
    values (v_sale.id, v_biz.id, pr.id,
            pr.name,
            un.id, un.name, un.factor, v_qty, v_base, v_price, v_disc, v_line, pr.vat_category, v_rate, v_vat,
            round(v_cost / v_base, 4), v_cost)
    returning id into v_line_id;
    insert into public.sale_line_batches(sale_line_id, batch_id, qty, unit_cost)
    select v_line_id, (x->>'batch_id')::bigint, (x->>'qty')::numeric, (x->>'unit_cost')::numeric from jsonb_array_elements(v_taken) x;

    select quantity into v_after from public.branch_stock where branch_id = v_branch and product_id = pr.id;
    insert into public.stock_movements(business_id, branch_id, product_id, change, qty_after, kind, unit_cost, reference, created_by)
    values (v_biz.id, v_branch, pr.id, -v_base, v_after, 'sale', round(v_cost / v_base, 4), v_sale.receipt_no, auth.uid());

    v_subtotal := v_subtotal + v_gross;
    v_disc_tot := v_disc_tot + v_disc;
    v_vat_tot  := v_vat_tot + v_vat;
  end loop;

  -- payment rules
  if v_paid < 0 then raise exception 'Amount paid cannot be negative'; end if;
  if v_paid > v_subtotal - v_disc_tot then
    raise exception 'Amount paid (%) is more than the total (%)', v_paid, v_subtotal - v_disc_tot;
  end if;
  if v_paid < v_subtotal - v_disc_tot and v_debtor is null then raise exception 'Enter the debtor name for the unpaid balance'; end if;
  if v_method = 'Mpesa' and v_paid > 0 and (v_ref is null or v_ref !~ '^[A-Z0-9]{8,12}$') then
    raise exception 'Enter the M-Pesa transaction code from the confirmation message';
  end if;
  if v_method = 'Cash' and v_tender is not null and v_tender < v_paid then raise exception 'Cash received is less than the amount paid'; end if;

  -- receipt number: per business, no gaps from rejected sales
  update public.businesses set next_receipt_no = next_receipt_no + 1 where id = v_biz.id
  returning 'RCPT-' || to_char(now() at time zone 'Africa/Nairobi', 'YYMMDD') || '-' || lpad((next_receipt_no - 1)::text, 5, '0')
  into v_receipt;
  update public.stock_movements set reference = v_receipt where reference = v_sale.receipt_no and business_id = v_biz.id;

  update public.sales set
    receipt_no = v_receipt, subtotal = v_subtotal, discount_total = v_disc_tot, total = v_subtotal - v_disc_tot,
    vat_total = v_vat_tot, amount_paid = v_paid,
    cash_tendered = case when v_method = 'Cash' then coalesce(v_tender, v_paid) end,
    change_given  = case when v_method = 'Cash' then coalesce(v_tender, v_paid) - v_paid end
  where id = v_sale.id;

  if v_paid > 0 then
    insert into public.sale_payments(business_id, sale_id, batch_id, amount, method, reference, received_by)
    values (v_biz.id, v_sale.id, v_client, v_paid, case when v_method = 'Debt' then 'Cash' else v_method end, v_ref, auth.uid());
  end if;

  perform public.inv_audit('sale.create', jsonb_build_object('receipt', v_receipt, 'total', v_subtotal - v_disc_tot));
  return public.sale_json(v_sale.id);
end $$;

create or replace function public.sale_json(p_sale bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(s) || jsonb_build_object(
    'branch_name', (select name from public.branches where id = s.branch_id),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
                'product_id', i.product_id, 'product_name', i.product_name, 'unit_name', i.unit_name, 'qty', i.qty,
                'unit_price', i.unit_price, 'discount', i.discount, 'line_total', i.line_total,
                'vat_category', i.vat_category, 'vat_rate', i.vat_rate, 'vat_amount', i.vat_amount,
                'unit_cost', case when public.inv_is_admin() then i.unit_cost end,
                'cost_total', case when public.inv_is_admin() then i.cost_total end,
                'batches', (select jsonb_agg(jsonb_build_object('batch_no', b.batch_no, 'expiry_date', b.expiry_date, 'qty', x.qty))
                              from public.sale_line_batches x join public.stock_batches b on b.id = x.batch_id
                             where x.sale_line_id = i.id and b.batch_no is not null and b.batch_no <> 'ADJ')
              ) order by i.id) from public.sale_lines i where i.sale_id = s.id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object(
                'amount', pm.amount, 'method', pm.method, 'reference', pm.reference, 'paid_at', pm.paid_at)
                order by pm.paid_at) from public.sale_payments pm where pm.sale_id = s.id), '[]'::jsonb))
  from public.sales s
  where s.id = p_sale and s.business_id = public.inv_business() and public.inv_can_branch(s.branch_id)
$$;

create or replace function public.record_payment(
  p_sale bigint, p_amount numeric, p_method text, p_reference text, p_batch uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.sales; v_amt numeric := round(p_amount, 2); v_ref text := upper(nullif(trim(p_reference),''));
begin
  if not public.inv_is_staff() then raise exception 'Please log in again'; end if;
  if p_batch is null then raise exception 'Missing payment id'; end if;
  if exists (select 1 from public.sale_payments where batch_id = p_batch) then return public.sale_json(p_sale); end if;
  select * into s from public.sales where id = p_sale and business_id = public.inv_business() for update;
  if not found or not public.inv_can_branch(s.branch_id) then raise exception 'Sale not found'; end if;
  if s.voided then raise exception 'This sale was voided'; end if;
  if v_amt is null or v_amt <= 0 then raise exception 'Enter an amount above 0'; end if;
  if v_amt > s.balance then raise exception 'Payment (%) is more than the balance (%)', v_amt, s.balance; end if;
  if p_method not in ('Cash','Mpesa','Card') then raise exception 'Invalid payment method'; end if;
  if p_method = 'Mpesa' and (v_ref is null or v_ref !~ '^[A-Z0-9]{8,12}$') then raise exception 'Enter the M-Pesa transaction code'; end if;
  insert into public.sale_payments(business_id, sale_id, batch_id, amount, method, reference, received_by)
  values (s.business_id, p_sale, p_batch, v_amt, p_method, v_ref, auth.uid());
  update public.sales set amount_paid = amount_paid + v_amt where id = p_sale;
  perform public.inv_audit('payment.create', jsonb_build_object('receipt', s.receipt_no, 'amount', v_amt, 'method', p_method));
  return public.sale_json(p_sale);
end $$;

create or replace function public.record_debtor_payment(
  p_debtor text, p_amount numeric, p_method text, p_reference text, p_batch uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_left numeric := round(p_amount, 2); v_owed numeric; v_ref text := upper(nullif(trim(p_reference),''));
        v_pay numeric; s record; v_done jsonb := '[]'::jsonb; v_biz bigint := public.inv_business();
begin
  if not public.inv_is_staff() then raise exception 'Please log in again'; end if;
  if p_batch is null then raise exception 'Missing payment id'; end if;
  if exists (select 1 from public.sale_payments where batch_id = p_batch) then return jsonb_build_object('already_recorded', true); end if;
  if v_left is null or v_left <= 0 then raise exception 'Enter an amount above 0'; end if;
  if p_method not in ('Cash','Mpesa','Card') then raise exception 'Invalid payment method'; end if;
  if p_method = 'Mpesa' and (v_ref is null or v_ref !~ '^[A-Z0-9]{8,12}$') then raise exception 'Enter the M-Pesa transaction code'; end if;

  select coalesce(sum(balance),0) into v_owed from public.sales
   where business_id = v_biz and not voided and balance > 0 and public.inv_can_branch(branch_id)
     and lower(trim(debtor_name)) = lower(trim(p_debtor));
  if v_owed = 0 then raise exception 'No outstanding balance for %', p_debtor; end if;
  if v_left > v_owed then raise exception 'Payment (%) is more than what % owes (%)', v_left, p_debtor, v_owed; end if;

  for s in select id, receipt_no, balance from public.sales
            where business_id = v_biz and not voided and balance > 0 and public.inv_can_branch(branch_id)
              and lower(trim(debtor_name)) = lower(trim(p_debtor))
            order by created_at, id for update
  loop
    exit when v_left <= 0;
    v_pay := least(v_left, s.balance);
    insert into public.sale_payments(business_id, sale_id, batch_id, amount, method, reference, received_by)
    values (v_biz, s.id, p_batch, v_pay, p_method, v_ref, auth.uid());
    update public.sales set amount_paid = amount_paid + v_pay where id = s.id;
    v_left := v_left - v_pay;
    v_done := v_done || jsonb_build_object('receipt_no', s.receipt_no, 'amount', v_pay);
  end loop;
  perform public.inv_audit('payment.debtor', jsonb_build_object('debtor', p_debtor, 'amount', p_amount, 'allocations', v_done));
  return jsonb_build_object('allocations', v_done, 'remaining_debt', v_owed - round(p_amount,2));
end $$;

-- Void: the exact batches sold go back into stock.
create or replace function public.void_sale(p_sale bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.sales; l record; x record; v_after numeric;
begin
  if not public.inv_is_admin() then raise exception 'Only a manager can void a sale'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'A reason is required'; end if;
  select * into s from public.sales where id = p_sale and business_id = public.inv_business() for update;
  if not found or not public.inv_can_branch(s.branch_id) then raise exception 'Sale not found'; end if;
  if s.voided then raise exception 'Sale is already voided'; end if;

  for l in select * from public.sale_lines where sale_id = p_sale and product_id is not null order by product_id loop
    perform public.inv_lock_stock(s.branch_id, l.product_id);
    if exists (select 1 from public.sale_line_batches where sale_line_id = l.id) then
      for x in select * from public.sale_line_batches where sale_line_id = l.id loop
        update public.stock_batches set quantity = quantity + x.qty where id = x.batch_id;
      end loop;
    else
      -- sold before batches existed (v1): return as a new batch
      insert into public.stock_batches(business_id, branch_id, product_id, batch_no, quantity, unit_cost, source)
      values (s.business_id, s.branch_id, l.product_id, 'VOID', coalesce(l.base_qty, l.qty), coalesce(l.unit_cost,0), 'Void ' || s.receipt_no);
    end if;
    update public.branch_stock set quantity = quantity + coalesce(l.base_qty, l.qty)
     where branch_id = s.branch_id and product_id = l.product_id returning quantity into v_after;
    insert into public.stock_movements(business_id, branch_id, product_id, change, qty_after, kind, unit_cost, reference, note, created_by)
    values (s.business_id, s.branch_id, l.product_id, coalesce(l.base_qty, l.qty), v_after, 'void', l.unit_cost, s.receipt_no, trim(p_reason), auth.uid());
  end loop;
  update public.sales set voided = true, void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid() where id = p_sale;
  perform public.inv_audit('sale.void', jsonb_build_object('receipt', s.receipt_no, 'reason', p_reason, 'total', s.total));
  return public.sale_json(p_sale);
end $$;

-- ---------------------------------------------------------------------
-- 13. Permissions for functions
-- ---------------------------------------------------------------------
revoke execute on function
  public.inv_business(), public.inv_is_owner(), public.inv_branch(), public.inv_can_branch(bigint), public.inv_today(),
  public.inv_lock_stock(bigint, bigint), public.inv_take_fefo(bigint, bigint, numeric, boolean),
  public.register_business(jsonb), public.save_business(jsonb), public.save_branch(jsonb),
  public.platform_businesses(), public.platform_set_status(bigint, text), public.platform_open_business(bigint),
  public.admin_set_user(uuid, text, boolean, text, bigint), public.save_product(jsonb), public.catalog_item(bigint, bigint),
  public.get_catalog(bigint), public.receive_stock(jsonb), public.adjust_stock(bigint, bigint, numeric, text),
  public.write_off_batch(bigint, numeric, text), public.transfer_stock(bigint, bigint, bigint, numeric, text)
from public, anon;
grant execute on function
  public.inv_business(), public.inv_is_owner(), public.inv_branch(), public.inv_can_branch(bigint), public.inv_today(),
  public.register_business(jsonb), public.save_business(jsonb), public.save_branch(jsonb),
  public.platform_businesses(), public.platform_set_status(bigint, text), public.platform_open_business(bigint),
  public.admin_set_user(uuid, text, boolean, text, bigint), public.save_product(jsonb), public.catalog_item(bigint, bigint),
  public.get_catalog(bigint), public.receive_stock(jsonb), public.adjust_stock(bigint, bigint, numeric, text),
  public.write_off_batch(bigint, numeric, text), public.transfer_stock(bigint, bigint, bigint, numeric, text),
  public.create_sale(jsonb), public.sale_json(bigint), public.record_payment(bigint, numeric, text, text, uuid),
  public.record_debtor_payment(text, numeric, text, text, uuid), public.void_sale(bigint, text), public.archive_product(bigint)
to authenticated;
-- internal helpers: only callable from inside the functions above
revoke execute on function public.inv_lock_stock(bigint, bigint), public.inv_take_fefo(bigint, bigint, numeric, boolean) from authenticated;
