-- Agora: authenticated RPC-only audience response backend.
-- Target: Supabase Postgres. No credentials are included in this migration.
begin;

create table if not exists public.agora_decks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 160),
  description text not null default '' check (char_length(description) <= 2000),
  mode text not null default 'kahoot' check (mode in ('kahoot','slido','accuracy')),
  questions jsonb not null default '[]' check (jsonb_typeof(questions) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agora_decks_owner_idx on public.agora_decks(owner_id, updated_at desc);

create table if not exists public.agora_sessions (
  id uuid primary key default gen_random_uuid(),
  deck_id uuid references public.agora_decks(id) on delete set null,
  owner_id uuid not null references auth.users(id) on delete cascade,
  code text not null unique check (code ~ '^[0-9]{6}$'),
  title text not null,
  mode text not null check (mode in ('kahoot','slido','accuracy')),
  questions jsonb not null,
  status text not null default 'lobby' check (status in ('lobby','question','results','leaderboard','ended')),
  current_index integer not null default -1,
  question_started_at timestamptz,
  deadline timestamptz,
  answers_open boolean not null default false,
  results_visible boolean not null default false,
  correct_visible boolean not null default false,
  locked boolean not null default false,
  moderation boolean not null default true,
  revealed_question_ids text[] not null default '{}',
  revision bigint not null default 1,
  control_revision bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agora_sessions_owner_idx on public.agora_sessions(owner_id, created_at desc);

create table if not exists public.agora_participants (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.agora_sessions(id) on delete cascade,
  -- Removing an old anonymous Auth account must not erase historical results.
  user_id uuid references auth.users(id) on delete set null,
  nickname text not null check (char_length(nickname) between 1 and 32),
  created_at timestamptz not null default now(),
  unique (session_id, user_id),
  unique (id, session_id)
);
create index if not exists agora_participants_user_idx on public.agora_participants(user_id,session_id);

create table if not exists public.agora_responses (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.agora_sessions(id) on delete cascade,
  question_id text not null,
  participant_id uuid not null,
  answer jsonb not null,
  correct boolean,
  score integer not null default 0 check (score >= 0),
  elapsed_ms bigint not null default 0 check (elapsed_ms >= 0),
  created_at timestamptz not null default now(),
  foreign key (participant_id,session_id) references public.agora_participants(id,session_id) on delete cascade,
  unique (session_id,question_id,participant_id)
);
create index if not exists agora_responses_session_idx on public.agora_responses(session_id,question_id);

create table if not exists public.agora_qna (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.agora_sessions(id) on delete cascade,
  participant_id uuid not null,
  body text not null check (char_length(body) between 1 and 1000),
  anonymous boolean not null default true,
  status text not null default 'pending' check (status in ('pending','published','answered','hidden')),
  highlighted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (participant_id,session_id) references public.agora_participants(id,session_id) on delete cascade,
  unique (id,session_id)
);
alter table public.agora_qna add column if not exists anonymous boolean not null default true;
create index if not exists agora_qna_session_idx on public.agora_qna(session_id,status,created_at);
create unique index if not exists agora_qna_one_highlight_idx on public.agora_qna(session_id) where highlighted;

create table if not exists public.agora_upvotes (
  session_id uuid not null references public.agora_sessions(id) on delete cascade,
  question_id uuid not null,
  participant_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (question_id,participant_id),
  foreign key (question_id,session_id) references public.agora_qna(id,session_id) on delete cascade,
  foreign key (participant_id,session_id) references public.agora_participants(id,session_id) on delete cascade
);

create table if not exists public.agora_rate_limits (
  user_id uuid not null references auth.users(id) on delete cascade,
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null check (hits >= 1),
  primary key (user_id,bucket)
);

-- Helpers have no client EXECUTE privileges. Only agora_api is the write surface.
create or replace function public.agora_take_rate(p_user uuid,p_bucket text,p_seconds integer,p_limit integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := clock_timestamp(); v_hits integer;
begin
  insert into public.agora_rate_limits as r(user_id,bucket,window_start,hits)
  values(p_user,p_bucket,v_now,1)
  on conflict(user_id,bucket) do update set
    hits = case when r.window_start + make_interval(secs => p_seconds) <= v_now then 1 else least(r.hits + 1,p_limit + 1) end,
    window_start = case when r.window_start + make_interval(secs => p_seconds) <= v_now then v_now else r.window_start end
  returning hits into v_hits;
  return v_hits <= p_limit;
end $$;

create or replace function public.agora_changed(p_session uuid,p_revision bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  -- Only invalidation metadata is broadcast: no questions, answers, names or scores.
  perform realtime.send(jsonb_build_object('session_id',p_session,'revision',p_revision),
                        'changed','agora:session:' || p_session::text,true);
end $$;

create or replace function public.agora_touch(p_session uuid,p_control boolean default false)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_revision bigint;
begin
  update public.agora_sessions s set
    revision=s.revision+1,
    control_revision=case when p_control then s.revision+1 else s.control_revision end,
    updated_at=clock_timestamp()
  where s.id=p_session returning s.revision into v_revision;
  perform public.agora_changed(p_session,v_revision);
  return v_revision;
end $$;

create or replace function public.agora_validate_deck(p_deck jsonb,p_start boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_q jsonb; v_option jsonb; v_correct jsonb; v_out jsonb := '[]';
  v_questions jsonb; v_options jsonb; v_keys jsonb; v_kind text; v_id text;
  v_title text; v_description text; v_mode text; v_qtitle text; v_explanation text;
  v_ids text[] := '{}'; v_seconds integer; v_points integer; v_multiple boolean;
  v_option_count integer; v_index integer;
begin
  if jsonb_typeof(p_deck) is distinct from 'object' then
    raise exception using errcode='22023', message='콘텐츠 형식이 올바르지 않습니다.';
  end if;
  if jsonb_typeof(p_deck->'title') is distinct from 'string'
     or (p_deck ? 'description' and jsonb_typeof(p_deck->'description') <> 'string')
     or (p_deck ? 'mode' and jsonb_typeof(p_deck->'mode') <> 'string') then
    raise exception using errcode='22023', message='제목·설명·모드 형식을 확인해 주세요.';
  end if;
  v_title := btrim(p_deck->>'title');
  v_description := coalesce(p_deck->>'description','');
  v_mode := coalesce(p_deck->>'mode','kahoot');
  v_questions := coalesce(p_deck->'questions','[]');
  if char_length(v_title) not between 1 and 160 or char_length(v_description)>2000
     or v_mode not in ('kahoot','slido','accuracy')
     or jsonb_typeof(v_questions) is distinct from 'array' then
    raise exception using errcode='22023', message='콘텐츠 제목, 모드 또는 문항 배열을 확인해 주세요.';
  end if;
  if jsonb_array_length(v_questions)>100 or (p_start and jsonb_array_length(v_questions)=0) then
    raise exception using errcode='22023', message='진행할 콘텐츠에는 1~100개의 문항이 필요합니다.';
  end if;
  for v_q in select value from jsonb_array_elements(v_questions) loop
    if jsonb_typeof(v_q) is distinct from 'object'
       or jsonb_typeof(v_q->'type') is distinct from 'string'
       or jsonb_typeof(v_q->'title') is distinct from 'string' then
      raise exception using errcode='22023', message='문항 유형과 제목을 확인해 주세요.';
    end if;
    v_kind := v_q->>'type';
    v_id := coalesce(v_q->>'id',gen_random_uuid()::text);
    v_qtitle := btrim(v_q->>'title');
    v_options := coalesce(v_q->'options','[]');
    v_keys := coalesce(v_q->'correct','[]');
    v_explanation := coalesce(v_q->>'explanation','');
    if (v_q ? 'id' and jsonb_typeof(v_q->'id') <> 'string')
       or v_id !~ '^[a-zA-Z0-9_-]{1,64}$' or v_id=any(v_ids)
       or v_kind not in ('poll','quiz','wordcloud','open','rating','ranking')
       or char_length(v_qtitle)>500 or (p_start and char_length(v_qtitle)=0)
       or jsonb_typeof(v_options) is distinct from 'array'
       or jsonb_typeof(v_keys) is distinct from 'array'
       or (v_q ? 'explanation' and jsonb_typeof(v_q->'explanation') <> 'string')
       or char_length(v_explanation)>4000 then
      raise exception using errcode='22023', message='문항 ID·유형·본문·보기 형식이 올바르지 않습니다.';
    end if;
    v_ids := array_append(v_ids,v_id);
    if (v_q ? 'seconds' and (jsonb_typeof(v_q->'seconds')<>'number' or (v_q->>'seconds') !~ '^[0-9]+$'))
       or (v_q ? 'points' and (jsonb_typeof(v_q->'points')<>'number' or (v_q->>'points') !~ '^[0-9]+$'))
       or (v_q ? 'multiple' and jsonb_typeof(v_q->'multiple')<>'boolean') then
      raise exception using errcode='22023', message='제한시간·점수·복수선택 설정을 확인해 주세요.';
    end if;
    v_seconds := coalesce((v_q->>'seconds')::integer,case when v_kind='quiz' then 20 else 0 end);
    v_points := coalesce((v_q->>'points')::integer,case when v_kind='quiz' then 1000 else 0 end);
    v_multiple := coalesce((v_q->>'multiple')::boolean,false);
    if v_seconds not between 0 and 3600 or v_points not between 0 and 2000
       or (v_kind='quiz' and v_seconds not between 5 and 240) then
      raise exception using errcode='22023', message='퀴즈 시간은 5~240초, 점수는 0~2000점이어야 합니다.';
    end if;
    v_option_count := jsonb_array_length(v_options);
    if v_option_count>12 or (p_start and v_kind in ('poll','quiz','ranking') and v_option_count<2)
       or (v_kind not in ('poll','quiz','ranking') and v_option_count<>0) then
      raise exception using errcode='22023', message='선택형 문항에는 2~12개의 보기가 필요합니다.';
    end if;
    for v_option in select value from jsonb_array_elements(v_options) loop
      if jsonb_typeof(v_option)<>'string' or char_length(v_option#>>'{}')>500
         or (p_start and char_length(btrim(v_option#>>'{}'))=0) then
        raise exception using errcode='22023', message='보기는 1~500자의 텍스트여야 합니다.';
      end if;
    end loop;
    for v_correct in select value from jsonb_array_elements(v_keys) loop
      if jsonb_typeof(v_correct)<>'number' or (v_correct#>>'{}') !~ '^[0-9]+$' then
        raise exception using errcode='22023', message='정답 인덱스 형식이 올바르지 않습니다.';
      end if;
      v_index := (v_correct#>>'{}')::integer;
      if v_index<0 or v_index>=v_option_count then
        raise exception using errcode='22023', message='정답이 보기 범위를 벗어났습니다.';
      end if;
    end loop;
    if (select count(*) from jsonb_array_elements(v_keys)) <>
       (select count(distinct value) from jsonb_array_elements(v_keys))
       or (v_kind not in ('poll','quiz') and jsonb_array_length(v_keys)>0)
       or (not v_multiple and jsonb_array_length(v_keys)>1)
       or (p_start and v_kind='quiz' and jsonb_array_length(v_keys)=0) then
      raise exception using errcode='22023', message='퀴즈에는 유효한 정답을 지정해 주세요.';
    end if;
    select coalesce(jsonb_agg(value order by (value#>>'{}')::integer),'[]') into v_keys
    from jsonb_array_elements(v_keys);
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'id',v_id,'type',v_kind,'title',v_qtitle,'options',v_options,'correct',v_keys,
      'seconds',v_seconds,'points',v_points,'multiple',v_multiple,'explanation',v_explanation));
  end loop;
  return jsonb_build_object('title',v_title,'description',v_description,'mode',v_mode,'questions',v_out);
end $$;

create or replace function public.agora_snapshot(p_session uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid(); s public.agora_sessions%rowtype; p public.agora_participants%rowtype;
  v_host boolean; v_q jsonb; v_qid text; v_questions jsonb; v_participants jsonb;
  v_participant jsonb := null; v_response public.agora_responses%rowtype;
  v_has_response boolean := false; v_count bigint := 0; v_results jsonb;
  v_counts jsonb; v_words jsonb; v_texts jsonb; v_average numeric; v_ranking jsonb;
  v_board jsonb; v_qna jsonb; v_expired boolean := false;
begin
  if v_user is null then raise exception using errcode='42501',message='로그인이 필요합니다.'; end if;
  select * into s from public.agora_sessions x where x.id=p_session;
  if not found then raise exception using errcode='42501',message='세션에 접근할 수 없습니다.'; end if;
  select * into p from public.agora_participants x where x.session_id=s.id and x.user_id=v_user;
  v_host := s.owner_id=v_user;
  if not v_host and p.id is null then raise exception using errcode='42501',message='먼저 세션에 참여해 주세요.'; end if;

  -- The first observer after a deadline materializes the timer transition.
  -- The UPDATE predicate is rechecked under its row lock, so this happens once.
  if s.status='question' and s.answers_open and s.deadline is not null and s.deadline<=clock_timestamp() then
    update public.agora_sessions x set status='results',answers_open=false,results_visible=true,
      revision=x.revision+1,control_revision=x.revision+1,updated_at=clock_timestamp()
    where x.id=s.id and x.status='question' and x.answers_open and x.deadline<=clock_timestamp()
    returning * into s;
    v_expired := found;
    if v_expired then perform public.agora_changed(s.id,s.revision);
    else select * into s from public.agora_sessions x where x.id=p_session; end if;
  end if;
  if s.current_index>=0 then v_q:=s.questions->s.current_index; v_qid:=v_q->>'id'; end if;
  select coalesce(jsonb_agg(case when v_host or (q->>'id')=any(s.revealed_question_ids)
    then q else q || '{"correct":[],"explanation":""}'::jsonb end order by ord),'[]')
    into v_questions from jsonb_array_elements(s.questions) with ordinality a(q,ord);
  select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'nickname',x.nickname) order by x.created_at,x.id),'[]')
    into v_participants from public.agora_participants x where x.session_id=s.id;
  if v_qid is not null then
    select count(*) into v_count from public.agora_responses r where r.session_id=s.id and r.question_id=v_qid;
    if p.id is not null then
      select * into v_response from public.agora_responses r
      where r.session_id=s.id and r.question_id=v_qid and r.participant_id=p.id;
      v_has_response:=found;
    end if;
  end if;
  if p.id is not null then
    v_participant:=jsonb_build_object('id',p.id,'nickname',p.nickname,'submitted',v_has_response,
      'answer',case when v_has_response then v_response.answer else null end);
    if v_has_response and (v_host or v_qid=any(s.revealed_question_ids)) then
      v_participant:=v_participant || jsonb_build_object('correct',v_response.correct,'score',v_response.score);
    end if;
  end if;
  v_results:='{"counts":[],"words":[],"texts":[]}'::jsonb;
  if v_qid is not null and (v_host or s.results_visible) then
    if v_q->>'type' in ('poll','quiz') then
      select coalesce(jsonb_agg((select count(*) from public.agora_responses r
        where r.session_id=s.id and r.question_id=v_qid and r.answer @> jsonb_build_array(a.ord-1)) order by a.ord),'[]')
        into v_counts from jsonb_array_elements(v_q->'options') with ordinality a(value,ord);
      v_results:=v_results || jsonb_build_object('counts',v_counts);
    elsif v_q->>'type'='wordcloud' then
      select coalesce(jsonb_agg(jsonb_build_object('text',t.word,'count',t.n) order by t.n desc,t.word),'[]')
      into v_words from (
        select lower(regexp_replace(normalize(btrim(r.answer#>>'{}'),NFC),'\s+',' ','g')) word,count(*) n
        from public.agora_responses r where r.session_id=s.id and r.question_id=v_qid
        group by 1 order by n desc,word limit 100) t;
      v_results:=v_results || jsonb_build_object('words',v_words);
    elsif v_q->>'type'='open' then
      select coalesce(jsonb_agg(r.answer#>>'{}' order by r.created_at,r.id),'[]') into v_texts
      from public.agora_responses r where r.session_id=s.id and r.question_id=v_qid;
      v_results:=v_results || jsonb_build_object('texts',v_texts);
    elsif v_q->>'type'='rating' then
      select round(avg((r.answer#>>'{}')::numeric),2) into v_average
      from public.agora_responses r where r.session_id=s.id and r.question_id=v_qid;
      select jsonb_agg((select count(*) from public.agora_responses r
        where r.session_id=s.id and r.question_id=v_qid and r.answer=to_jsonb(n)) order by n)
        into v_counts from generate_series(1,5) n;
      v_results:=v_results || jsonb_build_object('counts',v_counts,'average',coalesce(v_average,0));
    elsif v_q->>'type'='ranking' then
      select jsonb_agg(coalesce((select round(sum(coalesce((select
        (jsonb_array_length(r.answer)-a.ord+1)::numeric
        from jsonb_array_elements(r.answer) with ordinality a(value,ord)
        where (a.value#>>'{}')::integer=n),0))/nullif(count(*),0),3)
        from public.agora_responses r where r.session_id=s.id and r.question_id=v_qid),0) order by n)
        into v_ranking from generate_series(0,jsonb_array_length(v_q->'options')-1) n;
      v_results:=v_results || jsonb_build_object('ranking',coalesce(v_ranking,'[]'));
    end if;
  end if;

  -- Exclude unrevealed questions from participant-visible totals as well:
  -- masking only the per-response correctness would still leak via a score delta.
  with totals as (
    select x.id,x.nickname,
      coalesce(sum(r.score) filter (where v_host or r.question_id=any(s.revealed_question_ids)),0)::bigint score,
      count(r.id) filter (where r.correct and (v_host or r.question_id=any(s.revealed_question_ids))) correct_count,
      coalesce(sum(r.elapsed_ms) filter (where r.correct and (v_host or r.question_id=any(s.revealed_question_ids))),0)::bigint elapsed_ms
    from public.agora_participants x left join public.agora_responses r on r.participant_id=x.id and r.session_id=s.id
    where x.session_id=s.id group by x.id,x.nickname
  ), ordered as (
    select t.*,rank() over(order by t.score desc,case when s.mode='slido' then t.elapsed_ms else 0 end) rank
    from totals t
  ) select coalesce(jsonb_agg(to_jsonb(t) order by t.rank,t.nickname,t.id),'[]') into v_board from ordered t;
  select coalesce(jsonb_agg(t.item order by t.highlighted desc,t.votes desc,t.created_at,t.id),'[]') into v_qna
  from (
    select q.id,q.highlighted,q.created_at,count(u.participant_id) votes,
      jsonb_build_object('id',q.id,'body',q.body,'nickname',case when q.anonymous then '익명' else a.nickname end,'anonymous',q.anonymous,'status',q.status,
        'highlighted',q.highlighted,'upvotes',count(u.participant_id),'mine',coalesce(q.participant_id=p.id,false),
        'voted',coalesce(bool_or(u.participant_id=p.id),false),'created_at',q.created_at) item
    from public.agora_qna q join public.agora_participants a on a.id=q.participant_id
    left join public.agora_upvotes u on u.question_id=q.id
    where q.session_id=s.id and (v_host or q.status in ('published','answered') or q.participant_id=p.id)
    group by q.id,a.nickname order by q.highlighted desc,count(u.participant_id) desc,q.created_at,q.id limit 500
  ) t;
  return jsonb_build_object(
    'id',s.id,'code',s.code,'title',s.title,'mode',s.mode,'status',s.status,'current_index',s.current_index,
    'questions',v_questions,'question_started_at',s.question_started_at,'deadline',s.deadline,
    'answers_open',s.answers_open,'results_visible',s.results_visible,'correct_visible',s.correct_visible,
    'locked',s.locked,'moderation',s.moderation,'revision',s.revision,'is_host',v_host,
    'participants',v_participants,'participant',v_participant,'answer_count',v_count,'results',v_results,
    'leaderboard',v_board,'qna',v_qna,'server_now',clock_timestamp());
end $$;

create or replace function public.agora_api(action text,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid:=auth.uid(); v_permanent boolean; v_deck jsonb; d public.agora_decks%rowtype;
  s public.agora_sessions%rowtype; p public.agora_participants%rowtype; r public.agora_responses%rowtype;
  v_sid uuid; v_id uuid; v_code text; v_nickname text; v_command text; v_question jsonb; v_qid text;
  v_answer jsonb; v_value jsonb; v_body text; v_status text; v_highlight boolean;
  v_now timestamptz; v_index integer; v_elapsed bigint; v_correct boolean; v_score integer:=0;
  v_revision bigint; v_expected bigint; v_n integer; v_attempt integer;
  v_decks jsonb; v_sessions jsonb; v_saved public.agora_qna%rowtype;
begin
  if v_user is null then raise exception using errcode='42501',message='로그인이 필요합니다.'; end if;
  if action is null or char_length(action)>40 or jsonb_typeof(payload) is distinct from 'object'
     or octet_length(payload::text)>524288 then
    raise exception using errcode='22023',message='요청 형식이나 크기를 확인해 주세요.';
  end if;
  v_permanent:=coalesce((auth.jwt()->>'is_anonymous')::boolean,true)=false;

  -- Rate counters sit outside the dispatch exception block so denied/invalid
  -- attempts commit too. Returning data.error preserves these counters.
  if action='join' then
    if not public.agora_take_rate(v_user,'join-minute',60,12)
       or not public.agora_take_rate(v_user,'join-hour',3600,80) then
      return jsonb_build_object('error',jsonb_build_object('code','RATE_LIMIT','message','참가 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.'));
    end if;
  elsif action in ('save_deck','delete_deck','start_session','control','submit','ask','upvote','moderate') then
    if not public.agora_take_rate(v_user,'write:'||action,60,case action when 'ask' then 8 when 'start_session' then 10 else 120 end) then
      return jsonb_build_object('error',jsonb_build_object('code','RATE_LIMIT','message','요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.'));
    end if;
  end if;

  begin
    if action='list' then
      select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at desc),'[]') into v_decks
      from (select * from public.agora_decks z where z.owner_id=v_user order by z.updated_at desc limit 100) x;
      select coalesce(jsonb_agg((to_jsonb(x)-'owner_id'-'revealed_question_ids'-'control_revision') ||
        jsonb_build_object('is_host',true,'participant_count',(select count(*) from public.agora_participants p1 where p1.session_id=x.id),
          'response_count',(select count(*) from public.agora_responses r1 where r1.session_id=x.id)) order by x.created_at desc),'[]')
        into v_sessions from (select * from public.agora_sessions z where z.owner_id=v_user order by z.created_at desc limit 100) x;
      return jsonb_build_object('decks',v_decks,'sessions',v_sessions);
    elsif action='save_deck' then
      if not v_permanent then raise exception using errcode='42501',message='콘텐츠 제작에는 관리자 로그인이 필요합니다.'; end if;
      v_deck:=public.agora_validate_deck(payload->'deck',false);
      v_id:=coalesce(nullif(payload->'deck'->>'id','')::uuid,gen_random_uuid());
      insert into public.agora_decks as z(id,owner_id,title,description,mode,questions)
      values(v_id,v_user,v_deck->>'title',v_deck->>'description',v_deck->>'mode',v_deck->'questions')
      on conflict(id) do update set title=excluded.title,description=excluded.description,
        mode=excluded.mode,questions=excluded.questions,updated_at=clock_timestamp()
      where z.owner_id=v_user returning * into d;
      if not found then raise exception using errcode='42501',message='이 콘텐츠를 수정할 권한이 없습니다.'; end if;
      return to_jsonb(d);
    elsif action='delete_deck' then
      delete from public.agora_decks z where z.id=(payload->>'id')::uuid and z.owner_id=v_user returning * into d;
      if not found then raise exception using errcode='42501',message='이 콘텐츠를 삭제할 권한이 없습니다.'; end if;
      return jsonb_build_object('ok',true);
    elsif action='start_session' then
      if not v_permanent then raise exception using errcode='42501',message='세션 개설에는 관리자 로그인이 필요합니다.'; end if;
      select * into d from public.agora_decks z where z.id=(payload->>'deck_id')::uuid and z.owner_id=v_user;
      if not found then raise exception using errcode='42501',message='이 콘텐츠에 접근할 권한이 없습니다.'; end if;
      v_deck:=public.agora_validate_deck(to_jsonb(d),true);
      for v_attempt in 1..20 loop
        v_code:=lpad((floor(random()*900000)::integer+100000)::text,6,'0');
        begin
          insert into public.agora_sessions(deck_id,owner_id,code,title,mode,questions)
          values(d.id,v_user,v_code,d.title,d.mode,v_deck->'questions') returning * into s;
          exit;
        exception when unique_violation then
          if v_attempt=20 then raise exception using errcode='P0001',message='참가코드를 생성하지 못했습니다. 다시 시도해 주세요.'; end if;
        end;
      end loop;
      return public.agora_snapshot(s.id);
    elsif action='join' then
      v_code:=btrim(coalesce(payload->>'code',''));
      v_nickname:=btrim(coalesce(payload->>'nickname',''));
      if v_code !~ '^[0-9]{6}$' or jsonb_typeof(payload->'code') is distinct from 'string' then
        raise exception using errcode='22023',message='6자리 참가코드를 입력해 주세요.';
      end if;
      select * into s from public.agora_sessions z where z.code=v_code for update;
      if not found then raise exception using errcode='22023',message='참가코드를 확인해 주세요.'; end if;
      select * into p from public.agora_participants z where z.session_id=s.id and z.user_id=v_user;
      if p.id is null then
        if s.locked or s.status='ended' then raise exception using errcode='42501',message='현재 신규 참여를 받고 있지 않습니다.'; end if;
        if jsonb_typeof(payload->'nickname') is distinct from 'string' or char_length(v_nickname) not between 1 and 32 then
          raise exception using errcode='22023',message='참여 이름은 1~32자로 입력해 주세요.';
        end if;
        if (select count(*) from public.agora_participants z where z.session_id=s.id)>=1000 then
          raise exception using errcode='22023',message='이 세션의 참여 정원이 찼습니다.';
        end if;
        insert into public.agora_participants(session_id,user_id,nickname) values(s.id,v_user,v_nickname) returning * into p;
        perform public.agora_touch(s.id,false);
      end if;
      return public.agora_snapshot(s.id);
    end if;

    if action not in ('snapshot','control','submit','ask','upvote','moderate','report') then
      raise exception using errcode='22023',message='지원하지 않는 요청입니다.';
    end if;
    v_sid:=(payload->>'session_id')::uuid;
    if action='snapshot' then return public.agora_snapshot(v_sid); end if;
    -- Every write acquires the same session lock, preventing votes racing a
    -- transition, duplicate participants, duplicate responses and lost toggles.
    if action='report' then
      select * into s from public.agora_sessions z where z.id=v_sid;
    else
      select * into s from public.agora_sessions z where z.id=v_sid for update;
    end if;
    if s.id is null then raise exception using errcode='42501',message='세션에 접근할 수 없습니다.'; end if;
    select * into p from public.agora_participants z where z.session_id=s.id and z.user_id=v_user;
    if s.owner_id<>v_user and p.id is null then raise exception using errcode='42501',message='먼저 세션에 참여해 주세요.'; end if;
    v_now:=clock_timestamp();
    if s.current_index>=0 then v_question:=s.questions->s.current_index; end if;

    if action='report' then
      if s.owner_id<>v_user then raise exception using errcode='42501',message='결과 내보내기는 진행자만 할 수 있습니다.'; end if;
      return jsonb_build_object('session',to_jsonb(s),
        'participants',(select coalesce(jsonb_agg(to_jsonb(z) order by z.created_at),'[]') from public.agora_participants z where z.session_id=s.id),
        'responses',(select coalesce(jsonb_agg(to_jsonb(z) order by z.created_at),'[]') from public.agora_responses z where z.session_id=s.id),
        'qna',(select coalesce(jsonb_agg((to_jsonb(z)-'participant_id') || jsonb_build_object(
          'participant_id',case when z.anonymous then null else z.participant_id end,
          'nickname',case when z.anonymous then '익명' else (select p1.nickname from public.agora_participants p1 where p1.id=z.participant_id) end,
          'upvotes',(select count(*) from public.agora_upvotes u where u.question_id=z.id)) order by z.created_at),'[]')
          from public.agora_qna z where z.session_id=s.id));
    elsif action='control' then
      if s.owner_id<>v_user then raise exception using errcode='42501',message='진행자만 세션을 제어할 수 있습니다.'; end if;
      if s.status='ended' then raise exception using errcode='22023',message='종료된 세션입니다. 새 세션을 시작해 주세요.'; end if;
      v_command:=payload->>'command';
      if payload ? 'expected_revision' then
        v_expected:=(payload->>'expected_revision')::bigint;
        if v_expected<s.control_revision or v_expected>s.revision then
          raise exception using errcode='40001',message='다른 진행 작업이 반영되었습니다. 최신 화면에서 다시 시도해 주세요.';
        end if;
      end if;
      if v_command in ('start','next') then
        if (v_command='start' and s.status<>'lobby') or (v_command='next' and s.status not in ('question','results','leaderboard')) then
          raise exception using errcode='22023',message='현재 상태에서 문항을 시작할 수 없습니다.';
        end if;
        v_index:=case when v_command='start' then 0 else s.current_index+1 end;
        if payload ? 'index' then v_index:=(payload->>'index')::integer; end if;
        if v_index<0 or v_index>=jsonb_array_length(s.questions) or v_index<=s.current_index then
          raise exception using errcode='22023',message='다음 문항이 없습니다. 순위 확인 또는 세션 종료를 선택해 주세요.';
        end if;
        v_question:=s.questions->v_index;
        update public.agora_sessions z set status='question',current_index=v_index,
          question_started_at=v_now,deadline=case when (v_question->>'seconds')::integer>0
            then v_now+make_interval(secs=>(v_question->>'seconds')::integer) else null end,
          answers_open=true,results_visible=false,correct_visible=false where z.id=s.id;
      elsif v_command='toggle_lock' then
        update public.agora_sessions z set locked=not z.locked where z.id=s.id;
      elsif v_command='toggle_moderation' then
        update public.agora_sessions z set moderation=not z.moderation where z.id=s.id;
      elsif v_command='end' then
        update public.agora_sessions z set status='ended',answers_open=false,results_visible=true,correct_visible=true,
          revealed_question_ids=array(select q->>'id' from jsonb_array_elements(z.questions) q) where z.id=s.id;
      else
        if s.current_index<0 or s.status='lobby' then raise exception using errcode='22023',message='먼저 문항을 시작해 주세요.'; end if;
        if v_command='show_results' then
          update public.agora_sessions z set results_visible=true,status=case when z.answers_open then z.status else 'results' end where z.id=s.id;
        elsif v_command='hide_results' then
          update public.agora_sessions z set results_visible=false where z.id=s.id;
        elsif v_command='lock_answers' then
          update public.agora_sessions z set answers_open=false,status='results' where z.id=s.id;
        elsif v_command='unlock_answers' then
          if s.correct_visible or (s.deadline is not null and s.deadline<=v_now) then
            raise exception using errcode='22023',message='정답 공개 또는 제한시간 종료 후에는 응답을 다시 열 수 없습니다.';
          end if;
          update public.agora_sessions z set answers_open=true,status='question' where z.id=s.id;
        elsif v_command in ('reveal_answer','leaderboard') then
          update public.agora_sessions z set answers_open=false,results_visible=true,correct_visible=true,
            status=case when v_command='leaderboard' then 'leaderboard' else 'results' end,
            revealed_question_ids=case when (v_question->>'id')=any(z.revealed_question_ids)
              then z.revealed_question_ids else array_append(z.revealed_question_ids,v_question->>'id') end
          where z.id=s.id;
        else raise exception using errcode='22023',message='지원하지 않는 진행 명령입니다.';
        end if;
      end if;
      perform public.agora_touch(s.id,true);
    elsif action='submit' then
      if p.id is null then raise exception using errcode='42501',message='참여자로 입장한 후 응답해 주세요.'; end if;
      v_qid:=payload->>'question_id';
      select q into v_question from jsonb_array_elements(s.questions) q where q->>'id'=v_qid;
      if v_question is null then raise exception using errcode='22023',message='문항을 확인해 주세요.'; end if;
      v_answer:=payload->'answer';
      if v_question->>'type' in ('poll','quiz','ranking') then
        if jsonb_typeof(v_answer) is distinct from 'array' then raise exception using errcode='22023',message='응답 형식을 확인해 주세요.'; end if;
        v_n:=jsonb_array_length(v_answer);
        if v_n<1 or v_n>jsonb_array_length(v_question->'options')
           or (v_question->>'type'<>'ranking' and not (v_question->>'multiple')::boolean and v_n<>1)
           or (v_question->>'type'='ranking' and v_n<>jsonb_array_length(v_question->'options')) then
          raise exception using errcode='22023',message='선택한 보기 수를 확인해 주세요.';
        end if;
        for v_value in select value from jsonb_array_elements(v_answer) loop
          if jsonb_typeof(v_value)<>'number' or (v_value#>>'{}') !~ '^[0-9]+$' then
            raise exception using errcode='22023',message='보기 인덱스 형식이 올바르지 않습니다.';
          end if;
          v_index:=(v_value#>>'{}')::integer;
          if v_index>=jsonb_array_length(v_question->'options') then raise exception using errcode='22023',message='보기 범위를 벗어난 응답입니다.'; end if;
        end loop;
        if v_n<>(select count(distinct value) from jsonb_array_elements(v_answer)) then
          raise exception using errcode='22023',message='같은 보기를 중복 선택할 수 없습니다.';
        end if;
        if v_question->>'type'<>'ranking' then
          select jsonb_agg(value order by (value#>>'{}')::integer) into v_answer from jsonb_array_elements(v_answer);
        end if;
      elsif v_question->>'type'='rating' then
        if jsonb_typeof(v_answer) is distinct from 'number' or (v_answer#>>'{}') !~ '^[1-5]$' then
          raise exception using errcode='22023',message='1~5 사이의 평점을 선택해 주세요.';
        end if;
      else
        if jsonb_typeof(v_answer) is distinct from 'string' then raise exception using errcode='22023',message='텍스트를 입력해 주세요.'; end if;
        v_body:=btrim(v_answer#>>'{}');
        if char_length(v_body)<1 or char_length(v_body)>(case when v_question->>'type'='wordcloud' then 80 else 2000 end) then
          raise exception using errcode='22023',message='워드클라우드는 80자, 주관식은 2000자 이내로 입력해 주세요.';
        end if;
        v_answer:=to_jsonb(v_body);
      end if;
      select * into r from public.agora_responses z where z.session_id=s.id and z.question_id=v_qid and z.participant_id=p.id;
      if found then
        if r.answer=v_answer then return public.agora_snapshot(s.id); end if;
        raise exception using errcode='22023',message='이미 제출한 응답입니다.';
      end if;
      if s.status<>'question' or not s.answers_open or s.current_index<0 or s.questions->s.current_index->>'id'<>v_qid then
        raise exception using errcode='22023',message='현재 응답을 받는 문항이 아닙니다.';
      end if;
      if s.deadline is not null and v_now>=s.deadline then
        perform public.agora_snapshot(s.id);
        return jsonb_build_object('error',jsonb_build_object('code','DEADLINE','message','응답 시간이 종료되었습니다.'));
      end if;
      v_elapsed:=greatest(0,floor(extract(epoch from (v_now-s.question_started_at))*1000)::bigint);
      v_correct:=null;
      if v_question->>'type'='quiz' then
        v_correct:=v_answer=v_question->'correct';
        if v_correct then
          if s.mode in ('slido','accuracy') then v_score:=1;
          elsif v_elapsed<500 then v_score:=(v_question->>'points')::integer;
          else v_score:=greatest(0,round((v_question->>'points')::numeric *
            (1-v_elapsed::numeric/((v_question->>'seconds')::numeric*1000)/2))::integer); end if;
        end if;
      end if;
      insert into public.agora_responses(session_id,question_id,participant_id,answer,correct,score,elapsed_ms)
      values(s.id,v_qid,p.id,v_answer,v_correct,v_score,v_elapsed);
      perform public.agora_touch(s.id,false);
    elsif action='ask' then
      if p.id is null then raise exception using errcode='42501',message='참여자로 입장한 후 질문해 주세요.'; end if;
      if s.status='ended' then raise exception using errcode='22023',message='종료된 세션입니다.'; end if;
      v_body:=btrim(coalesce(payload->>'body',''));
      if jsonb_typeof(payload->'body') is distinct from 'string' or char_length(v_body) not between 1 and 1000 then
        raise exception using errcode='22023',message='질문은 1~1000자로 입력해 주세요.';
      end if;
      if payload ? 'anonymous' and jsonb_typeof(payload->'anonymous')<>'boolean' then
        raise exception using errcode='22023',message='익명 여부 설정을 확인해 주세요.';
      end if;
      if (select count(*) from public.agora_qna z where z.session_id=s.id and z.participant_id=p.id)>=20 then
        raise exception using errcode='22023',message='한 세션에서는 최대 20개 질문을 작성할 수 있습니다.';
      end if;
      insert into public.agora_qna(session_id,participant_id,body,anonymous,status)
      values(s.id,p.id,v_body,coalesce((payload->>'anonymous')::boolean,true),case when s.moderation then 'pending' else 'published' end);
      perform public.agora_touch(s.id,false);
    elsif action='upvote' then
      if p.id is null or s.status='ended' then raise exception using errcode='42501',message='지금은 공감할 수 없습니다.'; end if;
      v_id:=(payload->>'question_id')::uuid;
      if not exists(select 1 from public.agora_qna z where z.id=v_id and z.session_id=s.id and z.status='published') then
        raise exception using errcode='42501',message='공개된 질문에만 공감할 수 있습니다.';
      end if;
      delete from public.agora_upvotes z where z.question_id=v_id and z.participant_id=p.id;
      if not found then insert into public.agora_upvotes(session_id,question_id,participant_id) values(s.id,v_id,p.id); end if;
      perform public.agora_touch(s.id,false);
    elsif action='moderate' then
      if s.owner_id<>v_user then raise exception using errcode='42501',message='질문 관리는 진행자만 할 수 있습니다.'; end if;
      v_id:=(payload->>'question_id')::uuid;
      select * into v_saved from public.agora_qna z where z.id=v_id and z.session_id=s.id;
      if not found then raise exception using errcode='22023',message='질문을 찾을 수 없습니다.'; end if;
      v_status:=coalesce(payload->>'status',v_saved.status);
      if v_status not in ('pending','published','answered','hidden')
         or (payload ? 'highlighted' and jsonb_typeof(payload->'highlighted')<>'boolean') then
        raise exception using errcode='22023',message='질문 관리 상태를 확인해 주세요.';
      end if;
      v_highlight:=case when v_status='published' then coalesce((payload->>'highlighted')::boolean,v_saved.highlighted) else false end;
      if v_highlight then update public.agora_qna z set highlighted=false where z.session_id=s.id and z.highlighted and z.id<>v_id; end if;
      update public.agora_qna z set status=v_status,highlighted=v_highlight,updated_at=v_now where z.id=v_id;
      perform public.agora_touch(s.id,false);
    end if;
    return public.agora_snapshot(s.id);
  exception when sqlstate '22023' or sqlstate '22P02' or sqlstate '22003' or sqlstate '42501' or sqlstate '40001' or sqlstate '23505' or sqlstate 'P0001' then
    return jsonb_build_object('error',jsonb_build_object('code',sqlstate,'message',sqlerrm));
  end;
end $$;

-- Realtime authorization is evaluated on subscribe. RPC snapshots independently
-- enforce membership on every request. Cached channel grants reveal metadata only.
create or replace function public.agora_can_read_topic(p_topic text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.agora_sessions s
    where 'agora:session:'||s.id::text=p_topic and
      (s.owner_id=auth.uid() or exists(select 1 from public.agora_participants p where p.session_id=s.id and p.user_id=auth.uid()))
  );
$$;

alter table public.agora_decks enable row level security;
alter table public.agora_sessions enable row level security;
alter table public.agora_participants enable row level security;
alter table public.agora_responses enable row level security;
alter table public.agora_qna enable row level security;
alter table public.agora_upvotes enable row level security;
alter table public.agora_rate_limits enable row level security;

drop policy if exists agora_decks_owner_read on public.agora_decks;
create policy agora_decks_owner_read on public.agora_decks for select to authenticated using(owner_id=(select auth.uid()));
drop policy if exists agora_sessions_owner_read on public.agora_sessions;
create policy agora_sessions_owner_read on public.agora_sessions for select to authenticated using(owner_id=(select auth.uid()));
drop policy if exists agora_participants_owner_read on public.agora_participants;
create policy agora_participants_owner_read on public.agora_participants for select to authenticated
using(exists(select 1 from public.agora_sessions s where s.id=session_id and s.owner_id=(select auth.uid())));
drop policy if exists agora_responses_owner_read on public.agora_responses;
create policy agora_responses_owner_read on public.agora_responses for select to authenticated
using(exists(select 1 from public.agora_sessions s where s.id=session_id and s.owner_id=(select auth.uid())));
drop policy if exists agora_qna_owner_read on public.agora_qna;
create policy agora_qna_owner_read on public.agora_qna for select to authenticated
using(exists(select 1 from public.agora_sessions s where s.id=session_id and s.owner_id=(select auth.uid())));
drop policy if exists agora_upvotes_owner_read on public.agora_upvotes;
create policy agora_upvotes_owner_read on public.agora_upvotes for select to authenticated
using(exists(select 1 from public.agora_sessions s where s.id=session_id and s.owner_id=(select auth.uid())));

drop policy if exists agora_private_broadcast_read on realtime.messages;
create policy agora_private_broadcast_read on realtime.messages for select to authenticated
using(extension='broadcast' and public.agora_can_read_topic((select realtime.topic())));
-- No Agora INSERT policy on realtime.messages: participants cannot impersonate
-- server broadcasts. Keep unrelated applications' existing policies unchanged.

revoke all on public.agora_decks,public.agora_sessions,public.agora_participants,
  public.agora_responses,public.agora_qna,public.agora_upvotes,public.agora_rate_limits from public,anon,authenticated;
grant select on public.agora_decks,public.agora_sessions,public.agora_participants,
  public.agora_responses,public.agora_upvotes to authenticated;
-- Do not expose the author mapping of anonymous questions through direct reads.
grant select(id,session_id,body,anonymous,status,highlighted,created_at,updated_at)
  on public.agora_qna to authenticated;
grant all on public.agora_decks,public.agora_sessions,public.agora_participants,
  public.agora_responses,public.agora_qna,public.agora_upvotes,public.agora_rate_limits to service_role;

revoke all on function public.agora_take_rate(uuid,text,integer,integer) from public,anon,authenticated;
revoke all on function public.agora_changed(uuid,bigint) from public,anon,authenticated;
revoke all on function public.agora_touch(uuid,boolean) from public,anon,authenticated;
revoke all on function public.agora_validate_deck(jsonb,boolean) from public,anon,authenticated;
revoke all on function public.agora_snapshot(uuid) from public,anon,authenticated;
revoke all on function public.agora_api(text,jsonb) from public,anon,authenticated;
revoke all on function public.agora_can_read_topic(text) from public,anon,authenticated;
grant execute on function public.agora_api(text,jsonb) to authenticated;
grant execute on function public.agora_can_read_topic(text) to authenticated;

comment on function public.agora_api(text,jsonb) is 'Agora authenticated API. Check both PostgREST error and result.error. Participant writes require session membership.';
comment on table public.agora_responses is 'Server-validated immutable responses; quiz scores and deadlines are calculated in agora_api.';

commit;
