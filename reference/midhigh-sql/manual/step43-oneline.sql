-- =====================================================================
-- MIDHIGH STEP 43 — 오늘의 한 줄 (적용용 SQL, 자동 실행되지 않음)
--
-- 이 파일은 저장소에 보관만 하며 어떤 스크립트도 실행하지 않습니다.
-- 적용은 사용자가 Supabase SQL Editor 에서 Part 0 -> Part A -> Part B 순서로 직접 수행합니다.
--
-- 정책
--   * 닉네임 기반 공개 활동이며 익명게시판(anon_private)과 완전히 분리됩니다.
--   * 기존 public.posts / comments / post_likes 와 그 정책은 변경하지 않습니다.
--   * 테이블은 일반 역할(anon/authenticated) 직접 접근을 모두 막고, RPC 4개로만 접근합니다.
--   * 열람: 로그인 회원. 작성: 교사 인증(approved) 회원. 삭제: 본인 글만. 공감: 로그인 회원.
--   * 작성자·권한은 auth.uid() 로만 판정합니다(클라이언트가 보낸 사용자 ID 를 신뢰하지 않음).
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (적용 전에 실행, 쓰기 없음)
-- =====================================================================

-- 0-1. 이미 같은 이름의 객체가 있으면 안 됨 (기대: 0행)
select 'table' as kind, c.relname as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('oneline_posts', 'oneline_likes')
union all
select 'function', p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like 'oneline\_%' escape '\';

-- 0-2. 교사 인증 컬럼 존재 및 회원의 직접 수정 불가 (기대: 1행, 두 권한 모두 false)
select
  exists (select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'profiles' and column_name = 'verification_status') as has_status_col,
  has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE') as auth_can_update_status,
  has_column_privilege('anon', 'public.profiles', 'verification_status', 'UPDATE')          as anon_can_update_status;

-- 0-3. FOR ALL TABLES 게시 없음 (기대: 0행)
select pubname from pg_publication where puballtables;


-- =====================================================================
-- Part A. 적용 (단일 트랜잭션, 게이트 실패 시 전체 중단)
-- =====================================================================
begin;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'verification_status'
  ) then
    raise exception 'step43 abort: public.profiles.verification_status not found';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'id'
  ) then
    raise exception 'step43 abort: public.profiles.id not found';
  end if;
  -- 회원이 스스로 교사 인증 상태를 바꿀 수 있으면 작성 게이트가 무의미해지므로 중단
  if has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE')
     or has_column_privilege('anon', 'public.profiles', 'verification_status', 'UPDATE') then
    raise exception 'step43 abort: anon/authenticated can UPDATE profiles.verification_status';
  end if;
  if to_regprocedure('auth.uid()') is null then
    raise exception 'step43 abort: auth.uid() not found';
  end if;
  if not has_table_privilege(current_user, 'auth.users', 'REFERENCES') then
    raise exception 'step43 abort: current role cannot REFERENCE auth.users';
  end if;
  if exists (select 1 from pg_publication where puballtables) then
    raise exception 'step43 abort: a FOR ALL TABLES publication exists';
  end if;
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in ('oneline_posts', 'oneline_likes')
  ) then
    raise exception 'step43 abort: public.oneline_* tables already exist';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'oneline\_%' escape '\'
  ) then
    raise exception 'step43 abort: public.oneline_* functions already exist';
  end if;
end
$$;

-- A-1. 한 줄 글 (한 문장, 100자 이하, 줄바꿈·제어문자 불가)
create table public.oneline_posts (
  id          bigint      generated always as identity primary key,
  author_id   uuid        not null references auth.users (id) on delete cascade,
  content     text        not null,
  created_at  timestamptz not null default now(),
  constraint oneline_content_check check (
    content = btrim(content)
    and char_length(content) between 1 and 100
    and content !~ '[[:cntrl:]]'
  )
);

-- A-2. 공감 (회원당 글 하나에 1회)
create table public.oneline_likes (
  post_id     bigint      not null references public.oneline_posts (id) on delete cascade,
  user_id     uuid        not null references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (post_id, user_id)
);

create index oneline_posts_created_idx on public.oneline_posts (created_at desc, id desc);
create index oneline_posts_author_idx  on public.oneline_posts (author_id);
create index oneline_likes_user_idx    on public.oneline_likes (user_id);

-- A-3. RLS 활성화(정책 없음 = 일반 역할 전면 거부) + 기본 부여 권한 명시 회수
alter table public.oneline_posts enable row level security;
alter table public.oneline_likes enable row level security;

revoke all on table public.oneline_posts from public, anon, authenticated;
revoke all on table public.oneline_likes from public, anon, authenticated;
revoke all on sequence public.oneline_posts_id_seq from public, anon, authenticated;

-- A-4. 목록 (최신순, 10건 고정, 로그인 필요). 반환: 글 + 공감 수 + 내 공감 여부 + 내 글 여부 + 전체 건수
create function public.oneline_list(p_page integer)
returns table (
  id          bigint,
  author_id   uuid,
  content     text,
  created_at  timestamptz,
  like_count  bigint,
  liked_by_me boolean,
  is_mine     boolean,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_page integer := coalesce(p_page, 1);
begin
  if v_uid is null then
    raise exception 'oneline_login_required' using errcode = '28000';
  end if;
  if v_page < 1 or v_page > 10000 then
    raise exception 'oneline_invalid_page' using errcode = '22023';
  end if;
  return query
  select op.id,
         op.author_id,
         op.content,
         op.created_at,
         (select count(*) from public.oneline_likes ol where ol.post_id = op.id),
         exists (select 1 from public.oneline_likes ol where ol.post_id = op.id and ol.user_id = v_uid),
         op.author_id = v_uid,
         count(*) over ()
  from public.oneline_posts op
  order by op.created_at desc, op.id desc
  limit 10 offset (v_page - 1) * 10;
end
$$;

-- A-5. 작성 (교사 인증 회원만). 작성자는 auth.uid() 로만 정해진다.
create function public.oneline_create(p_content text)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_content text;
  v_id      bigint;
begin
  if v_uid is null then
    raise exception 'oneline_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr
    where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'oneline_teacher_required' using errcode = '42501';
  end if;
  v_content := btrim(p_content);
  if v_content is null or char_length(v_content) not between 1 and 100 or v_content ~ '[[:cntrl:]]' then
    raise exception 'oneline_invalid_content' using errcode = '22023';
  end if;
  insert into public.oneline_posts (author_id, content)
  values (v_uid, v_content)
  returning public.oneline_posts.id into v_id;
  return v_id;
end
$$;

-- A-6. 삭제 (본인 글만). 없는 글과 타인 글은 같은 오류로 응답(존재 여부 탐지 방지).
create function public.oneline_delete(p_post_id bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_rows integer;
begin
  if v_uid is null then
    raise exception 'oneline_login_required' using errcode = '28000';
  end if;
  delete from public.oneline_posts op
   where op.id = p_post_id and op.author_id = v_uid;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'oneline_not_found' using errcode = 'P0002';
  end if;
end
$$;

-- A-7. 공감 설정/해제 (멱등). 로그인 회원 누구나 가능.
create function public.oneline_set_like(p_post_id bigint, p_liked boolean)
returns table (like_count bigint, liked_by_me boolean)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'oneline_login_required' using errcode = '28000';
  end if;
  if p_liked is null then
    raise exception 'oneline_invalid_content' using errcode = '22023';
  end if;
  -- 공감 처리 중 글이 삭제되어 외래키 오류가 나지 않도록 글 행을 공유 잠금
  perform 1 from public.oneline_posts op where op.id = p_post_id for share;
  if not found then
    raise exception 'oneline_not_found' using errcode = 'P0002';
  end if;
  if p_liked then
    insert into public.oneline_likes (post_id, user_id) values (p_post_id, v_uid)
    on conflict (post_id, user_id) do nothing;
  else
    delete from public.oneline_likes ol where ol.post_id = p_post_id and ol.user_id = v_uid;
  end if;
  return query
  select count(*), p_liked
  from public.oneline_likes ol where ol.post_id = p_post_id;
end
$$;

-- A-8. EXECUTE 권한: PUBLIC/anon 제거, authenticated 만 허용 (함수 내부에서 로그인·교사 인증을 다시 검사)
revoke all on function public.oneline_list(integer)            from public, anon, authenticated;
revoke all on function public.oneline_create(text)             from public, anon, authenticated;
revoke all on function public.oneline_delete(bigint)           from public, anon, authenticated;
revoke all on function public.oneline_set_like(bigint, boolean) from public, anon, authenticated;

grant execute on function public.oneline_list(integer)            to authenticated;
grant execute on function public.oneline_create(text)             to authenticated;
grant execute on function public.oneline_delete(bigint)           to authenticated;
grant execute on function public.oneline_set_like(bigint, boolean) to authenticated;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (모두 기대값과 일치해야 함)
-- =====================================================================

-- B-1. 일반 역할의 테이블 직접 접근 불가 (기대: 2행, 전부 false)
select c.relname,
       has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')          as anon_access,
       has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_access
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('oneline_posts', 'oneline_likes') order by 1;

-- B-2. RLS 활성 및 정책 없음 (기대: 2행 rls_enabled=true, 정책 0행)
select c.relname, c.relrowsecurity as rls_enabled
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('oneline_posts', 'oneline_likes') order by 1;
select * from pg_policies where schemaname = 'public' and tablename in ('oneline_posts', 'oneline_likes');

-- B-3. RPC: SECURITY DEFINER, search_path 고정, anon 실행 불가, authenticated 실행 가능
--      (기대: 4행, secdef=true, search_path_fixed=true, anon_exec=false, auth_exec=true)
select p.proname,
       p.prosecdef as secdef,
       exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg where cfg = 'search_path=""') as search_path_fixed,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       pg_get_userbyid(p.proowner)                               as owner
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like 'oneline\_%' escape '\'
order by 1;

-- B-4. 게시(Realtime) 대상 아님 (기대: 0행)
select * from pg_publication_tables where schemaname = 'public' and tablename in ('oneline_posts', 'oneline_likes');

-- B-5. 기존 공개 게시판 정책 무변경 확인 (적용 전 결과와 동일해야 함)
select policyname, cmd from pg_policies where schemaname = 'public' and tablename in ('posts', 'comments', 'post_likes') order by 1;


-- =====================================================================
-- Part C. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 경고: 테이블을 삭제하면 모든 한 줄 글과 공감이 영구 삭제됩니다.
--       운영 데이터가 생긴 뒤에는 자동 롤백하지 말고 백업 후 수동으로 판단하십시오.
--       공개 게시판(posts/comments)과 익명게시판에는 영향이 없습니다.
-- =====================================================================
-- begin;
-- drop function if exists public.oneline_list(integer);
-- drop function if exists public.oneline_create(text);
-- drop function if exists public.oneline_delete(bigint);
-- drop function if exists public.oneline_set_like(bigint, boolean);
-- drop table if exists public.oneline_likes;
-- drop table if exists public.oneline_posts;
-- commit;
