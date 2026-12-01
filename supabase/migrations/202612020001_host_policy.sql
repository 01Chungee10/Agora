begin;
create schema if not exists agora_private;
revoke all on schema agora_private from public,anon,authenticated;
create table agora_private.host_policy (
  singleton boolean primary key default true check (singleton),
  require_allowlist boolean not null default false
);
insert into agora_private.host_policy(singleton,require_allowlist) values(true,false);
create table agora_private.host_emails (email text primary key check(email=lower(email)));
revoke all on all tables in schema agora_private from public,anon,authenticated;

create function agora_private.host_allowed() returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
  if not (select require_allowlist from agora_private.host_policy where singleton) then return true; end if;
  return exists (
    select 1 from auth.users u join agora_private.host_emails e on e.email=lower(u.email)
    where u.id=auth.uid() and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,true)
  );
end $$;
revoke all on function agora_private.host_allowed() from public,anon,authenticated;
alter function public.agora_api(text,jsonb) rename to agora_api_core;
revoke all on function public.agora_api_core(text,jsonb) from public,anon,authenticated;
create function public.agora_api(action text,payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if action in ('save_deck','start_session','delete_deck','control','moderate','report') and not agora_private.host_allowed() then
    raise exception using errcode='42501',message='이 운영 공간의 허용된 운영자 계정으로 로그인해 주세요.';
  end if;
  return public.agora_api_core(action,payload);
end $$;
revoke all on function public.agora_api(text,jsonb) from public,anon,authenticated;
grant execute on function public.agora_api(text,jsonb) to authenticated;

create function public.agora_before_user_created(event jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if not (select require_allowlist from agora_private.host_policy where singleton) then return '{}'::jsonb; end if;
  if coalesce(event->'user'->>'is_anonymous','false')='true'
      and coalesce(event->'user'->>'email','')='' and coalesce(event->'user'->>'phone','')='' then
    return '{}'::jsonb;
  end if;
  if exists(select 1 from agora_private.host_emails where email=lower(event->'user'->>'email')) then return '{}'::jsonb; end if;
  return jsonb_build_object('error',jsonb_build_object('http_code',403,'message','이 운영 공간의 등록된 이메일만 운영자 계정을 만들 수 있습니다. 참가자는 참가 코드로 입장해 주세요.'));
end $$;
revoke all on function public.agora_before_user_created(jsonb) from public,anon,authenticated;
grant execute on function public.agora_before_user_created(jsonb) to supabase_auth_admin;
commit;
