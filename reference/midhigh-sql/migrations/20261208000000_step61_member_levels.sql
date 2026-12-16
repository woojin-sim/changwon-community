-- MIDHIGH migration: step61_member_levels
-- operator-approval: CONFIRMED woojin-sim 2026-12-04
-- risk-ack: GRANT
-- rollback: 트리거 member_level_posts·member_level_comments·member_level_post_likes·member_level_follows 를 posts·comments·post_likes·follows 에서 제거하고, 함수 member_level_checkin·member_level_get_mine·member_levels_get·member_level_snapshot·member_level_refresh·member_level_metrics·member_level_for·member_level_trg_author·member_level_trg_like·member_level_trg_follow 를 drop 한 뒤 테이블 member_level_history·member_levels·member_attendance 를 삭제한다(출석 기록·등급·승급 이력이 사라지므로 사전 백업 필요). 인덱스 posts_author_id_idx·comments_author_id_idx 는 필요 시 drop 한다. 기존 게시글·댓글·좋아요·구독 데이터는 변경하지 않는다.

-- STEP 61-1: 회원 5단계 등급(새내기·이음·나눔·울림·으뜸)과 자동 승급.
--   * 등급은 서버 함수만 올린다. 세 테이블은 RLS 를 켜고 정책을 두지 않으며 anon·authenticated 의 직접 권한도 모두 회수한다.
--   * 등급 계산은 public 스키마의 일반 게시판 글·댓글·좋아요·구독만 읽는다. 익명게시판 스키마는 읽지도, 참조하지도 않는다.
--   * 자동 강등은 만들지 않는다(정책 미확정). 현재 등급보다 높은 등급을 충족할 때만 올린다.
--   * 기존 회원은 별도 백필 없이, 출석 기록이 생긴 뒤 활동 시점이나 본인 등급 조회 시 재산정된다. 과거 출석은 소급 생성하지 않는다.

-- ---------------------------------------------------------------------------------------------
-- 1. 테이블 (클라이언트 직접 접근 불가)
-- ---------------------------------------------------------------------------------------------
create table public.member_attendance (
  user_id uuid not null references auth.users (id) on delete cascade,
  attend_date date not null,
  created_at timestamptz not null default now(),
  primary key (user_id, attend_date)
);

create table public.member_levels (
  user_id uuid primary key references auth.users (id) on delete cascade,
  level smallint not null check (level between 1 and 5),
  promoted_at timestamptz not null default now()
);

create table public.member_level_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  from_level smallint not null check (from_level between 1 and 5),
  to_level smallint not null check (to_level between 1 and 5 and to_level > from_level),
  created_at timestamptz not null default now()
);
create index member_level_history_user_idx on public.member_level_history (user_id, created_at desc);

alter table public.member_attendance enable row level security;
alter table public.member_levels enable row level security;
alter table public.member_level_history enable row level security;
revoke all on table public.member_attendance, public.member_levels, public.member_level_history from public, anon, authenticated;

-- 작성자별 활동 집계용 인덱스(없을 때만 만든다).
create index if not exists posts_author_id_idx on public.posts (author_id);
create index if not exists comments_author_id_idx on public.comments (author_id);

-- ---------------------------------------------------------------------------------------------
-- 2. 등급 판정(조건은 등급별 AND, 높은 등급부터 검사해 충족한 최고 등급을 돌려준다)
-- ---------------------------------------------------------------------------------------------
create function public.member_level_for(p_attendance integer, p_posts integer, p_comments integer, p_likes integer, p_followers integer)
returns smallint
language sql
immutable
set search_path = ''
as $f$
  select (case
    when p_attendance >= 100 and p_posts >= 200 and p_comments >= 500 and p_likes >= 1000 and p_followers >= 30 then 5
    when p_attendance >= 30 and p_posts >= 100 and p_comments >= 300 and p_likes >= 500 and p_followers >= 20 then 4
    when p_attendance >= 7 and p_posts >= 10 and p_comments >= 30 and p_likes >= 200 and p_followers >= 10 then 3
    when p_attendance >= 7 and p_posts >= 10 and p_comments >= 30 then 2
    else 1
  end)::smallint;
$f$;

-- 활동 지표. 숨김 처리되지 않은 일반 게시판(free·welcome·question) 글과, 그 글(숨김 아님)에 단 숨김 아닌 댓글·답글(본인 글의 댓글 포함)만 센다.
--   숨김 상태가 바뀌어도 별도 트리거는 두지 않는다: 숨김 해제분은 다음 재산정(활동 트리거·하루 1회 출석·본인 등급 조회)에 다시 반영되고, 숨김으로 줄어도 등급은 내려가지 않는다.
--   * 받은 좋아요: 내 글에 달린 좋아요 중 본인이 누른 것과 승인 회원이 아닌 회원의 것은 제외한다(댓글 좋아요 기능은 없다).
--   * 구독자: 승인 회원의 구독만 세며 자기 구독은 제외한다.
create function public.member_level_metrics(p_user_id uuid)
returns table (attendance_days integer, post_count integer, comment_count integer, like_count integer, follower_count integer)
language sql
stable
security definer
set search_path = ''
as $f$
  select
    (select count(*) from public.member_attendance a where a.user_id = p_user_id)::integer,
    (select count(*) from public.posts p
       where p.author_id = p_user_id
         and p.board_type in ('free', 'welcome', 'question')
         and p.moderation_hidden_at is null)::integer,
    (select count(*) from public.comments c
       join public.posts cp on cp.id = c.post_id
       where c.author_id = p_user_id
         and cp.board_type in ('free', 'welcome', 'question')
         and cp.moderation_hidden_at is null
         and c.moderation_hidden_at is null)::integer,
    (select count(*) from public.post_likes l
       join public.posts p on p.id = l.post_id
       join public.profiles lp on lp.id = l.user_id and lp.verification_status = 'approved'
       where p.author_id = p_user_id
         and l.user_id <> p_user_id
         and p.board_type in ('free', 'welcome', 'question')
         and p.moderation_hidden_at is null)::integer,
    (select count(*) from public.follows f
       join public.profiles fp on fp.id = f.follower_id and fp.verification_status = 'approved'
       where f.following_id = p_user_id
         and f.follower_id <> p_user_id)::integer;
$f$;

-- ---------------------------------------------------------------------------------------------
-- 3. 승급 처리(내부 전용). 회원별 advisory lock 으로 동시 요청을 직렬화하고, 올릴 때만 이력을 남긴다.
-- ---------------------------------------------------------------------------------------------
create function public.member_level_refresh(p_user_id uuid)
returns smallint
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_current smallint;
  v_new smallint;
  m record;
begin
  if p_user_id is null then
    return 1;
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = p_user_id and pr.verification_status = 'approved') then
    return 1;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('midhigh_member_level:' || p_user_id::text, 0));

  select ml.level into v_current from public.member_levels ml where ml.user_id = p_user_id;
  v_current := coalesce(v_current, 1);
  if v_current >= 5 then
    return v_current;
  end if;
  -- 이음 이상은 모두 출석 7일이 필요하므로, 그 전에는 나머지 집계를 하지 않는다.
  if (select count(*) from public.member_attendance a where a.user_id = p_user_id) < 7 then
    return v_current;
  end if;

  select * into m from public.member_level_metrics(p_user_id);
  v_new := public.member_level_for(m.attendance_days, m.post_count, m.comment_count, m.like_count, m.follower_count);

  if v_new > v_current then
    insert into public.member_levels (user_id, level, promoted_at)
    values (p_user_id, v_new, now())
    on conflict (user_id) do update
      set level = greatest(public.member_levels.level, excluded.level), promoted_at = excluded.promoted_at;
    insert into public.member_level_history (user_id, from_level, to_level)
    values (p_user_id, v_current, v_new);
    return v_new;
  end if;
  return v_current;
end
$f$;

-- 본인 등급과 진행 지표(본인에게만 돌려주는 내부 조립 함수).
create function public.member_level_snapshot(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_level smallint;
  m record;
begin
  v_level := public.member_level_refresh(p_user_id);
  select * into m from public.member_level_metrics(p_user_id);
  return jsonb_build_object(
    'level', v_level,
    'attendance_days', m.attendance_days,
    'post_count', m.post_count,
    'comment_count', m.comment_count,
    'like_count', m.like_count,
    'follower_count', m.follower_count
  );
end
$f$;

-- ---------------------------------------------------------------------------------------------
-- 4. 활동 발생 시 자동 승급 트리거. 등급 계산 오류가 글·댓글·좋아요·구독 저장을 막지 않도록 예외는 삼킨다.
-- ---------------------------------------------------------------------------------------------
create function public.member_level_trg_author()
returns trigger
language plpgsql
security definer
set search_path = ''
as $f$
begin
  begin
    perform public.member_level_refresh(new.author_id);
  exception when others then
    null;
  end;
  return null;
end
$f$;

create function public.member_level_trg_like()
returns trigger
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_author uuid;
begin
  begin
    select p.author_id into v_author from public.posts p where p.id = new.post_id;
    if v_author is not null and v_author <> new.user_id then
      perform public.member_level_refresh(v_author);
    end if;
  exception when others then
    null;
  end;
  return null;
end
$f$;

create function public.member_level_trg_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $f$
begin
  begin
    perform public.member_level_refresh(new.following_id);
  exception when others then
    null;
  end;
  return null;
end
$f$;

create or replace trigger member_level_posts
  after insert on public.posts
  for each row
  when (new.board_type in ('free', 'welcome', 'question'))
  execute function public.member_level_trg_author();

create or replace trigger member_level_comments
  after insert on public.comments
  for each row
  execute function public.member_level_trg_author();

create or replace trigger member_level_post_likes
  after insert on public.post_likes
  for each row
  execute function public.member_level_trg_like();

create or replace trigger member_level_follows
  after insert on public.follows
  for each row
  execute function public.member_level_trg_follow();

-- ---------------------------------------------------------------------------------------------
-- 5. 클라이언트 RPC (auth.uid() 만 신뢰한다. 사용자 ID 를 인자로 받는 쓰기 함수는 없다)
-- ---------------------------------------------------------------------------------------------
-- 하루 1회 출석(KST 날짜, 같은 날 중복은 기본키로 무시) 후 본인 등급·진행 지표를 돌려준다.
create function public.member_level_checkin()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'member_level_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'member_level_approval_required' using errcode = '42501';
  end if;

  insert into public.member_attendance (user_id, attend_date)
  values (v_uid, (now() at time zone 'Asia/Seoul')::date)
  on conflict do nothing;

  return public.member_level_snapshot(v_uid);
end
$f$;

-- 본인 등급·진행 지표(재산정 포함). 다른 회원의 지표는 어떤 함수로도 돌려주지 않는다.
create function public.member_level_get_mine()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'member_level_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'member_level_approval_required' using errcode = '42501';
  end if;
  return public.member_level_snapshot(v_uid);
end
$f$;

-- 공개 등급 조회: 승인 회원 호출자에게 승인 회원의 등급 숫자만 돌려준다. 미승인·없는 회원은 구분 없이 빠진다.
create function public.member_levels_get(p_user_ids uuid[])
returns table (user_id uuid, level smallint)
language plpgsql
stable
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'member_level_login_required' using errcode = '28000';
  end if;
  if p_user_ids is null then
    return;
  end if;
  if cardinality(p_user_ids) > 100 then
    raise exception 'member_level_invalid_user_ids' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles me where me.id = v_uid and me.verification_status = 'approved') then
    return;
  end if;

  return query
  select pr.id, coalesce(ml.level, 1)::smallint
  from public.profiles pr
  left join public.member_levels ml on ml.user_id = pr.id
  where pr.id = any (p_user_ids)
    and pr.verification_status = 'approved';
end
$f$;

-- ---------------------------------------------------------------------------------------------
-- 6. EXECUTE 권한: 내부 함수는 아무에게도 열지 않고, 클라이언트 RPC 3개만 로그인 회원에게 연다.
-- ---------------------------------------------------------------------------------------------
revoke all on function public.member_level_for(integer, integer, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.member_level_metrics(uuid) from public, anon, authenticated;
revoke all on function public.member_level_refresh(uuid) from public, anon, authenticated;
revoke all on function public.member_level_snapshot(uuid) from public, anon, authenticated;
revoke all on function public.member_level_trg_author() from public, anon, authenticated;
revoke all on function public.member_level_trg_like() from public, anon, authenticated;
revoke all on function public.member_level_trg_follow() from public, anon, authenticated;
revoke all on function public.member_level_checkin() from public, anon, authenticated;
revoke all on function public.member_level_get_mine() from public, anon, authenticated;
revoke all on function public.member_levels_get(uuid[]) from public, anon, authenticated;
grant execute on function public.member_level_checkin() to authenticated;
grant execute on function public.member_level_get_mine() to authenticated;
grant execute on function public.member_levels_get(uuid[]) to authenticated;
