-- The browser functions retain the caller's existing inventory table policies.
-- Historical copies are accessible only to the database owner.
create schema inventory_zs_private;
revoke all on schema inventory_zs_private from public, anon, authenticated, service_role;

alter table public.inventory_pr_cloud add column zippy_revision uuid;

update public.inventory_pr_cloud
set zippy_revision = pg_catalog.gen_random_uuid()
where pg_catalog.regexp_replace(sync_key, '_FULL_AUDIT$', '') in (
  'ZIPPY_SHELL_WAREHOUSE_AUDIT',
  'ZIPPY_SHELL_WAREHOUSE_PRODUCT_IN',
  'ZIPPY_SHELL_WAREHOUSE_PRODUCT_OUT'
);

create table inventory_zs_private.backup_history (
  sync_key text not null,
  revision uuid not null,
  payload jsonb not null,
  updated_at timestamptz not null,
  updated_by text,
  archived_at timestamptz not null default pg_catalog.transaction_timestamp(),
  primary key (sync_key, revision)
);
alter table inventory_zs_private.backup_history enable row level security;
revoke all on inventory_zs_private.backup_history from public, anon, authenticated, service_role;

create function inventory_zs_private.archive_backup_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  tracked_keys constant text[] := array[
    'ZIPPY_SHELL_WAREHOUSE_AUDIT',
    'ZIPPY_SHELL_WAREHOUSE_PRODUCT_IN',
    'ZIPPY_SHELL_WAREHOUSE_PRODUCT_OUT'
  ];
  tracked_previous boolean := false;
begin
  if tg_op <> 'INSERT' then
    tracked_previous := pg_catalog.regexp_replace(old.sync_key, '_FULL_AUDIT$', '') = any(tracked_keys);
    if tracked_previous then
      insert into inventory_zs_private.backup_history (sync_key, revision, payload, updated_at, updated_by)
      values (old.sync_key, old.zippy_revision, old.payload, old.updated_at, old.updated_by);
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  if pg_catalog.regexp_replace(new.sync_key, '_FULL_AUDIT$', '') = any(tracked_keys) then
    new.zippy_revision := pg_catalog.gen_random_uuid();
  elsif tracked_previous then
    new.zippy_revision := null;
  end if;
  return new;
end;
$$;
revoke all on function inventory_zs_private.archive_backup_change() from public, anon, authenticated, service_role;

create trigger zippy_inventory_backup_history
before insert or update or delete on public.inventory_pr_cloud
for each row execute function inventory_zs_private.archive_backup_change();

create function public.read_zippy_inventory_audit(p_sync_key text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  result jsonb;
begin
  if p_sync_key is null or p_sync_key not in (
    'ZIPPY_SHELL_WAREHOUSE_AUDIT',
    'ZIPPY_SHELL_WAREHOUSE_PRODUCT_IN',
    'ZIPPY_SHELL_WAREHOUSE_PRODUCT_OUT'
  ) then
    raise sqlstate '22023' using message = 'Unknown Zippy Shell audit';
  end if;

  select pg_catalog.jsonb_build_object(
    'rows', coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(saved) order by saved.sync_key), '[]'::jsonb),
    'revision', pg_catalog.jsonb_build_object(
      'monthly', max(saved.zippy_revision::text) filter (where saved.sync_key = p_sync_key),
      'full', max(saved.zippy_revision::text) filter (where saved.sync_key = p_sync_key || '_FULL_AUDIT')
    )
  ) into result
  from (
    select sync_key, payload, updated_at, updated_by, zippy_revision
    from public.inventory_pr_cloud
    where sync_key in (p_sync_key, p_sync_key || '_FULL_AUDIT')
  ) as saved;

  return result;
end;
$$;
revoke all on function public.read_zippy_inventory_audit(text) from public, anon, authenticated, service_role;
grant execute on function public.read_zippy_inventory_audit(text) to anon, authenticated, service_role;

create function public.save_zippy_inventory_audit(p_sync_key text, p_expected_revision jsonb, p_records jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  existing_revision jsonb;
  saved_revision jsonb;
  saved_at timestamptz;
begin
  if p_sync_key is null or p_sync_key not in (
    'ZIPPY_SHELL_WAREHOUSE_AUDIT',
    'ZIPPY_SHELL_WAREHOUSE_PRODUCT_IN',
    'ZIPPY_SHELL_WAREHOUSE_PRODUCT_OUT'
  ) then
    raise sqlstate '22023' using message = 'Unknown Zippy Shell audit';
  end if;

  if pg_catalog.jsonb_typeof(p_expected_revision) is distinct from 'object'
    or not (p_expected_revision ?& array['monthly', 'full'])
    or pg_catalog.jsonb_typeof(p_expected_revision -> 'monthly') not in ('string', 'null')
    or pg_catalog.jsonb_typeof(p_expected_revision -> 'full') not in ('string', 'null') then
    raise sqlstate '22023' using message = 'Both cloud revisions are required';
  end if;

  if pg_catalog.jsonb_typeof(p_records) is distinct from 'array' then
    raise sqlstate '22023' using message = 'Expected an array of inventory records';
  end if;

  if pg_catalog.jsonb_array_length(p_records) not between 1 and 2 or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_records) as incoming(item)
    where item ->> 'sync_key' is null
       or item ->> 'sync_key' not in (p_sync_key, p_sync_key || '_FULL_AUDIT')
       or pg_catalog.jsonb_typeof(item -> 'payload') is distinct from 'object'
  ) or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_records) as incoming(item)
    group by item ->> 'sync_key' having count(*) > 1
  ) then
    raise sqlstate '22023' using message = 'Backup records must belong to the selected audit and have unique keys';
  end if;

  -- This covers inserts into an empty audit and existing clients writing the same table.
  lock table public.inventory_pr_cloud in share row exclusive mode;

  select pg_catalog.jsonb_build_object(
    'monthly', max(zippy_revision::text) filter (where sync_key = p_sync_key),
    'full', max(zippy_revision::text) filter (where sync_key = p_sync_key || '_FULL_AUDIT')
  ) into existing_revision
  from public.inventory_pr_cloud
  where sync_key in (p_sync_key, p_sync_key || '_FULL_AUDIT');

  if existing_revision is distinct from p_expected_revision then
    raise sqlstate 'PT409' using message = 'The cloud audit has a newer revision';
  end if;

  saved_at := pg_catalog.clock_timestamp();
  insert into public.inventory_pr_cloud (sync_key, payload, updated_at, updated_by)
  select item ->> 'sync_key', item -> 'payload', saved_at, item ->> 'updated_by'
  from pg_catalog.jsonb_array_elements(p_records) as incoming(item)
  on conflict (sync_key) do update set
    payload = excluded.payload,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by;

  select pg_catalog.jsonb_build_object(
    'monthly', max(zippy_revision::text) filter (where sync_key = p_sync_key),
    'full', max(zippy_revision::text) filter (where sync_key = p_sync_key || '_FULL_AUDIT')
  ) into saved_revision
  from public.inventory_pr_cloud
  where sync_key in (p_sync_key, p_sync_key || '_FULL_AUDIT');

  return pg_catalog.jsonb_build_object('revision', saved_revision, 'saved_at', saved_at);
end;
$$;
revoke all on function public.save_zippy_inventory_audit(text, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_zippy_inventory_audit(text, jsonb, jsonb) to anon, authenticated, service_role;

-- The database owner may restore one or both archived rows. Null leaves that row unchanged.
-- Pass the current revision from read_zippy_inventory_audit to detect concurrent changes.
create function inventory_zs_private.restore_zippy_inventory_audit(
  p_sync_key text,
  p_expected_revision jsonb,
  p_restore_revision jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  requested_monthly uuid;
  requested_full uuid;
  records jsonb;
  record_count integer;
begin
  if pg_catalog.jsonb_typeof(p_restore_revision) is distinct from 'object' then
    raise sqlstate '22023' using message = 'Select monthly or full backup revisions to restore';
  end if;

  requested_monthly := (p_restore_revision ->> 'monthly')::uuid;
  requested_full := (p_restore_revision ->> 'full')::uuid;
  record_count := (requested_monthly is not null)::integer + (requested_full is not null)::integer;
  if record_count = 0 then
    raise sqlstate '22023' using message = 'Select at least one backup revision to restore';
  end if;

  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'sync_key', sync_key, 'payload', payload, 'updated_by', 'ADMIN RESTORE'
  )) into records
  from inventory_zs_private.backup_history
  where (sync_key = p_sync_key and revision = requested_monthly)
     or (sync_key = p_sync_key || '_FULL_AUDIT' and revision = requested_full);

  if coalesce(pg_catalog.jsonb_array_length(records), 0) <> record_count then
    raise sqlstate '22023' using message = 'The selected backup revision was not found for this audit';
  end if;

  return public.save_zippy_inventory_audit(p_sync_key, p_expected_revision, records);
end;
$$;
revoke all on function inventory_zs_private.restore_zippy_inventory_audit(text, jsonb, jsonb) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
