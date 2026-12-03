alter table public.account_recovery
  add column recovery_claim_id uuid,
  add column recovery_claimed_at timestamptz,
  add constraint account_recovery_claim_pair check (
    (recovery_claim_id is null) = (recovery_claimed_at is null)
  );

create schema if not exists private;

create table private.parkpulse_recovery_rotation_audit (
  request_id uuid primary key,
  actor_id uuid not null,
  target_id uuid not null,
  verification_reference text not null check (
    verification_reference ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'
  ),
  rotated_at timestamptz not null default clock_timestamp()
);

alter table private.parkpulse_recovery_rotation_audit enable row level security;
revoke all on private.parkpulse_recovery_rotation_audit from public, anon, authenticated, service_role;
grant usage on schema private to service_role;
grant select, insert on private.parkpulse_recovery_rotation_audit to service_role;
create index parkpulse_recovery_rotation_audit_target_time
  on private.parkpulse_recovery_rotation_audit (target_id, rotated_at desc);

-- A ten-minute lease outlasts the hosted Edge worker limit. An explicit Auth
-- rejection can release it early. An ambiguous response leaves it in place.
create function public.parkpulse_begin_phone_recovery(p_phone text, p_code_hash text, p_claim_id uuid)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  recovery public.account_recovery%rowtype;
  checked_at timestamptz;
  attempts integer;
begin
  if p_code_hash is null or p_code_hash !~ '^[a-f0-9]{64}$' or p_claim_id is null then
    return jsonb_build_object('status', 'invalid');
  end if;

  select * into recovery
  from public.account_recovery
  where phone = p_phone
  for update;

  if not found then return jsonb_build_object('status', 'invalid'); end if;
  checked_at := clock_timestamp();

  if recovery.locked_until > checked_at then
    return jsonb_build_object('status', 'locked');
  end if;
  if recovery.recovery_claimed_at > checked_at - interval '10 minutes' then
    return jsonb_build_object('status', 'in_progress');
  end if;

  if recovery.code_hash is distinct from p_code_hash then
    attempts := recovery.failed_attempts + 1;
    update public.account_recovery
    set failed_attempts = case when attempts >= 5 then 0 else attempts end,
        locked_until = case when attempts >= 5 then checked_at + interval '15 minutes' else null end,
        updated_at = checked_at
    where user_id = recovery.user_id;
    return jsonb_build_object('status', case when attempts >= 5 then 'locked' else 'invalid' end);
  end if;

  update public.account_recovery
  set recovery_claim_id = p_claim_id, recovery_claimed_at = checked_at
  where user_id = recovery.user_id;

  return jsonb_build_object('status', 'ok', 'user_id', recovery.user_id);
end
$$;

create function public.parkpulse_finish_phone_recovery(
  p_user_id uuid, p_claim_id uuid, p_new_code_hash text
)
returns boolean
language plpgsql security invoker
set search_path = ''
as $$
begin
  if p_new_code_hash is not null and p_new_code_hash !~ '^[a-f0-9]{64}$' then return false; end if;

  update public.account_recovery
  set code_hash = coalesce(p_new_code_hash, code_hash),
      failed_attempts = case when p_new_code_hash is null then failed_attempts else 0 end,
      locked_until = case when p_new_code_hash is null then locked_until else null end,
      recovery_claim_id = null,
      recovery_claimed_at = null,
      updated_at = clock_timestamp()
  where user_id = p_user_id and recovery_claim_id = p_claim_id
    and (p_new_code_hash is null or code_hash <> p_new_code_hash);

  return found;
end
$$;

create function public.parkpulse_admin_rotate_recovery(
  p_actor_id uuid, p_phone text, p_new_code_hash text, p_verification_reference text, p_request_id uuid
)
returns text
language plpgsql security invoker
set search_path = ''
as $$
declare
  recovery public.account_recovery%rowtype;
  checked_at timestamptz;
begin
  if p_request_id is null or p_phone is null or p_phone !~ '^[+][0-9]{10,15}$'
    or p_new_code_hash is null or p_new_code_hash !~ '^[a-f0-9]{64}$'
    or p_verification_reference is null
    or p_verification_reference !~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$' then
    return 'invalid';
  end if;

  perform 1 from public.profiles where id = p_actor_id and role = 'admin' for share;
  if not found then return 'forbidden'; end if;

  select ar.* into recovery
  from public.account_recovery ar
  join public.profiles p on p.id = ar.user_id and p.phone = ar.phone
  where ar.phone = p_phone and p.role = 'employee'
  for update of ar for share of p;

  if not found then return 'not_found'; end if;
  if exists (select 1 from private.parkpulse_recovery_rotation_audit where request_id = p_request_id) then
    return 'already_used';
  end if;

  checked_at := clock_timestamp();
  if recovery.recovery_claimed_at > checked_at - interval '10 minutes'
    or exists (
      select 1 from private.parkpulse_recovery_rotation_audit
      where target_id = recovery.user_id and rotated_at > checked_at - interval '30 seconds'
    ) then
    return 'in_progress';
  end if;
  if recovery.code_hash = p_new_code_hash then return 'invalid'; end if;

  insert into private.parkpulse_recovery_rotation_audit (request_id, actor_id, target_id, verification_reference)
  values (p_request_id, p_actor_id, recovery.user_id, p_verification_reference)
  on conflict (request_id) do nothing;
  if not found then return 'already_used'; end if;

  update public.account_recovery
  set code_hash = p_new_code_hash,
      failed_attempts = 0,
      locked_until = null,
      recovery_claim_id = null,
      recovery_claimed_at = null,
      updated_at = checked_at
  where user_id = recovery.user_id;

  return 'ok';
end
$$;

revoke all on function public.parkpulse_begin_phone_recovery(text, text, uuid) from public, anon, authenticated;
revoke all on function public.parkpulse_finish_phone_recovery(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.parkpulse_admin_rotate_recovery(uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.parkpulse_begin_phone_recovery(text, text, uuid) to service_role;
grant execute on function public.parkpulse_finish_phone_recovery(uuid, uuid, text) to service_role;
grant execute on function public.parkpulse_admin_rotate_recovery(uuid, text, text, text, uuid) to service_role;
