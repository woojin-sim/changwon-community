-- =====================================================================
-- MIDHIGH STEP 49 — 좋아요한 글 및 나의 공개 활동 (적용용 마이그레이션 SQL, 자동 실행되지 않음)
--
-- 이 파일은 저장소에 보관만 하며 어떤 스크립트도 실행하지 않습니다.
-- 적용은 사용자가 Supabase SQL Editor 에서 Part 0 -> Part A -> Part B 순서로 직접 수행합니다.
--
-- 왜 SQL 이 필요한가
--   * 작성한 공개 게시글 목록은 기존 posts 직접 조회(프로필과 같은 방식)로 충분해 SQL 이 필요 없습니다.
--   * "좋아요한 글"과 "작성한 댓글"은 post_likes / comments 를 posts 와 묶어 공개 게시판만 남긴 뒤 정확히
--     페이지 나눔해야 합니다. post_likes.post_id / comments.post_id 의 FK 는 저장소에서 확인되지 않아 PostgREST 임베드
--     조인에 기댈 수 없고, 클라이언트에서 거르면 페이지 크기·전체 개수가 어긋납니다. 그래서 읽기 전용 함수 2개만 추가합니다.
--
-- 정책
--   * 새 테이블·컬럼·인덱스·트리거·정책이 없습니다. 기존 posts / comments / post_likes / profiles 의 데이터·RLS·GRANT 는
--     변경하지 않습니다. 쓰기(INSERT/UPDATE/DELETE) 문장이 없습니다.
--   * 두 함수는 SECURITY INVOKER 입니다(search_path 고정). 호출자의 기존 RLS·권한 그대로 읽으므로 권한이 올라가지 않고,
--     기존에 볼 수 없던 행이 새로 보이지도 않습니다. (DEFINER 로 바꾸면 RLS 를 우회하게 되므로 바꾸지 마십시오.)
--       - activity_liked_posts(p_page)             : 호출자 본인이 좋아요한 공개 게시글. 대상 회원 ID 를 받지 않고
--                                                      auth.uid() 만 사용합니다(남의 좋아요 목록은 어떤 경로로도 만들 수 없음).
--       - activity_comments(p_user_id, p_page)     : 해당 회원이 공개 게시글에 작성한 댓글. 이미 모든 로그인 회원이
--                                                      읽을 수 있는 공개 댓글의 목록화일 뿐이며, STEP 51 프로필에서도 재사용합니다.
--   * 공개 게시판만: board_type 이 free / welcome / question 인 게시글(src/lib/publicBoards.ts 의 PROFILE_BOARD_TYPES 와
--     같은 값)만 포함합니다. 좋아요를 취소했거나 삭제된 글(행이 없음)은 자연히 빠집니다.
--   * 호출자는 로그인한 승인 교사(profiles.verification_status = 'approved')여야 하며, 아니면 오류입니다.
--   * 최신순: 좋아요 목록은 좋아요를 누른 시각(post_likes.created_at DESC, post_id DESC, 시각이 NULL 인 행은 맨 뒤),
--     댓글 목록은 댓글 작성 시각 내림차순(+ id 내림차순). post_likes.created_at 은 운영자가 실DB 에서 존재를 확인했습니다.
--     (같은 글에 좋아요 행이 중복돼도 글은 한 번만 나오도록 post_id 로 묶어 가장 최근 시각을 씁니다.)
--   * 10건 단위 페이지, 범위를 벗어난 페이지는 마지막 페이지로 보정하고 total_count 는 항상 전체 개수를 돌려줍니다.
--   * 익명게시판(anon_private)과 STEP 42 보안 코드는 참조하지 않습니다. 익명 글·댓글·좋아요는 public.* 테이블에 없습니다.
--
-- 확인되지 않은 전제(게이트가 검사하며, 어긋나면 적용이 중단됩니다)
--   * posts(id uuid, author_id uuid, title, board_type, created_at timestamptz),
--     comments(id uuid, post_id uuid, author_id uuid, content, created_at timestamptz),
--     post_likes(post_id uuid, user_id uuid, created_at timestamptz), profiles(id uuid, verification_status) 컬럼이 있을 것.
--   * authenticated 가 위 컬럼을 SELECT 할 수 있을 것(앱이 이미 직접 읽고 있음).
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (적용 전에 실행, 쓰기 없음)
-- =====================================================================

-- 0-1. 같은 이름의 함수가 이미 있으면 안 됨 (기대: 0행)
select p.proname, pg_get_function_identity_arguments(p.oid) as args
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('activity_liked_posts', 'activity_comments');

-- 0-2. 필요한 컬럼과 타입 (기대: 아래 15행, 타입 일치. post_likes.created_at 은 timestamp with time zone)
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and ((table_name = 'posts'      and column_name in ('id', 'author_id', 'title', 'board_type', 'created_at'))
    or (table_name = 'comments'   and column_name in ('id', 'post_id', 'author_id', 'content', 'created_at'))
    or (table_name = 'post_likes' and column_name in ('post_id', 'user_id', 'created_at'))
    or (table_name = 'profiles'   and column_name in ('id', 'verification_status')))
order by table_name, column_name;

-- 0-3. 호출 역할의 읽기 권한과 RLS (기록용: 적용 후에도 동일해야 함)
select c.relname, c.relrowsecurity as rls_enabled,
       has_table_privilege('authenticated', c.oid, 'SELECT') as auth_select,
       has_table_privilege('anon', c.oid, 'SELECT')          as anon_select
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('posts', 'comments', 'post_likes', 'profiles') order by 1;
select tablename, policyname, cmd, roles from pg_policies
where schemaname = 'public' and tablename in ('posts', 'comments', 'post_likes', 'profiles') order by 1, 2;

-- 0-4. post_likes 컬럼과 제약 (기록용: created_at 의 타입·NULL 허용 여부, FK 유무)
select column_name, data_type, is_nullable from information_schema.columns
where table_schema = 'public' and table_name = 'post_likes' order by ordinal_position;
select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid) as def from pg_constraint
where conrelid in ('public.post_likes'::regclass, 'public.comments'::regclass) and contype in ('f', 'p', 'u') order by 1, 2;

-- 0-5. 게시판 종류별 게시글 수 (기록용: 공개 허용 3종 외의 값이 있는지)
select board_type, count(*) from public.posts group by 1 order by 1;

-- 0-6. 인덱스 (기록용: 느리면 STEP 49 범위 밖에서 별도 판단)
select tablename, indexname, indexdef from pg_indexes
where schemaname = 'public' and tablename in ('posts', 'comments', 'post_likes') order by 1, 2;


-- =====================================================================
-- Part A. 적용 (단일 트랜잭션, 게이트 실패 시 전체 중단)
-- =====================================================================
begin;

do $$
declare
  v_bad text;
begin
  if to_regprocedure('auth.uid()') is null then
    raise exception 'step49 abort: auth.uid() not found';
  end if;
  if to_regclass('public.posts') is null or to_regclass('public.comments') is null
     or to_regclass('public.post_likes') is null or to_regclass('public.profiles') is null then
    raise exception 'step49 abort: public.posts / comments / post_likes / profiles not found';
  end if;

  select string_agg(want.t || '.' || want.c || ' (' || want.ty || ')', ', ') into v_bad
  from (values
    ('posts', 'id', 'uuid'), ('posts', 'author_id', 'uuid'), ('posts', 'title', 'text'),
    ('posts', 'board_type', 'text'), ('posts', 'created_at', 'timestamp with time zone'),
    ('comments', 'id', 'uuid'), ('comments', 'post_id', 'uuid'), ('comments', 'author_id', 'uuid'),
    ('comments', 'content', 'text'), ('comments', 'created_at', 'timestamp with time zone'),
    ('post_likes', 'post_id', 'uuid'), ('post_likes', 'user_id', 'uuid'),
    ('post_likes', 'created_at', 'timestamp with time zone'),
    ('profiles', 'id', 'uuid'), ('profiles', 'verification_status', 'text')
  ) as want (t, c, ty)
  where not exists (
    select 1 from information_schema.columns ic
    where ic.table_schema = 'public' and ic.table_name = want.t and ic.column_name = want.c
      and (ic.data_type = want.ty or (want.ty = 'text' and ic.data_type in ('text', 'character varying')))
  );
  if v_bad is not null then
    raise exception 'step49 abort: unexpected columns/types: %', v_bad;
  end if;

  -- 함수가 호출자 권한으로 읽으므로 authenticated 가 실제로 읽을 수 있어야 한다.
  if not (has_column_privilege('authenticated', 'public.posts', 'board_type', 'SELECT')
          and has_column_privilege('authenticated', 'public.posts', 'created_at', 'SELECT')
          and has_column_privilege('authenticated', 'public.comments', 'content', 'SELECT')
          and has_column_privilege('authenticated', 'public.post_likes', 'user_id', 'SELECT')
          and has_column_privilege('authenticated', 'public.post_likes', 'created_at', 'SELECT')
          and has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'SELECT')) then
    raise exception 'step49 abort: authenticated cannot SELECT the required columns';
  end if;
  -- 회원이 스스로 교사 인증 상태를 바꿀 수 있으면 승인 게이트가 무의미해지므로 중단
  if has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE')
     or has_column_privilege('anon', 'public.profiles', 'verification_status', 'UPDATE') then
    raise exception 'step49 abort: anon/authenticated can UPDATE profiles.verification_status';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('activity_liked_posts', 'activity_comments')
  ) then
    raise exception 'step49 abort: public.activity_* functions already exist';
  end if;
end
$$;

-- A-1. 내가 좋아요한 공개 게시글 (auth.uid() 만 사용: 대상 회원 ID 를 받지 않음)
create function public.activity_liked_posts(p_page integer)
returns table (
  post_id         uuid,
  title           text,
  board_type      text,
  liked_at        timestamptz,
  author_id       uuid,
  total_count     bigint
)
language plpgsql
stable
security invoker
set search_path = ''
as $f$
declare
  v_uid   uuid := auth.uid();
  v_page  integer := coalesce(p_page, 1);
  v_total bigint;
begin
  if v_uid is null then
    raise exception 'activity_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'activity_teacher_required' using errcode = '42501';
  end if;
  if v_page < 1 or v_page > 10000 then
    raise exception 'activity_invalid_page' using errcode = '22023';
  end if;

  select count(*) into v_total
  from (select pl.post_id, max(pl.created_at) as liked_at
        from public.post_likes pl where pl.user_id = v_uid group by pl.post_id) pl
  join public.posts p on p.id = pl.post_id
  where p.board_type in ('free', 'welcome', 'question');

  v_page := least(v_page, greatest(1, ceil(v_total / 10.0)::integer));

  return query
  select p.id, p.title::text, p.board_type::text, pl.liked_at, p.author_id, v_total
  from (select pl.post_id, max(pl.created_at) as liked_at
        from public.post_likes pl where pl.user_id = v_uid group by pl.post_id) pl
  join public.posts p on p.id = pl.post_id
  where p.board_type in ('free', 'welcome', 'question')
  order by pl.liked_at desc nulls last, pl.post_id desc
  limit 10 offset (v_page - 1) * 10;
end
$f$;

-- A-2. 회원이 공개 게시글에 작성한 댓글 (내 공간·STEP 51 프로필 공용)
create function public.activity_comments(p_user_id uuid, p_page integer)
returns table (
  comment_id  uuid,
  post_id     uuid,
  content     text,
  created_at  timestamptz,
  post_title  text,
  board_type  text,
  total_count bigint
)
language plpgsql
stable
security invoker
set search_path = ''
as $f$
declare
  v_uid   uuid := auth.uid();
  v_page  integer := coalesce(p_page, 1);
  v_total bigint;
begin
  if v_uid is null then
    raise exception 'activity_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'activity_teacher_required' using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'activity_invalid_user' using errcode = '22023';
  end if;
  if v_page < 1 or v_page > 10000 then
    raise exception 'activity_invalid_page' using errcode = '22023';
  end if;

  select count(*) into v_total
  from public.comments c
  join public.posts p on p.id = c.post_id
  where c.author_id = p_user_id and p.board_type in ('free', 'welcome', 'question');

  v_page := least(v_page, greatest(1, ceil(v_total / 10.0)::integer));

  return query
  select c.id, c.post_id, left(coalesce(c.content, '')::text, 200), c.created_at, p.title::text, p.board_type::text, v_total
  from public.comments c
  join public.posts p on p.id = c.post_id
  where c.author_id = p_user_id and p.board_type in ('free', 'welcome', 'question')
  order by c.created_at desc, c.id desc
  limit 10 offset (v_page - 1) * 10;
end
$f$;

-- A-3. 실행 권한: 로그인 회원만 (anon 과 PUBLIC 은 회수)
revoke all on function public.activity_liked_posts(integer) from public, anon, authenticated;
revoke all on function public.activity_comments(uuid, integer) from public, anon, authenticated;
grant execute on function public.activity_liked_posts(integer) to authenticated;
grant execute on function public.activity_comments(uuid, integer) to authenticated;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (적용 후 실행, 쓰기 없음)
-- =====================================================================

-- B-1. 함수 속성 (기대: 2행, security_definer=false, stable, search_path 고정, anon_exec=false, auth_exec=true)
select p.proname,
       p.prosecdef as security_definer,
       p.provolatile as volatility,
       p.proconfig as config,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       pg_get_function_result(p.oid) as returns
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('activity_liked_posts', 'activity_comments') order by 1;

-- B-2. 요약 (기대: functions=2, definer_functions=0, anon_exec=0, auth_exec=2, liked_at_returned=1)
select count(*) as functions,
       count(*) filter (where p.prosecdef) as definer_functions,
       count(*) filter (where has_function_privilege('anon', p.oid, 'EXECUTE')) as anon_exec,
       count(*) filter (where has_function_privilege('authenticated', p.oid, 'EXECUTE')) as auth_exec,
       count(*) filter (where p.proname = 'activity_liked_posts'
                          and pg_get_function_result(p.oid) like '%liked_at timestamp with time zone%'
                          and pg_get_function_result(p.oid) not like '%post_created_at%') as liked_at_returned
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('activity_liked_posts', 'activity_comments');

-- B-3. 기존 RLS/정책이 Part 0-3 과 동일 (기대: 동일), 새 정책·테이블 없음
select tablename, policyname, cmd from pg_policies
where schemaname = 'public' and tablename in ('posts', 'comments', 'post_likes', 'profiles') order by 1, 2;

-- B-4. 게시 범위 (기대: 0행 — 이 STEP 은 Realtime 과 무관)
select schemaname, tablename from pg_publication_tables
where pubname = 'supabase_realtime' and tablename in ('activity_liked_posts', 'activity_comments');


-- =====================================================================
-- Part C. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 읽기 전용 함수 2개만 삭제합니다. 데이터·테이블·정책은 건드리지 않으므로 데이터 손실이 없습니다.
-- 클라이언트의 "나의 활동" 화면은 함수가 없으면 오류 안내를 보여주며(작성한 게시글 탭은 영향 없음), 다시 적용하면 복구됩니다.
-- =====================================================================
-- begin;
-- drop function if exists public.activity_comments(uuid, integer);
-- drop function if exists public.activity_liked_posts(integer);
-- commit;
