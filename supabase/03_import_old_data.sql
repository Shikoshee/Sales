-- =====================================================================
--  INVENTRA — bring the old data across (run AFTER 01_setup.sql)
--
--  * Products: copied from legacy_products. Their quantities are the
--    old Supabase figures, which never went down when items were sold,
--    so do a STOCK TAKE afterwards (Stock page → "Adjust" on each item).
--  * Sales: copied from legacy_sales, one receipt per old receipt number,
--    duplicate rows removed and the old "Debt Clearance" rows left out
--    (their money is already inside the original receipt's amount paid).
--    Lines that the old sync lost can't be recovered.
--  * Old imported payments are dated on the sale date (the old system
--    didn't keep separate payment dates), so "cash collected per day"
--    for old dates is approximate. New sales are exact.
--
--  Safe to re-run: products/receipts already imported are skipped.
-- =====================================================================

-- Stop if the multi-business upgrade (04) has already been installed:
-- running this file again would put the old single-shop functions back.
do $$ begin
  if to_regclass('public.businesses') is not null then
    raise exception 'Inventra is already upgraded to multi-business (04_multi_business.sql). Do not run this file again.';
  end if;
end $$;

-- Reads a value from an old row whatever the column's spelling
-- (productName / productname / product_name all match).
create or replace function pg_temp.col(j jsonb, k text) returns text language sql immutable as $$
  select value from jsonb_each_text(j)
  where lower(replace(key,'_','')) = lower(replace(k,'_','')) limit 1
$$;

-- ---------- Products ----------
do $$
declare j jsonb; r public.products;
begin
  if to_regclass('public.legacy_products') is null then
    raise notice 'No legacy_products table — nothing to import'; return;
  end if;

  for j in select to_jsonb(l) from public.legacy_products l loop
    continue when coalesce(trim(pg_temp.col(j,'productName')),'') = '';
    insert into public.products(name, buying_price, wholesale_price, retail_price, weight, weight_unit,
                                company, category, details, quantity, expiry_date)
    values (trim(pg_temp.col(j,'productName')),
            greatest(round(coalesce(public.inv_num(pg_temp.col(j,'buyingPrice')),0),2),0),
            round(public.inv_num(pg_temp.col(j,'wholesalePrice')),2),
            greatest(round(coalesce(public.inv_num(pg_temp.col(j,'retailPrice')),0),2),0),
            public.inv_num(pg_temp.col(j,'weight')),
            nullif(pg_temp.col(j,'weightUnit'),''),
            nullif(trim(pg_temp.col(j,'company')),''), nullif(trim(pg_temp.col(j,'category')),''), nullif(trim(pg_temp.col(j,'details')),''),
            greatest(coalesce(trunc(public.inv_num(pg_temp.col(j,'quantity'))),0),0)::int,
            case when pg_temp.col(j,'expiryDate') ~ '^\d{4}-\d{2}-\d{2}' then left(pg_temp.col(j,'expiryDate'),10)::date end)
    on conflict do nothing
    returning * into r;

    if r.id is not null and r.quantity > 0 then
      insert into public.stock_movements(product_id, change, qty_after, kind, unit_cost, note)
      values (r.id, r.quantity, r.quantity, 'import', r.buying_price, 'Imported from old system — verify with a stock take');
    end if;
    r := null;
  end loop;
end $$;

-- ---------- Sales ----------
do $$
declare
  rc      record;
  v_sale  bigint;
  v_total numeric;
  v_paid  numeric;
begin
  if to_regclass('public.legacy_sales') is null then
    raise notice 'No legacy_sales table — nothing to import'; return;
  end if;

  create temp table _old_lines on commit drop as
  select distinct on (pg_temp.col(j,'receiptNo'), pg_temp.col(j,'product'), pg_temp.col(j,'qty'), pg_temp.col(j,'total'), pg_temp.col(j,'date'))
         pg_temp.col(j,'receiptNo')                                  as receipt_no,
         trim(coalesce(pg_temp.col(j,'product'),'(unknown)'))        as product_name,
         greatest(round(coalesce(public.inv_num(pg_temp.col(j,'qty')),0)),0)::int as qty,
         greatest(round(coalesce(public.inv_num(pg_temp.col(j,'price')),0),2),0) as unit_price,
         greatest(round(coalesce(public.inv_num(pg_temp.col(j,'discount')),0),2),0) as discount,
         greatest(round(coalesce(public.inv_num(pg_temp.col(j,'total')),0),2),0)    as line_total,
         greatest(round(coalesce(public.inv_num(pg_temp.col(j,'amountPaid')),0),2),0) as paid,
         nullif(trim(pg_temp.col(j,'customer')),'')                  as customer,
         nullif(trim(pg_temp.col(j,'debtor')),'')                    as debtor,
         pg_temp.col(j,'saleType')                                   as sale_type,
         nullif(trim(pg_temp.col(j,'shopName')),'')                  as shop,
         pg_temp.col(j,'payment')                                    as payment,
         case when pg_temp.col(j,'date') ~ '^\d{4}-\d{2}-\d{2}' then (pg_temp.col(j,'date'))::timestamptz end as sold_at
  from (select to_jsonb(l) j from public.legacy_sales l) x
  where coalesce(pg_temp.col(j,'payment'),'') <> 'Debt Clearance'
    and coalesce(pg_temp.col(j,'receiptNo'),'') <> ''
    and coalesce(public.inv_num(pg_temp.col(j,'qty')),0) > 0;

  for rc in
    select receipt_no,
           min(sold_at) as sold_at,
           (array_agg(sale_type order by sold_at))[1] as sale_type,
           (array_agg(payment   order by sold_at))[1] as payment,
           max(customer) as customer, max(debtor) as debtor, max(shop) as shop,
           sum(line_total) as total, sum(unit_price*qty) as subtotal, sum(discount) as disc, sum(paid) as paid
    from _old_lines group by receipt_no
  loop
    continue when exists (select 1 from public.sales where receipt_no = rc.receipt_no);
    v_total := rc.total;
    v_paid  := least(rc.paid, v_total);

    insert into public.sales(receipt_no, client_id, sale_type, payment_method, customer_name, debtor_name,
                             shop_name, subtotal, discount_total, total, amount_paid, imported, created_at)
    values (rc.receipt_no, gen_random_uuid(),
            case when rc.sale_type in ('Retail','Wholesale') then rc.sale_type else 'Retail' end,
            case when rc.payment in ('Cash','Mpesa','Card','Debt') then rc.payment else 'Cash' end,
            rc.customer, rc.debtor, rc.shop,
            v_total + rc.disc, rc.disc, v_total, v_paid, true, coalesce(rc.sold_at, now()))
    returning id into v_sale;

    insert into public.sale_lines(sale_id, product_id, product_name, qty, unit_price, discount, line_total, unit_cost)
    select v_sale,
           (select p.id from public.products p where p.active and lower(p.name) = lower(o.product_name) order by p.id limit 1),
           o.product_name, o.qty, o.unit_price, o.discount, o.line_total,
           (select p.buying_price from public.products p where p.active and lower(p.name) = lower(o.product_name) order by p.id limit 1)
    from _old_lines o where o.receipt_no = rc.receipt_no;

    if v_paid > 0 then
      insert into public.sale_payments(sale_id, amount, method, reference, paid_at)
      values (v_sale, v_paid, 'Imported', 'Old system', coalesce(rc.sold_at, now()));
    end if;
  end loop;
end $$;

-- Quick check
select (select count(*) from public.products where active) as products,
       (select count(*) from public.sales where imported)   as imported_receipts,
       (select coalesce(sum(balance),0) from public.sales where not voided) as outstanding_debt;
