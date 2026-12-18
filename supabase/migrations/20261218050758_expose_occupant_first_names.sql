begin;

-- Keep the snapshot stable while validating, replacing the trigger function,
-- and backfilling current occupancy.
lock table
  public.parking_spaces,
  public.profiles,
  public.parking_sessions,
  public.parking_presence
in share row exclusive mode;

do $preflight$
declare
  v_presence_trigger_events integer;
begin
  if to_regprocedure('private.sync_parking_presence()') is null then
    raise exception 'PREFLIGHT_FAILED: private.sync_parking_presence() is missing';
  end if;

  select count(*)
  into v_presence_trigger_events
  from information_schema.triggers
  where trigger_schema = 'public'
    and event_object_table = 'parking_sessions'
    and trigger_name = 'parking_sessions_sync_presence'
    and action_timing = 'AFTER'
    and action_statement = 'EXECUTE FUNCTION private.sync_parking_presence()'
    and event_manipulation in ('INSERT', 'UPDATE', 'DELETE');

  if v_presence_trigger_events <> 3 then
    raise exception
      'PREFLIGHT_FAILED: parking_sessions_sync_presence does not cover AFTER INSERT/UPDATE/DELETE';
  end if;

  if exists (
    select 1
    from public.parking_sessions
    where ended_at is null
    group by space_id
    having count(*) > 1
  ) then
    raise exception 'PREFLIGHT_FAILED: more than one active session exists for a space';
  end if;

  if exists (
    select 1
    from public.parking_sessions
    where ended_at is null
    group by user_id
    having count(*) > 1
  ) then
    raise exception 'PREFLIGHT_FAILED: more than one active session exists for a user';
  end if;

  if exists (
    select 1
    from public.parking_sessions s
    left join public.profiles p
      on p.id = s.user_id
    where s.ended_at is null
      and (
        p.id is null
        or nullif(substring(p.display_name from '[^[:space:]]+'), '') is null
        or char_length(
          nullif(substring(p.display_name from '[^[:space:]]+'), '')
        ) not between 1 and 80
      )
  ) then
    raise exception
      'PREFLIGHT_FAILED: an active session has no valid profile first name';
  end if;

  if not exists (
    select 1
    from pg_class c
    join pg_namespace n
      on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'parking_presence'
      and c.relrowsecurity
  ) then
    raise exception 'PREFLIGHT_FAILED: parking_presence RLS is not enabled';
  end if;

  if has_any_column_privilege(
    'anon',
    'public.parking_presence',
    'SELECT'
  ) then
    raise exception
      'PREFLIGHT_FAILED: anon can read parking_presence';
  end if;

  if not has_table_privilege(
    'authenticated',
    'public.parking_presence',
    'SELECT'
  ) then
    raise exception
      'PREFLIGHT_FAILED: authenticated lacks parking_presence SELECT';
  end if;

  if not exists (
    select 1
    from pg_publication_rel pr
    join pg_publication pub
      on pub.oid = pr.prpubid
    join pg_class c
      on c.oid = pr.prrelid
    join pg_namespace n
      on n.oid = c.relnamespace
    where pub.pubname = 'supabase_realtime'
      and n.nspname = 'public'
      and c.relname = 'parking_presence'
      and pr.prattrs is null
      and pr.prqual is null
  ) then
    raise exception
      'PREFLIGHT_FAILED: parking_presence is not fully published to realtime';
  end if;

  if exists (
    select 1
    from pg_publication_rel pr
    join pg_publication pub
      on pub.oid = pr.prpubid
    join pg_class c
      on c.oid = pr.prrelid
    join pg_namespace n
      on n.oid = c.relnamespace
    where pub.pubname = 'supabase_realtime'
      and n.nspname = 'public'
      and c.relname in ('profiles', 'parking_sessions')
  ) then
    raise exception
      'PREFLIGHT_FAILED: a private source table is published to realtime';
  end if;

  if to_regprocedure(
    'private.refresh_parking_presence(uuid)'
  ) is not null then
    raise exception
      'PREFLIGHT_FAILED: private.refresh_parking_presence(uuid) already exists';
  end if;

  if to_regprocedure(
    'private.sync_profile_parking_presence()'
  ) is not null then
    raise exception
      'PREFLIGHT_FAILED: private.sync_profile_parking_presence() already exists';
  end if;

  if exists (
    select 1
    from pg_trigger t
    join pg_class c
      on c.oid = t.tgrelid
    join pg_namespace n
      on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'profiles'
      and t.tgname = 'profiles_sync_parking_presence'
      and not t.tgisinternal
  ) then
    raise exception
      'PREFLIGHT_FAILED: profiles_sync_parking_presence trigger already exists';
  end if;
end;
$preflight$;

alter table public.parking_presence
  add column occupant_first_name text;

alter table public.parking_presence
  add constraint parking_presence_occupant_first_name_shape
  check (
    occupant_first_name is null
    or (
      char_length(occupant_first_name) between 1 and 80
      and occupant_first_name = btrim(occupant_first_name)
      and occupant_first_name !~ '[[:space:]]'
    )
  );

-- Existing occupied rows have no name until the backfill later in this
-- transaction. NOT VALID lets them exist briefly while still protecting every
-- new or updated row, then the constraint is validated after the backfill.
alter table public.parking_presence
  add constraint parking_presence_occupant_name_consistency
  check (occupied = (occupant_first_name is not null)) not valid;

comment on column public.parking_presence.occupant_first_name is
  'First whitespace-delimited token of the current occupant display name; NULL while vacant. Contains no user or session identifier.';

create function private.refresh_parking_presence(p_space_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_occupied boolean;
  v_first_name text;
begin
  if p_space_id is null then
    raise exception 'PRESENCE_SYNC_FAILED: space id is required';
  end if;

  select
    true,
    nullif(substring(p.display_name from '[^[:space:]]+'), '')
  into
    v_occupied,
    v_first_name
  from public.parking_sessions s
  left join public.profiles p
    on p.id = s.user_id
  where s.space_id = p_space_id
    and s.ended_at is null
  order by s.started_at desc, s.id desc
  limit 1;

  if not found then
    v_occupied := false;
    v_first_name := null;
  elsif v_first_name is null
     or char_length(v_first_name) not between 1 and 80 then
    raise exception
      'PRESENCE_SYNC_FAILED: active occupant has no valid first name';
  end if;

  insert into public.parking_presence (
    space_id,
    occupied,
    occupant_first_name,
    changed_at
  )
  values (
    p_space_id,
    v_occupied,
    v_first_name,
    now()
  )
  on conflict (space_id) do update
  set
    occupied = excluded.occupied,
    occupant_first_name = excluded.occupant_first_name,
    changed_at = excluded.changed_at;
end;
$function$;

revoke all privileges
  on function private.refresh_parking_presence(uuid)
  from public;

revoke all privileges
  on function private.refresh_parking_presence(uuid)
  from anon, authenticated;

create or replace function private.sync_parking_presence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
    perform private.refresh_parking_presence(old.space_id);
    return old;
  end if;

  perform private.refresh_parking_presence(new.space_id);

  if tg_op = 'UPDATE'
     and old.space_id is distinct from new.space_id then
    perform private.refresh_parking_presence(old.space_id);
  end if;

  return new;
end;
$function$;

revoke all privileges
  on function private.sync_parking_presence()
  from public;

revoke all privileges
  on function private.sync_parking_presence()
  from anon, authenticated;

create function private.sync_profile_parking_presence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_space_id uuid;
  v_old_first_name text;
  v_new_first_name text;
begin
  v_old_first_name :=
    nullif(substring(old.display_name from '[^[:space:]]+'), '');
  v_new_first_name :=
    nullif(substring(new.display_name from '[^[:space:]]+'), '');

  if v_old_first_name is not distinct from v_new_first_name then
    return new;
  end if;

  for v_space_id in
    select s.space_id
    from public.parking_sessions s
    where s.user_id = new.id
      and s.ended_at is null
  loop
    perform private.refresh_parking_presence(v_space_id);
  end loop;

  return new;
end;
$function$;

revoke all privileges
  on function private.sync_profile_parking_presence()
  from public;

revoke all privileges
  on function private.sync_profile_parking_presence()
  from anon, authenticated;

create trigger profiles_sync_parking_presence
after update of display_name on public.profiles
for each row
execute function private.sync_profile_parking_presence();

-- Backfill every configured space. In the audited database this updates all
-- 15 presence rows, including the six sessions active on 2026-12-18.
do $backfill$
declare
  v_space_id uuid;
begin
  for v_space_id in
    select id
    from public.parking_spaces
    order by sort_order, id
  loop
    perform private.refresh_parking_presence(v_space_id);
  end loop;
end;
$backfill$;

alter table public.parking_presence
  validate constraint parking_presence_occupant_name_consistency;

do $postflight$
begin
  if (
    select count(*)
    from public.parking_presence
  ) <> (
    select count(*)
    from public.parking_spaces
  ) then
    raise exception
      'POSTFLIGHT_FAILED: presence/space row counts differ';
  end if;

  if exists (
    select 1
    from public.parking_spaces ps
    left join public.parking_presence pp
      on pp.space_id = ps.id
    left join lateral (
      select s.id, s.user_id
      from public.parking_sessions s
      where s.space_id = ps.id
        and s.ended_at is null
      order by s.started_at desc, s.id desc
      limit 1
    ) active_session
      on true
    left join public.profiles p
      on p.id = active_session.user_id
    where pp.space_id is null
       or pp.occupied is distinct from (active_session.id is not null)
       or pp.occupant_first_name is distinct from (
         case
           when active_session.id is null then null
           else nullif(
             substring(p.display_name from '[^[:space:]]+'),
             ''
           )
         end
       )
  ) then
    raise exception
      'POSTFLIGHT_FAILED: a presence row does not match its active session';
  end if;

  if exists (
    select 1
    from public.parking_presence
    where not occupied
      and occupant_first_name is not null
  ) then
    raise exception
      'POSTFLIGHT_FAILED: a vacant space retained an occupant name';
  end if;

  if exists (
    select 1
    from public.parking_presence
    where occupied
      and (
        occupant_first_name is null
        or occupant_first_name ~ '[[:space:]]'
      )
  ) then
    raise exception
      'POSTFLIGHT_FAILED: an occupied space lacks a single-token first name';
  end if;

  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'parking_presence'
      and column_name in (
        'user_id',
        'session_id',
        'display_name',
        'full_name'
      )
  ) then
    raise exception
      'POSTFLIGHT_FAILED: parking_presence exposes a forbidden identity column';
  end if;

  if not exists (
    select 1
    from pg_class c
    join pg_namespace n
      on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'parking_presence'
      and c.relrowsecurity
  ) then
    raise exception
      'POSTFLIGHT_FAILED: parking_presence RLS is disabled';
  end if;

  if has_any_column_privilege(
    'anon',
    'public.parking_presence',
    'SELECT'
  ) then
    raise exception
      'POSTFLIGHT_FAILED: anon can read parking_presence';
  end if;

  if not has_table_privilege(
    'authenticated',
    'public.parking_presence',
    'SELECT'
  ) then
    raise exception
      'POSTFLIGHT_FAILED: authenticated lost parking_presence SELECT';
  end if;

  if exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'parking_presence'
      and roles::text[] && array['anon', 'public']
  ) then
    raise exception
      'POSTFLIGHT_FAILED: parking_presence has an anonymous/public RLS policy';
  end if;

  if not exists (
    select 1
    from pg_publication_rel pr
    join pg_publication pub
      on pub.oid = pr.prpubid
    join pg_class c
      on c.oid = pr.prrelid
    join pg_namespace n
      on n.oid = c.relnamespace
    where pub.pubname = 'supabase_realtime'
      and n.nspname = 'public'
      and c.relname = 'parking_presence'
      and pr.prattrs is null
      and pr.prqual is null
  ) then
    raise exception
      'POSTFLIGHT_FAILED: parking_presence realtime publication changed';
  end if;

  if exists (
    select 1
    from pg_publication_rel pr
    join pg_publication pub
      on pub.oid = pr.prpubid
    join pg_class c
      on c.oid = pr.prrelid
    join pg_namespace n
      on n.oid = c.relnamespace
    where pub.pubname = 'supabase_realtime'
      and n.nspname = 'public'
      and c.relname in ('profiles', 'parking_sessions')
  ) then
    raise exception
      'POSTFLIGHT_FAILED: a private source table is published to realtime';
  end if;

  if has_function_privilege(
       'anon',
       'private.refresh_parking_presence(uuid)',
       'EXECUTE'
     )
     or has_function_privilege(
       'authenticated',
       'private.refresh_parking_presence(uuid)',
       'EXECUTE'
     )
     or has_function_privilege(
       'anon',
       'private.sync_profile_parking_presence()',
       'EXECUTE'
     )
     or has_function_privilege(
       'authenticated',
       'private.sync_profile_parking_presence()',
       'EXECUTE'
     ) then
    raise exception
      'POSTFLIGHT_FAILED: a private presence function is client-executable';
  end if;

  if not exists (
    select 1
    from pg_constraint con
    join pg_class c
      on c.oid = con.conrelid
    join pg_namespace n
      on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'parking_presence'
      and con.conname = 'parking_presence_occupant_name_consistency'
      and con.convalidated
  ) then
    raise exception
      'POSTFLIGHT_FAILED: occupied/name consistency is not validated';
  end if;
end;
$postflight$;

commit;
