-- =====================================================================
-- Inventra 07: live updates
-- Lets open pages update by themselves when someone else changes products,
-- stock, sales, staff or settings (Supabase Realtime).
-- Safe to run more than once. Row Level Security still decides who
-- receives what: a business only ever hears about its own changes.
-- =====================================================================
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    execute 'create publication supabase_realtime';
  end if;
  foreach t in array array['products','product_units','branch_stock','stock_batches','sales','sale_payments',
                           'staff_profiles','branches','businesses']
  loop
    if to_regclass('public.' || t) is not null
       and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
  -- M-Pesa accounts hold secret keys: never send them over live updates
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'mpesa_accounts') then
    execute 'alter publication supabase_realtime drop table public.mpesa_accounts';
  end if;
end $$;

select tablename as "live updates on" from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' order by 1;
