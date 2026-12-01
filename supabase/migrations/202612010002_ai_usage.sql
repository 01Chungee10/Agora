begin;
create table public.agora_ai_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (action in ('generate','summarize')),
  status text not null default 'reserved' check (status in ('reserved','completed','failed')),
  model text,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  created_at timestamptz not null default now()
);
create index agora_ai_usage_user_time on public.agora_ai_usage(user_id,created_at);
alter table public.agora_ai_usage enable row level security;
revoke all on public.agora_ai_usage from anon,authenticated;
grant select on public.agora_ai_usage to authenticated;
grant all on public.agora_ai_usage to service_role;
create policy agora_ai_usage_read_own on public.agora_ai_usage for select to authenticated using (auth.uid()=user_id);
create function public.agora_reserve_ai(p_action text) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_uid uuid:=auth.uid(); v_id uuid;
begin
  if v_uid is null or coalesce((auth.jwt()->>'is_anonymous')::boolean,true) then raise exception '운영자 로그인이 필요합니다.'; end if;
  if p_action not in ('generate','summarize') then raise exception '지원하지 않는 AI 요청입니다.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('agora-ai:'||v_uid::text,0));
  if (select count(*) from public.agora_ai_usage where user_id=v_uid and created_at>now()-interval '1 hour')>=10 then raise exception '시간당 AI 요청 한도(10회)에 도달했습니다.'; end if;
  if (select count(*) from public.agora_ai_usage where user_id=v_uid and created_at>now()-interval '1 day')>=30 then raise exception '일일 AI 요청 한도(30회)에 도달했습니다.'; end if;
  insert into public.agora_ai_usage(user_id,action) values(v_uid,p_action) returning id into v_id;
  return v_id;
end $$;
revoke all on function public.agora_reserve_ai(text) from public,anon;
grant execute on function public.agora_reserve_ai(text) to authenticated;
commit;
