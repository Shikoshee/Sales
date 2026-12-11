-- =====================================================================
-- Inventra 08: add many products at once (from an Excel or CSV file)
--
-- The app reads the file on the user's device and sends the rows here in
-- batches of up to 100. Each row goes through the same checks as adding a
-- product by hand (save_product) and, when a quantity is given, as adding
-- stock (receive_stock). A bad row never stops the others: each row is
-- saved or refused on its own, and the reason is sent back.
-- Safe to run more than once.
-- =====================================================================

create or replace function public.import_products(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_biz    bigint := public.inv_business();
  v_branch bigint := public.inv_num(p->>'branch_id')::bigint;
  v_mode   text   := coalesce(p->>'mode', 'skip');          -- skip | update   (what to do with products that already exist)
  r        jsonb;
  pk       jsonb;
  v_out    jsonb := '[]'::jsonb;
  v_id     bigint;
  v_item   jsonb;
  v_pay    jsonb;
  v_units  jsonb;
  v_base   jsonb;
  v_name   text;
  v_unit   text;
  v_other  text;
  v_qty    numeric;
  v_i      int;
  v_found  boolean;
  v_added int := 0; v_updated int := 0; v_skipped int := 0; v_failed int := 0;
begin
  if not public.inv_is_admin() then raise exception 'Only a manager can add products'; end if;
  if jsonb_typeof(p->'rows') <> 'array' then raise exception 'No rows to import'; end if;
  if jsonb_array_length(p->'rows') > 100 then raise exception 'Send at most 100 rows at a time'; end if;
  if v_mode not in ('skip', 'update') then raise exception 'Invalid import mode'; end if;
  if exists (select 1 from jsonb_array_elements(p->'rows') e where public.inv_num(e->>'qty') > 0)
     and not public.inv_can_branch(v_branch) then
    raise exception 'Choose a valid branch for the stock';
  end if;

  for r in select e from jsonb_array_elements(p->'rows') e loop
    begin                                                         -- each row on its own
      v_name := trim(coalesce(r->>'name', ''));
      v_unit := lower(coalesce(nullif(trim(r->>'base_unit'), ''), 'pcs'));
      v_qty  := public.inv_num(r->>'qty');
      if v_name = '' then raise exception 'Product name is missing'; end if;

      -- does it exist already? product code first, then barcode, then name (+ size)
      v_id := null;
      if nullif(trim(r->>'sku'), '') is not null then
        select id into v_id from public.products where business_id = v_biz and active and lower(sku) = lower(trim(r->>'sku'));
      end if;
      if v_id is null and nullif(trim(r->>'barcode'), '') is not null then
        select u.product_id into v_id from public.product_units u join public.products pr on pr.id = u.product_id and pr.active
         where u.business_id = v_biz and u.active and u.barcode = trim(r->>'barcode') limit 1;
      end if;
      -- a code or barcode that belongs to a product with another name is a mistake, not the same product
      if v_id is not null then
        select name into v_other from public.products where id = v_id;
        if lower(trim(v_other)) <> lower(v_name) then
          raise exception 'Code or barcode already used by "%"', v_other;
        end if;
      end if;
      if v_id is null then
        select id into v_id from public.products where business_id = v_biz and active and lower(trim(name)) = lower(v_name)
           and coalesce(weight, 0) = coalesce(public.inv_num(r->>'weight'), 0)
           and coalesce(weight_unit, '') = coalesce(nullif(r->>'weight_unit', ''), '')
         limit 1;
      end if;

      if v_id is not null and v_mode = 'skip' then
        v_skipped := v_skipped + 1;
        v_out := v_out || jsonb_build_object('row', r->'row', 'status', 'skipped', 'id', v_id, 'message', 'Already exists');
        continue;
      end if;

      if v_id is null then
        -- a new product
        v_units := jsonb_build_array(jsonb_build_object('is_base', true, 'name', v_unit,
                     'retail_price', r->>'price', 'wholesale_price', nullif(r->>'wholesale_price', ''),
                     'barcode', coalesce(r->>'barcode', '')));
        for pk in select e from jsonb_array_elements(coalesce(r->'packs', '[]'::jsonb)) e loop
          v_units := v_units || jsonb_build_object('is_base', false, 'name', trim(pk->>'name'), 'factor', pk->>'factor',
                                                   'retail_price', pk->>'price', 'wholesale_price', nullif(pk->>'wholesale_price', ''),
                                                   'barcode', coalesce(pk->>'barcode', ''));
        end loop;
        v_pay := jsonb_build_object(
          'name', v_name, 'sku', coalesce(r->>'sku', ''), 'category', coalesce(r->>'category', ''),
          'company', coalesce(r->>'company', ''), 'details', coalesce(r->>'details', ''),
          'weight', r->>'weight', 'weight_unit', coalesce(r->>'weight_unit', ''), 'base_unit', v_unit,
          'reorder_level', coalesce(nullif(r->>'reorder_level', ''), '0'),
          'vat_category', coalesce(nullif(r->>'vat_category', ''),
                                   (select case when vat_registered then 'standard' else 'exempt' end from public.businesses where id = v_biz)),
          'allow_decimal', coalesce((r->>'allow_decimal')::boolean, v_unit in ('kg','g','litre','ml','metre')),
          'track_expiry', coalesce((r->>'track_expiry')::boolean, nullif(r->>'expiry_date', '') is not null),
          'prescription_only', coalesce((r->>'prescription_only')::boolean, false),
          'units', v_units);
      else
        -- an existing product: change only what the file gives
        v_item := public.catalog_item(v_id, null);
        v_units := v_item->'units';
        for v_i in 0 .. jsonb_array_length(v_units) - 1 loop
          if (v_units->v_i->>'is_base')::boolean then
            v_base := v_units->v_i;
            if nullif(r->>'price', '') is not null then v_base := v_base || jsonb_build_object('retail_price', r->>'price'); end if;
            if nullif(r->>'wholesale_price', '') is not null then v_base := v_base || jsonb_build_object('wholesale_price', r->>'wholesale_price'); end if;
            if nullif(r->>'barcode', '') is not null then v_base := v_base || jsonb_build_object('barcode', r->>'barcode'); end if;
            v_units := jsonb_set(v_units, array[v_i::text], v_base);
          end if;
        end loop;
        for pk in select e from jsonb_array_elements(coalesce(r->'packs', '[]'::jsonb)) e loop
          v_found := false;
          for v_i in 0 .. jsonb_array_length(v_units) - 1 loop
            if not (v_units->v_i->>'is_base')::boolean and lower(trim(v_units->v_i->>'name')) = lower(trim(pk->>'name')) then
              v_units := jsonb_set(v_units, array[v_i::text], (v_units->v_i) || jsonb_strip_nulls(jsonb_build_object(
                           'factor', nullif(pk->>'factor', ''), 'retail_price', nullif(pk->>'price', ''),
                           'wholesale_price', nullif(pk->>'wholesale_price', ''), 'barcode', nullif(pk->>'barcode', ''))));
              v_found := true;
            end if;
          end loop;
          if not v_found then
            v_units := v_units || jsonb_build_object('is_base', false, 'name', trim(pk->>'name'), 'factor', pk->>'factor',
                                                     'retail_price', pk->>'price', 'wholesale_price', nullif(pk->>'wholesale_price', ''),
                                                     'barcode', coalesce(pk->>'barcode', ''));
          end if;
        end loop;
        v_pay := (v_item - 'units' - 'quantity' - 'sellable' - 'expired_qty' - 'next_expiry' - 'avg_cost' - 'last_cost')
                 || jsonb_strip_nulls(jsonb_build_object(
                      'category', nullif(r->>'category', ''), 'company', nullif(r->>'company', ''), 'sku', nullif(r->>'sku', ''),
                      'reorder_level', nullif(r->>'reorder_level', ''), 'vat_category', nullif(r->>'vat_category', ''),
                      'prescription_only', (r->>'prescription_only')::boolean))
                 || jsonb_build_object('id', v_id, 'units', v_units,
                      'track_expiry', coalesce((v_item->>'track_expiry')::boolean, false) or nullif(r->>'expiry_date', '') is not null);
      end if;

      v_item := public.save_product(v_pay);

      -- opening stock (counted in the unit it is sold in)
      if coalesce(v_qty, 0) > 0 then
        if nullif(r->>'cost', '') is null then raise exception 'Buying price is missing'; end if;
        perform public.receive_stock(jsonb_build_object(
          'branch_id', v_branch, 'product_id', v_item->'id',
          'unit_id', (select u->'id' from jsonb_array_elements(v_item->'units') u where (u->>'is_base')::boolean),
          'qty', v_qty, 'unit_cost', r->>'cost', 'expiry_date', coalesce(r->>'expiry_date', ''),
          'batch_no', coalesce(r->>'batch_no', ''), 'note', 'Imported from file'));
      end if;

      if v_id is null then v_added := v_added + 1; else v_updated := v_updated + 1; end if;
      v_out := v_out || jsonb_build_object('row', r->'row', 'status', case when v_id is null then 'added' else 'updated' end,
                                           'id', v_item->'id');
    exception when others then
      v_failed := v_failed + 1;
      v_out := v_out || jsonb_build_object('row', r->'row', 'status', 'error', 'message', sqlerrm);
    end;
  end loop;

  perform public.inv_audit('product.import', jsonb_build_object('added', v_added, 'updated', v_updated,
                           'skipped', v_skipped, 'failed', v_failed, 'branch', v_branch));
  return v_out;
end $$;

revoke all on function public.import_products(jsonb) from public, anon;
grant execute on function public.import_products(jsonb) to authenticated;
