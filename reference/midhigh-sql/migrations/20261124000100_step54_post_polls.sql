-- MIDHIGH migration: step54_post_polls
-- operator-approval: CONFIRMED woojin-sim 2026-11-23
-- risk-ack: GRANT
-- rollback: 투표 데이터가 없음을 확인한 뒤(운영자 승인 필요) 함수 poll_create/poll_get/poll_vote, 테이블 post_poll_votes/post_poll_ballots/post_poll_options/post_polls 순서로 삭제한다(DROP 은 별도 승인 필요).
--
-- STEP 54-C: 공개 게시판(public.posts) 게시글 투표. 가입인사(welcome)·오늘의 한 줄(oneline)은 DB 에서도 거절한다.
--   * 새 테이블 4개 모두 RLS 활성화, 정책 없음, anon/authenticated 직접 권한 전부 회수 → 클라이언트는 RPC 로만 접근한다.
--   * RPC(poll_create / poll_vote / poll_get)는 SECURITY DEFINER, search_path 고정, auth.uid() 로 호출자를 검증하고
--     승인 회원(profiles.verification_status = 'approved')만 허용한다. 클라이언트가 보낸 사용자 ID 는 사용하지 않는다.
--   * 중복 투표: post_poll_ballots 의 PK(post_id, user_id) 와 투표 행의 FK, 단일 선택 부분 UNIQUE 인덱스로 DB 가 막는다.
--   * 투표는 최종본이며 수정·취소 RPC 가 없다. 선택지·종료일은 작성 직후 한 번만 만들 수 있어 결과 무결성이 유지된다.
--   * 글이 삭제되면 FK ON DELETE CASCADE 로 투표 데이터도 함께 삭제된다.
--   * 다른 회원의 투표 내역은 어떤 RPC 도 돌려주지 않는다(집계와 본인 선택만 반환). 알림·피드·활동 기록 트리거는 만들지 않는다.
--   * 익명라운지(anon_private)와는 연결하지 않는다(별도 마이그레이션 step54_anon_polls).

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'posts' and column_name = 'id' and data_type = 'uuid'
  ) then
    raise exception 'step54 abort: public.posts.id is not uuid';
  end if;
  if to_regclass('public.post_polls') is not null or to_regclass('public.post_poll_options') is not null
     or to_regclass('public.post_poll_ballots') is not null or to_regclass('public.post_poll_votes') is not null then
    raise exception 'step54 abort: post poll tables already exist';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('poll_create', 'poll_vote', 'poll_get')
  ) then
    raise exception 'step54 abort: public.poll_* functions already exist';
  end if;
end
$$;

create table public.post_polls (
  post_id    uuid        primary key references public.posts (id) on delete cascade,
  multiple   boolean     not null,
  ends_at    timestamptz not null,
  created_at timestamptz not null default now()
);

create table public.post_poll_options (
  id       bigint generated always as identity primary key,
  post_id  uuid     not null references public.post_polls (post_id) on delete cascade,
  sort_order smallint not null,
  label    text     not null,
  constraint post_poll_options_order_check check (sort_order between 1 and 10),
  constraint post_poll_options_label_check check (char_length(label) between 1 and 100 and label = btrim(label)),
  constraint post_poll_options_order_unique unique (post_id, sort_order),
  constraint post_poll_options_id_post_unique unique (id, post_id)
);

-- 회원당 투표 1회를 보장하는 표(사용자 ID 는 서버가 auth.uid() 로만 채운다).
create table public.post_poll_ballots (
  post_id    uuid        not null references public.post_polls (post_id) on delete cascade,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table public.post_poll_votes (
  post_id   uuid    not null,
  user_id   uuid    not null,
  option_id bigint  not null,
  exclusive boolean not null,
  primary key (option_id, user_id),
  constraint post_poll_votes_ballot_fkey foreign key (post_id, user_id)
    references public.post_poll_ballots (post_id, user_id) on delete cascade,
  constraint post_poll_votes_option_fkey foreign key (option_id, post_id)
    references public.post_poll_options (id, post_id) on delete cascade
);

-- 단일 선택 투표는 같은 글에서 한 표만 허용한다.
create unique index post_poll_votes_single_choice_idx on public.post_poll_votes (post_id, user_id) where exclusive;
create index post_poll_votes_post_option_idx on public.post_poll_votes (post_id, option_id);
create index post_poll_options_post_idx on public.post_poll_options (post_id, sort_order);

alter table public.post_polls        enable row level security;
alter table public.post_poll_options enable row level security;
alter table public.post_poll_ballots enable row level security;
alter table public.post_poll_votes   enable row level security;

revoke all on public.post_polls        from public, anon, authenticated;
revoke all on public.post_poll_options from public, anon, authenticated;
revoke all on public.post_poll_ballots from public, anon, authenticated;
revoke all on public.post_poll_votes   from public, anon, authenticated;

create function public.poll_create(p_post_id uuid, p_multiple boolean, p_ends_at timestamptz, p_options text[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_post    record;
  v_options text[];
  v_count   integer;
  v_label   text;
  v_i       integer;
begin
  if v_uid is null then
    raise exception 'poll_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'poll_teacher_required' using errcode = '42501';
  end if;

  -- 작성자 본인이 글을 올린 직후에만 만들 수 있다(없는 글·타인 글은 같은 오류).
  select p.id, p.board_type into v_post
  from public.posts p
  where p.id = p_post_id and p.author_id = v_uid and p.created_at > now() - interval '1 hour'
  for update;
  if not found then
    raise exception 'poll_post_not_found' using errcode = '42501';
  end if;
  if v_post.board_type in ('welcome', 'oneline') then
    raise exception 'poll_board_not_allowed' using errcode = '22023';
  end if;
  if p_multiple is null or p_ends_at is null or p_options is null then
    raise exception 'poll_invalid_input' using errcode = '22023';
  end if;
  if p_ends_at < now() + interval '5 minutes' or p_ends_at > now() + interval '30 days' then
    raise exception 'poll_invalid_end' using errcode = '22023';
  end if;

  v_count := coalesce(array_length(p_options, 1), 0);
  if v_count < 2 or v_count > 10 then
    raise exception 'poll_invalid_options' using errcode = '22023';
  end if;
  v_options := '{}';
  for v_i in 1 .. v_count loop
    v_label := btrim(coalesce(p_options[v_i], ''));
    if char_length(v_label) not between 1 and 100 or lower(v_label) = any (v_options) then
      raise exception 'poll_invalid_options' using errcode = '22023';
    end if;
    v_options := v_options || lower(v_label);
  end loop;

  begin
    insert into public.post_polls (post_id, multiple, ends_at) values (p_post_id, p_multiple, p_ends_at);
  exception when unique_violation then
    raise exception 'poll_already_exists' using errcode = '23505';
  end;
  for v_i in 1 .. v_count loop
    insert into public.post_poll_options (post_id, sort_order, label) values (p_post_id, v_i, btrim(p_options[v_i]));
  end loop;
end
$$;

create function public.poll_vote(p_post_id uuid, p_option_ids bigint[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_poll  record;
  v_ids   bigint[];
  v_valid integer;
begin
  if v_uid is null then
    raise exception 'poll_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'poll_teacher_required' using errcode = '42501';
  end if;

  select pp.multiple, pp.ends_at into v_poll
  from public.post_polls pp join public.posts p on p.id = pp.post_id
  where pp.post_id = p_post_id and p.board_type not in ('welcome', 'oneline')
  for share of pp;
  if not found then
    raise exception 'poll_not_found' using errcode = '42501';
  end if;
  if v_poll.ends_at <= now() then
    raise exception 'poll_closed' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(coalesce(p_option_ids, '{}')) x where x is not null;
  if coalesce(array_length(v_ids, 1), 0) < 1 or (not v_poll.multiple and array_length(v_ids, 1) <> 1) then
    raise exception 'poll_invalid_choice' using errcode = '22023';
  end if;
  select count(*) into v_valid from public.post_poll_options o where o.post_id = p_post_id and o.id = any (v_ids);
  if v_valid <> array_length(v_ids, 1) then
    raise exception 'poll_invalid_choice' using errcode = '22023';
  end if;

  begin
    insert into public.post_poll_ballots (post_id, user_id) values (p_post_id, v_uid);
  exception when unique_violation then
    raise exception 'poll_already_voted' using errcode = '23505';
  end;
  insert into public.post_poll_votes (post_id, user_id, option_id, exclusive)
  select p_post_id, v_uid, x, not v_poll.multiple from unnest(v_ids) x;
end
$$;

-- 집계와 본인 선택만 반환한다. 다른 회원의 표 내역은 반환하지 않는다.
create function public.poll_get(p_post_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_poll record;
begin
  if v_uid is null then
    raise exception 'poll_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'poll_teacher_required' using errcode = '42501';
  end if;

  select pp.multiple, pp.ends_at into v_poll
  from public.post_polls pp join public.posts p on p.id = pp.post_id
  where pp.post_id = p_post_id and p.board_type not in ('welcome', 'oneline');
  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'multiple', v_poll.multiple,
    'ends_at', v_poll.ends_at,
    'closed', v_poll.ends_at <= now(),
    'total_voters', (select count(*) from public.post_poll_ballots b where b.post_id = p_post_id),
    'options', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', o.id,
        'label', o.label,
        'votes', (select count(*) from public.post_poll_votes v where v.option_id = o.id)
      ) order by o.sort_order), '[]'::jsonb)
      from public.post_poll_options o where o.post_id = p_post_id
    ),
    'my_option_ids', (
      select coalesce(jsonb_agg(v.option_id order by v.option_id), '[]'::jsonb)
      from public.post_poll_votes v where v.post_id = p_post_id and v.user_id = v_uid
    )
  );
end
$$;

revoke all on function public.poll_create(uuid, boolean, timestamptz, text[]) from public, anon;
revoke all on function public.poll_vote(uuid, bigint[]) from public, anon;
revoke all on function public.poll_get(uuid) from public, anon;
grant execute on function public.poll_create(uuid, boolean, timestamptz, text[]) to authenticated;
grant execute on function public.poll_vote(uuid, bigint[]) to authenticated;
grant execute on function public.poll_get(uuid) to authenticated;
