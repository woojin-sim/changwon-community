-- MIDHIGH migration: step54_anon_polls
-- operator-approval: CONFIRMED woojin-sim 2026-11-23
-- risk-ack: GRANT, PROTECTED
-- rollback: 익명 투표 데이터가 없음을 확인한 뒤(운영자 승인 필요) 함수 anon_poll_create/anon_poll_get/anon_poll_vote, anon_private 의 post_poll_votes/post_poll_ballots/post_poll_options/post_polls 순서로 삭제한다(DROP 은 별도 승인 필요). 기존 anon_private 객체는 변경하지 않는다.
--
-- STEP 54-C: 익명라운지(anon_private.posts) 투표. step54_post_polls 와 별개이며 public.posts 와 연결하지 않는다.
--   * anon_private 에는 새 테이블 4개만 추가한다. 기존 anon_private 테이블·함수·권한은 변경하지 않는다.
--   * 새 테이블은 RLS 활성화, 정책 없음, anon/authenticated 권한 전부 회수. 접근은 SECURITY DEFINER RPC 로만 한다.
--   * RPC 는 anon_private.require_teacher() 로 승인 교사만 통과시키고, 글 작성 여부는 anon_private.post_authors 로
--     서버에서 판단한다. 클라이언트가 보낸 사용자 ID 는 사용하지 않는다.
--   * 투표자 ID 는 anon_private 안의 ballots 에만 있으며, 어떤 RPC 도 투표자·작성자 식별값을 반환하지 않는다(집계와 본인 선택만).
--   * 알림·활동 기록·추천 피드·프로필로 이어지는 트리거나 뷰를 만들지 않는다. 투표 참여는 익명 글의 작성자와도 연결되지 않는다.
--   * 중복 투표·단일 선택·마감·글 삭제 CASCADE 는 공개 게시판 투표와 같은 규칙이다.

do $$
begin
  if to_regclass('anon_private.posts') is null or to_regclass('anon_private.post_authors') is null then
    raise exception 'step54 abort: anon_private base tables are missing';
  end if;
  if to_regprocedure('anon_private.require_teacher()') is null then
    raise exception 'step54 abort: anon_private.require_teacher() is missing';
  end if;
  if to_regclass('anon_private.post_polls') is not null or to_regclass('anon_private.post_poll_options') is not null
     or to_regclass('anon_private.post_poll_ballots') is not null or to_regclass('anon_private.post_poll_votes') is not null then
    raise exception 'step54 abort: anon poll tables already exist';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'anon\_poll\_%' escape '\'
  ) then
    raise exception 'step54 abort: public.anon_poll_* functions already exist';
  end if;
end
$$;

create table anon_private.post_polls (
  post_id    bigint      primary key references anon_private.posts (id) on delete cascade,
  multiple   boolean     not null,
  ends_at    timestamptz not null,
  created_at timestamptz not null default now()
);

create table anon_private.post_poll_options (
  id         bigint generated always as identity primary key,
  post_id    bigint   not null references anon_private.post_polls (post_id) on delete cascade,
  sort_order smallint not null,
  label      text     not null,
  constraint anon_poll_options_order_check check (sort_order between 1 and 10),
  constraint anon_poll_options_label_check check (char_length(label) between 1 and 100 and label = btrim(label)),
  constraint anon_poll_options_order_unique unique (post_id, sort_order),
  constraint anon_poll_options_id_post_unique unique (id, post_id)
);

create table anon_private.post_poll_ballots (
  post_id    bigint      not null references anon_private.post_polls (post_id) on delete cascade,
  voter_id   uuid        not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, voter_id)
);

create table anon_private.post_poll_votes (
  post_id   bigint  not null,
  voter_id  uuid    not null,
  option_id bigint  not null,
  exclusive boolean not null,
  primary key (option_id, voter_id),
  constraint anon_poll_votes_ballot_fkey foreign key (post_id, voter_id)
    references anon_private.post_poll_ballots (post_id, voter_id) on delete cascade,
  constraint anon_poll_votes_option_fkey foreign key (option_id, post_id)
    references anon_private.post_poll_options (id, post_id) on delete cascade
);

create unique index anon_poll_votes_single_choice_idx on anon_private.post_poll_votes (post_id, voter_id) where exclusive;
create index anon_poll_votes_post_option_idx on anon_private.post_poll_votes (post_id, option_id);
create index anon_poll_options_post_idx on anon_private.post_poll_options (post_id, sort_order);

alter table anon_private.post_polls        enable row level security;
alter table anon_private.post_poll_options enable row level security;
alter table anon_private.post_poll_ballots enable row level security;
alter table anon_private.post_poll_votes   enable row level security;

revoke all on anon_private.post_polls        from public, anon, authenticated;
revoke all on anon_private.post_poll_options from public, anon, authenticated;
revoke all on anon_private.post_poll_ballots from public, anon, authenticated;
revoke all on anon_private.post_poll_votes   from public, anon, authenticated;

create function public.anon_poll_create(p_post_id bigint, p_multiple boolean, p_ends_at timestamptz, p_options text[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := anon_private.require_teacher();
  v_options text[];
  v_count   integer;
  v_label   text;
  v_i       integer;
begin
  -- 본인 글을 올린 직후에만 만들 수 있다(없는 글·타인 글은 같은 오류).
  if not exists (
    select 1
    from anon_private.posts ap join anon_private.post_authors pa on pa.post_id = ap.id
    where ap.id = p_post_id and pa.author_id = v_uid and ap.created_at > now() - interval '1 hour'
  ) then
    raise exception 'anon_poll_post_not_found' using errcode = '42501';
  end if;
  if p_multiple is null or p_ends_at is null or p_options is null then
    raise exception 'anon_poll_invalid_input' using errcode = '22023';
  end if;
  if p_ends_at < now() + interval '5 minutes' or p_ends_at > now() + interval '30 days' then
    raise exception 'anon_poll_invalid_end' using errcode = '22023';
  end if;

  v_count := coalesce(array_length(p_options, 1), 0);
  if v_count < 2 or v_count > 10 then
    raise exception 'anon_poll_invalid_options' using errcode = '22023';
  end if;
  v_options := '{}';
  for v_i in 1 .. v_count loop
    v_label := btrim(coalesce(p_options[v_i], ''));
    if char_length(v_label) not between 1 and 100 or lower(v_label) = any (v_options) then
      raise exception 'anon_poll_invalid_options' using errcode = '22023';
    end if;
    v_options := v_options || lower(v_label);
  end loop;

  begin
    insert into anon_private.post_polls (post_id, multiple, ends_at) values (p_post_id, p_multiple, p_ends_at);
  exception when unique_violation then
    raise exception 'anon_poll_already_exists' using errcode = '23505';
  end;
  for v_i in 1 .. v_count loop
    insert into anon_private.post_poll_options (post_id, sort_order, label) values (p_post_id, v_i, btrim(p_options[v_i]));
  end loop;
end
$$;

create function public.anon_poll_vote(p_post_id bigint, p_option_ids bigint[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := anon_private.require_teacher();
  v_poll  record;
  v_ids   bigint[];
  v_valid integer;
begin
  select pp.multiple, pp.ends_at into v_poll
  from anon_private.post_polls pp
  where pp.post_id = p_post_id
  for share;
  if not found then
    raise exception 'anon_poll_not_found' using errcode = '42501';
  end if;
  if v_poll.ends_at <= now() then
    raise exception 'anon_poll_closed' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(coalesce(p_option_ids, '{}')) x where x is not null;
  if coalesce(array_length(v_ids, 1), 0) < 1 or (not v_poll.multiple and array_length(v_ids, 1) <> 1) then
    raise exception 'anon_poll_invalid_choice' using errcode = '22023';
  end if;
  select count(*) into v_valid from anon_private.post_poll_options o where o.post_id = p_post_id and o.id = any (v_ids);
  if v_valid <> array_length(v_ids, 1) then
    raise exception 'anon_poll_invalid_choice' using errcode = '22023';
  end if;

  begin
    insert into anon_private.post_poll_ballots (post_id, voter_id) values (p_post_id, v_uid);
  exception when unique_violation then
    raise exception 'anon_poll_already_voted' using errcode = '23505';
  end;
  insert into anon_private.post_poll_votes (post_id, voter_id, option_id, exclusive)
  select p_post_id, v_uid, x, not v_poll.multiple from unnest(v_ids) x;
end
$$;

-- 집계와 본인 선택만 반환한다. 투표자·작성자 식별값은 반환하지 않는다.
create function public.anon_poll_get(p_post_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := anon_private.require_teacher();
  v_poll record;
begin
  select pp.multiple, pp.ends_at into v_poll
  from anon_private.post_polls pp
  where pp.post_id = p_post_id;
  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'multiple', v_poll.multiple,
    'ends_at', v_poll.ends_at,
    'closed', v_poll.ends_at <= now(),
    'total_voters', (select count(*) from anon_private.post_poll_ballots b where b.post_id = p_post_id),
    'options', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', o.id,
        'label', o.label,
        'votes', (select count(*) from anon_private.post_poll_votes v where v.option_id = o.id)
      ) order by o.sort_order), '[]'::jsonb)
      from anon_private.post_poll_options o where o.post_id = p_post_id
    ),
    'my_option_ids', (
      select coalesce(jsonb_agg(v.option_id order by v.option_id), '[]'::jsonb)
      from anon_private.post_poll_votes v where v.post_id = p_post_id and v.voter_id = v_uid
    )
  );
end
$$;

revoke all on function public.anon_poll_create(bigint, boolean, timestamptz, text[]) from public, anon;
revoke all on function public.anon_poll_vote(bigint, bigint[]) from public, anon;
revoke all on function public.anon_poll_get(bigint) from public, anon;
grant execute on function public.anon_poll_create(bigint, boolean, timestamptz, text[]) to authenticated;
grant execute on function public.anon_poll_vote(bigint, bigint[]) to authenticated;
grant execute on function public.anon_poll_get(bigint) to authenticated;
