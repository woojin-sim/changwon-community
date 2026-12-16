-- MIDHIGH migration: step61_honor_titles
-- operator-approval: NOT_CONFIRMED
-- risk-ack: GRANT
-- rollback: 함수 member_honor_founder_check·member_honors_get·admin_honor_overview·admin_honor_annual_activity 를 drop 하고, member_level_trg_author 를 20261208000000 정의(member_level_refresh 호출만)로 되돌린 뒤, 트리거 member_honor_special_cap 와 테이블 member_honor_special_awards·member_honor_founders 를 삭제한다(창립 명예·특별명예 기록이 사라지므로 사전 백업 필요). 일반 등급(member_levels 등)·게시글·댓글·좋아요·구독 데이터는 변경하지 않는다.

-- STEP 61-2: 창립 명예(일반 등급과 별개의 영구 칭호)와 특별명예(연간 수상 기록 + 관리자 집계) 기반.
--   * 창립 명예: 일반 게시글 20개 이상 AND 일반 댓글 100개 이상을 먼저 달성한 최초 30명. 기준은 STEP 61-1 의 member_level_metrics 를 그대로 재사용한다
--     (free·welcome·question 의 숨김 아닌 글, 그 글에 단 숨김 아닌 댓글·답글, 승인 회원만. 익명게시판 스키마는 읽지도 참조하지도 않는다).
--   * 선정은 기존 STEP 61-1 활동 트리거 함수(member_level_trg_author)에서 함께 수행한다. 새 트리거를 만들지 않는다.
--   * 30명 상한은 전역 advisory lock + seq 기본키(1..30)로 강제한다. 한 번 부여한 칭호는 어떤 함수도 회수하지 않는다.
--   * 신청 전 달성자의 과거 순서는 증명할 수 없으므로 소급 선정(백필)은 하지 않는다. 이 SQL 적용 후의 활동부터 판정한다.
--   * 특별명예: 선정 규칙(가중치·동점·표시 기간·회수)이 미확정이라 확정(수여) 함수는 만들지 않는다. 연도별 수상 기록 테이블(연 10명·중복 차단 제약)과
--     관리자 전용 연간 원자료 조회만 제공한다. 기존 일반 등급 계산·승급 조건·RLS 는 변경하지 않는다.

-- ---------------------------------------------------------------------------------------------
-- 1. 테이블 (클라이언트 직접 접근 불가)
-- ---------------------------------------------------------------------------------------------
-- 탈퇴해도 칭호 기록과 순번은 남는다(user_id 만 비운다). 순번은 재사용하지 않는다.
create table public.member_honor_founders (
  seq smallint primary key check (seq between 1 and 30),
  user_id uuid unique references auth.users (id) on delete set null,
  qualified_at timestamptz not null default now(),
  post_count integer not null,
  comment_count integer not null,
  posts_24h integer not null,
  comments_24h integer not null,
  created_at timestamptz not null default now()
);

create table public.member_honor_special_awards (
  id bigint generated always as identity primary key,
  award_year smallint not null check (award_year between 2000 and 2100),
  user_id uuid references auth.users (id) on delete set null,
  awarded_by uuid references auth.users (id) on delete set null,
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  unique (award_year, user_id)
);

alter table public.member_honor_founders enable row level security;
alter table public.member_honor_special_awards enable row level security;
revoke all on table public.member_honor_founders, public.member_honor_special_awards from public, anon, authenticated;

-- 연도별 최대 10명. 같은 연도의 동시 삽입은 연도별 advisory lock 으로 직렬화한다.
create function public.member_honor_special_cap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $f$
begin
  perform pg_advisory_xact_lock(hashtextextended('midhigh_honor_special:' || new.award_year::text, 0));
  if (select count(*) from public.member_honor_special_awards a where a.award_year = new.award_year) >= 10 then
    raise exception 'honor_special_year_full' using errcode = '23514';
  end if;
  return new;
end
$f$;

create trigger member_honor_special_cap
  before insert on public.member_honor_special_awards
  for each row execute function public.member_honor_special_cap();

-- ---------------------------------------------------------------------------------------------
-- 2. 창립 명예 판정(내부 전용). 이미 보유했거나 30명이 찼거나 조건 미달이면 아무것도 하지 않는다.
-- ---------------------------------------------------------------------------------------------
create function public.member_honor_founder_check(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $f$
declare
  m record;
  v_seq integer;
  v_posts_24h integer;
  v_comments_24h integer;
begin
  if p_user_id is null then
    return false;
  end if;
  if exists (select 1 from public.member_honor_founders f where f.user_id = p_user_id) then
    return false;
  end if;
  if (select count(*) from public.member_honor_founders) >= 30 then
    return false;
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = p_user_id and pr.verification_status = 'approved') then
    return false;
  end if;

  select * into m from public.member_level_metrics(p_user_id);
  if m.post_count < 20 or m.comment_count < 100 then
    return false;
  end if;

  -- 선정 순번은 전역 락 안에서만 부여한다. 락 획득 후 보유 여부·인원을 다시 확인한다.
  perform pg_advisory_xact_lock(hashtextextended('midhigh_honor_founder', 0));
  if exists (select 1 from public.member_honor_founders f where f.user_id = p_user_id) then
    return false;
  end if;
  select coalesce(max(f.seq), 0) + 1 into v_seq from public.member_honor_founders f;
  if v_seq > 30 then
    return false;
  end if;

  -- 도배 검토용 근거: 달성 직전 24시간의 활동량(같은 기준의 유효 활동)
  select count(*)::integer into v_posts_24h from public.posts p
    where p.author_id = p_user_id and p.board_type in ('free', 'welcome', 'question')
      and p.moderation_hidden_at is null and p.created_at > now() - interval '24 hours';
  select count(*)::integer into v_comments_24h from public.comments c
    join public.posts cp on cp.id = c.post_id
    where c.author_id = p_user_id and cp.board_type in ('free', 'welcome', 'question')
      and cp.moderation_hidden_at is null and c.moderation_hidden_at is null
      and c.created_at > now() - interval '24 hours';

  insert into public.member_honor_founders (seq, user_id, qualified_at, post_count, comment_count, posts_24h, comments_24h)
  values (v_seq, p_user_id, now(), m.post_count, m.comment_count, v_posts_24h, v_comments_24h)
  on conflict do nothing;
  return found;
end
$f$;

-- STEP 61-1 활동 트리거 함수에 창립 명예 판정을 덧붙인다(새 트리거 없음). 두 단계는 서로의 오류에 영향을 받지 않고, 어느 쪽 오류도 글·댓글 저장을 막지 않는다.
create or replace function public.member_level_trg_author()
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
  begin
    perform public.member_honor_founder_check(new.author_id);
  exception when others then
    null;
  end;
  return null;
end
$f$;

-- ---------------------------------------------------------------------------------------------
-- 3. 공개 조회: 승인 회원 호출자에게 승인 회원의 창립 명예 보유 여부만(순번·달성 시각·활동량은 반환하지 않는다). 특별명예는 표시 정책 미확정이라 반환하지 않는다.
-- ---------------------------------------------------------------------------------------------
create function public.member_honors_get(p_user_ids uuid[])
returns table (user_id uuid, honor text)
language plpgsql
stable
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'member_honor_login_required' using errcode = '28000';
  end if;
  if p_user_ids is null then
    return;
  end if;
  if cardinality(p_user_ids) > 100 then
    raise exception 'member_honor_invalid_user_ids' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles me where me.id = v_uid and me.verification_status = 'approved') then
    return;
  end if;

  return query
  select f.user_id, 'founder'::text
  from public.member_honor_founders f
  join public.profiles pr on pr.id = f.user_id and pr.verification_status = 'approved'
  where f.user_id = any (p_user_ids);
end
$f$;

-- ---------------------------------------------------------------------------------------------
-- 4. 관리자 조회(읽기 전용): 창립 명예 현황·근거, 특별명예 수상 기록, 연간 활동 원자료
-- ---------------------------------------------------------------------------------------------
create function public.admin_honor_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'honor_admin_only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'founder_limit', 30,
    'founder_count', (select count(*) from public.member_honor_founders),
    'founders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'seq', f.seq, 'user_id', f.user_id, 'nickname', pr.nickname, 'qualified_at', f.qualified_at,
        'post_count', f.post_count, 'comment_count', f.comment_count,
        'posts_24h', f.posts_24h, 'comments_24h', f.comments_24h,
        'current_post_count', cur.post_count, 'current_comment_count', cur.comment_count
      ) order by f.seq)
      from public.member_honor_founders f
      left join public.profiles pr on pr.id = f.user_id
      left join lateral (select * from public.member_level_metrics(f.user_id)) cur on f.user_id is not null
    ), '[]'::jsonb),
    'special_limit', 10,
    'special', coalesce((
      select jsonb_agg(jsonb_build_object(
        'award_year', s.award_year, 'user_id', s.user_id, 'nickname', pr.nickname, 'note', s.note, 'created_at', s.created_at
      ) order by s.award_year desc, s.id)
      from public.member_honor_special_awards s
      left join public.profiles pr on pr.id = s.user_id
    ), '[]'::jsonb)
  );
end
$f$;

-- 연간(KST 1/1 00:00 ~ 12/31 23:59:59) 승인 회원의 일반 활동 원자료. 점수·순위는 계산하지 않는다(p_sort 는 관리자가 고른 열 기준 표시 정렬일 뿐 순위가 아니다).
--   게시글·댓글: 작성 시각 기준 유효 활동(61-1 과 같은 조건). 좋아요: 그 해에 눌린, 본인 외 승인 회원의 유효 글 좋아요(지표 정의 미확정, 수상 확정에 사용하지 않는다).
create function public.admin_honor_annual_activity(p_year integer, p_sort text default 'posts')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
  v_from timestamptz;
  v_to timestamptz;
  v_total integer;
  v_rows jsonb;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'honor_admin_only' using errcode = '42501';
  end if;
  if p_year is null or p_year < 2000 or p_year > 2100 then
    raise exception 'honor_invalid_year' using errcode = '22023';
  end if;
  if p_sort is null or p_sort not in ('posts', 'comments', 'likes') then
    raise exception 'honor_invalid_sort' using errcode = '22023';
  end if;
  v_from := make_timestamptz(p_year, 1, 1, 0, 0, 0, 'Asia/Seoul');
  v_to := make_timestamptz(p_year + 1, 1, 1, 0, 0, 0, 'Asia/Seoul');

  with p as (
    select x.author_id as uid, count(*)::integer as n from public.posts x
    where x.board_type in ('free', 'welcome', 'question') and x.moderation_hidden_at is null
      and x.created_at >= v_from and x.created_at < v_to
    group by x.author_id
  ), c as (
    select x.author_id as uid, count(*)::integer as n from public.comments x
    join public.posts cp on cp.id = x.post_id
    where cp.board_type in ('free', 'welcome', 'question') and cp.moderation_hidden_at is null
      and x.moderation_hidden_at is null and x.created_at >= v_from and x.created_at < v_to
    group by x.author_id
  ), l as (
    select lp.author_id as uid, count(*)::integer as n from public.post_likes pl
    join public.posts lp on lp.id = pl.post_id
    join public.profiles liker on liker.id = pl.user_id and liker.verification_status = 'approved'
    where lp.board_type in ('free', 'welcome', 'question') and lp.moderation_hidden_at is null
      and pl.user_id <> lp.author_id and pl.created_at >= v_from and pl.created_at < v_to
    group by lp.author_id
  ), u as (
    select uid from p union select uid from c union select uid from l
  ), r as (
    select pr.id as uid, pr.nickname::text as nickname,
           coalesce(p.n, 0) as post_count, coalesce(c.n, 0) as comment_count, coalesce(l.n, 0) as like_count
    from u
    join public.profiles pr on pr.id = u.uid and pr.verification_status = 'approved'
    left join p on p.uid = u.uid
    left join c on c.uid = u.uid
    left join l on l.uid = u.uid
  )
  select (select count(*) from r)::integer,
         coalesce((
           select jsonb_agg(jsonb_build_object(
             'user_id', t.uid, 'nickname', t.nickname,
             'post_count', t.post_count, 'comment_count', t.comment_count, 'like_count', t.like_count
           ) order by t.sort_value desc, t.uid)
           from (
             select r2.*, case p_sort when 'comments' then r2.comment_count when 'likes' then r2.like_count else r2.post_count end as sort_value
             from r r2
             order by case p_sort when 'comments' then r2.comment_count when 'likes' then r2.like_count else r2.post_count end desc, r2.uid
             limit 100
           ) t
         ), '[]'::jsonb)
  into v_total, v_rows;

  return jsonb_build_object(
    'year', p_year,
    'period_from', v_from,
    'period_to', v_to,
    'sort', p_sort,
    'total_active', v_total,
    'rows', v_rows,
    'award_limit', 10,
    'award_count', (select count(*) from public.member_honor_special_awards s where s.award_year = p_year)
  );
end
$f$;

-- ---------------------------------------------------------------------------------------------
-- 5. EXECUTE 권한: 내부 함수는 아무에게도 열지 않고, 로그인 회원 RPC 1개와 관리자 RPC 2개(함수 안에서 관리자 재검증)만 연다.
-- ---------------------------------------------------------------------------------------------
revoke all on function public.member_honor_special_cap() from public, anon, authenticated;
revoke all on function public.member_honor_founder_check(uuid) from public, anon, authenticated;
revoke all on function public.member_level_trg_author() from public, anon, authenticated;
revoke all on function public.member_honors_get(uuid[]) from public, anon, authenticated;
revoke all on function public.admin_honor_overview() from public, anon, authenticated;
revoke all on function public.admin_honor_annual_activity(integer, text) from public, anon, authenticated;
grant execute on function public.member_honors_get(uuid[]) to authenticated;
grant execute on function public.admin_honor_overview() to authenticated;
grant execute on function public.admin_honor_annual_activity(integer, text) to authenticated;
