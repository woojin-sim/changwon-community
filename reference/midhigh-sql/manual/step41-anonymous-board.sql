-- =====================================================================
-- MIDHIGH STEP 41 - 익명게시판 (교사 인증 회원 전용) 통합 적용안
--
-- 상태: 작성만 완료. 운영 Supabase에는 적용하지 않았습니다. (사용자 승인 전 실행 금지)
--
-- 구조 요약
--   * 작성자 매핑·익명 글·익명 댓글은 모두 비공개 스키마 anon_private 에 둡니다.
--     이 스키마는 PostgREST 노출 대상이 아니며 anon/authenticated 에 USAGE·테이블 권한을 주지 않습니다.
--   * 기존 public.posts / comments / post_likes / follows 와 그 RLS·GRANT·트리거는 변경하지 않습니다.
--   * 클라이언트는 public.anon_* RPC(SECURITY DEFINER, search_path='')만 호출할 수 있습니다.
--     반환 컬럼에는 작성자 식별값(author_id/user_id/매핑 키 등)이 없고 파생 값(is_mine, author_label)만 있습니다.
--   * 교사 인증 판정: public.profiles.verification_status = 'approved'
--     (실DB 사전 점검 확인: 컬럼 존재, 실제 승인 값 'approved', authenticated 의 해당 컬럼 직접 UPDATE 권한 없음.
--      승인은 SECURITY DEFINER 관리자 RPC public.review_teacher_request(uuid,text) 만 수행하며
--      anon/authenticated 에 EXECUTE 가 없으므로 이 SQL 은 그 권한을 건드리지 않습니다.)
--   * 좋아요는 이번 단계에서 제공하지 않습니다(공개 post_likes 와 연결 금지).
--   * 첨부파일은 제공하지 않습니다(첨부 URL 이 식별 경로가 될 수 있음).
--
-- 실DB 사전 점검에서 확인된 사실 (적용 대상 환경)
--   회원 6명 전원 pending / 적용 역할 postgres(BYPASSRLS=true) / public.anon_* 함수 0개 / anon_private 없음 /
--   publication supabase_realtime: puballtables=false, 등록 테이블·스키마 0개.
--
-- 게이트와 한계 (Part A-0)
--   * 게이트는 '적용 시점'의 상태만 검사합니다. 적용 이후 누군가 anon_private 를 Exposed schemas 에 추가하거나
--     테이블을 publication 에 등록하면 막지 못합니다 -> 적용 후 Part B-1, B-5b 로 재확인하십시오.
--   * Dashboard 의 Exposed schemas 는 SQL 로 완전히 확인할 수 없습니다(authenticator 의 pgrst.db_schemas 설정만 검사).
--     Dashboard > API 설정에서 anon_private 가 없는지 눈으로 확인하십시오. 노출되더라도 USAGE·테이블 권한이
--     없어 접근은 거부되지만(심층 방어), 노출 자체를 허용하지 마십시오.
--   * SQL Editor 는 JWT 없이 postgres 로 실행되므로 auth.uid() 가 NULL 입니다. RPC 동작 시험은 SQL Editor 가
--     아니라 승인된 계정의 앱 세션으로만 가능합니다(Part B 는 함수를 호출하지 않는 카탈로그 점검입니다).
--   * Part 0 / B 는 쿼리가 여러 개이므로 SQL Editor 에서 하나씩 실행해야 결과가 모두 보입니다.
--
-- 실행 순서
--   Part 0  읽기 전용 사전 점검  (먼저 단독 실행, 결과 확인)
--   Part A  적용 (BEGIN ... COMMIT, 한 번에 실행)
--   Part B  읽기 전용 사후 검증
--   Part C  롤백 (주석 처리됨, 데이터 손실 경고 참고)
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (변경 없음)
-- =====================================================================

-- 0-1. 이미 같은 이름의 객체가 있는지 (모두 0/false 여야 함)
select
  exists (select 1 from pg_namespace where nspname = 'anon_private')                         as schema_exists,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'anon\_%' escape '\')                      as public_anon_functions;

-- 0-2. 교사 인증 상태 값 확인 ('approved' 가 실제 승인 값이어야 함)
select verification_status, count(*) from public.profiles group by 1 order by 1;

-- 0-3. 승인 값 근거: 관리자 RPC 정의에서 승인 값 확인 (실DB 확인: SECURITY DEFINER, postgres 소유, anon/authenticated EXECUTE 없음)
select pg_get_functiondef(p.oid)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'review_teacher_request';
select p.oid::regprocedure as fn, p.prosecdef as secdef, pg_get_userbyid(p.proowner) as owner,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'review_teacher_request';

-- 0-4. profiles 컬럼 존재 및 profiles RLS (일반 회원은 본인 행만 SELECT 가능해야 함)
select column_name, data_type from information_schema.columns
where table_schema = 'public' and table_name = 'profiles' and column_name in ('id', 'verification_status');
select policyname, cmd, qual from pg_policies where schemaname = 'public' and tablename = 'profiles';

-- 0-5. 현재 posts SELECT 정책 (익명 글을 posts 에 두지 않는 근거: 인증 회원 전체 조회 허용 여부)
select policyname, cmd, roles, qual from pg_policies where schemaname = 'public' and tablename = 'posts';

-- 0-6. 새 스키마가 PostgREST 노출 대상이 아님을 확인 (Dashboard > API > Exposed schemas 에 anon_private 없어야 함)
select rolname, rolconfig from pg_roles where rolname = 'authenticator';

-- 0-7. 함수 소유자로 쓸 역할(Supabase SQL Editor 기본: postgres)과 BYPASSRLS 확인
select current_user, rolbypassrls from pg_roles where rolname = current_user;

-- 0-8. 교사 인증 상태를 일반 회원이 스스로 바꿀 수 없어야 함 (기대: self_can_update_status = false, 회원 UPDATE 정책 없음 또는 해당 컬럼 제외)
--      true 이면 누구나 스스로 approved 로 바꿔 익명게시판에 진입할 수 있으므로 적용 전에 반드시 해결해야 합니다.
select has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE') as self_can_update_status,
       has_table_privilege('authenticated', 'public.profiles', 'UPDATE')                         as table_update_priv;
select policyname, cmd, qual, with_check from pg_policies
where schemaname = 'public' and tablename = 'profiles' and cmd in ('UPDATE', 'ALL');

-- 0-9. Realtime/논리 복제 게시(publication)에 비공개 스키마가 포함되지 않는지 (기대: puballtables = false 이거나 해당 게시 없음)
select pubname, puballtables from pg_publication;
select p.pubname, pt.schemaname, pt.tablename from pg_publication p
  left join pg_publication_tables pt on pt.pubname = p.pubname;

-- 0-9b. 교사 인증 상태를 바꿀 수 있는 다른 경로 (기대: review_teacher_request 외에 authenticated EXECUTE 가능한 함수 없음, profiles 트리거 검토)
select p.proname, p.prosecdef as secdef, has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       pg_get_userbyid(p.proowner) as owner
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosrc ilike '%verification_status%' order by 1;
select tgname, tgenabled, pg_get_triggerdef(t.oid) from pg_trigger t
where t.tgrelid = 'public.profiles'::regclass and not t.tgisinternal;

-- 0-10. 문장 감사·로깅 확장 (함수 내부 매핑 INSERT 가 로그에 남는지 판단용)
select extname from pg_extension where extname in ('pgaudit', 'pg_stat_statements', 'supautils');
show log_statement;


-- =====================================================================
-- Part A. 적용 (한 트랜잭션)
-- =====================================================================
begin;

-- A-0. 게이트: 필요한 선행 객체가 없으면 중단, 이미 적용돼 있으면 중복 적용 방지
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'verification_status'
  ) then
    raise exception 'step41 abort: public.profiles.verification_status not found';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'id'
  ) then
    raise exception 'step41 abort: public.profiles.id not found';
  end if;
  -- 회원이 스스로 교사 인증 상태를 바꿀 수 있으면 게이트(approved)가 무의미해지므로 중단
  if has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE')
     or has_column_privilege('anon', 'public.profiles', 'verification_status', 'UPDATE') then
    raise exception 'step41 abort: anon/authenticated can UPDATE profiles.verification_status';
  end if;
  if to_regprocedure('auth.uid()') is null then
    raise exception 'step41 abort: auth.uid() not found';
  end if;
  -- 매핑 테이블이 auth.users 를 참조하므로 적용 역할에 REFERENCES 권한 필요
  if not has_table_privilege(current_user, 'auth.users', 'REFERENCES') then
    raise exception 'step41 abort: current role cannot REFERENCE auth.users';
  end if;
  -- FOR ALL TABLES 게시가 있으면 새 테이블이 자동으로 복제·Realtime 대상이 될 수 있음
  if exists (select 1 from pg_publication where puballtables) then
    raise exception 'step41 abort: a FOR ALL TABLES publication exists';
  end if;
  -- PostgREST 노출 스키마 설정(authenticator 역할 설정)에 anon_private 가 있으면 중단
  if exists (
    select 1 from pg_roles r, unnest(coalesce(r.rolconfig, '{}'::text[])) cfg
    where r.rolname = 'authenticator' and cfg like 'pgrst.db\_schemas=%' escape '\' and cfg ~ '\yanon_private\y'
  ) then
    raise exception 'step41 abort: anon_private is listed in pgrst.db_schemas';
  end if;
  if exists (select 1 from pg_namespace where nspname = 'anon_private') then
    raise exception 'step41 abort: schema anon_private already exists';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'anon\_%' escape '\'
  ) then
    raise exception 'step41 abort: public.anon_* functions already exist';
  end if;
end
$$;

-- A-1. 비공개 스키마: 일반 역할 접근 차단
create schema anon_private;
revoke all on schema anon_private from public;
revoke all on schema anon_private from anon, authenticated;

-- A-2. 익명 글 (작성자 컬럼 없음)
create table anon_private.posts (
  id          bigint generated always as identity primary key,
  category    text        not null,
  title       text        not null,
  content     text        not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint anon_posts_category_check check (category in ('free', 'worry', 'question')),
  constraint anon_posts_title_check    check (char_length(btrim(title)) between 1 and 100),
  constraint anon_posts_content_check  check (char_length(btrim(content)) between 1 and 5000)
);

-- A-3. 글 작성자 매핑 (비공개)
create table anon_private.post_authors (
  post_id    bigint primary key references anon_private.posts (id) on delete cascade,
  author_id  uuid   not null references auth.users (id) on delete cascade
);

-- A-4. 익명 댓글 (작성자 컬럼 없음)
create table anon_private.comments (
  id          bigint generated always as identity primary key,
  post_id     bigint      not null references anon_private.posts (id) on delete cascade,
  content     text        not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint anon_comments_content_check check (char_length(btrim(content)) between 1 and 1000)
);

-- A-5. 댓글 작성자 매핑 (비공개)
create table anon_private.comment_authors (
  comment_id bigint primary key references anon_private.comments (id) on delete cascade,
  author_id  uuid   not null references auth.users (id) on delete cascade
);

-- A-6. 게시글 범위 익명 번호 (게시글별로만 유효, 다른 글과 대응 관계 없음)
create table anon_private.comment_aliases (
  post_id    bigint  not null references anon_private.posts (id) on delete cascade,
  author_id  uuid    not null references auth.users (id) on delete cascade,
  alias_no   integer not null,
  primary key (post_id, author_id),
  constraint anon_alias_no_check check (alias_no >= 1),
  constraint anon_alias_unique unique (post_id, alias_no)
);

create index anon_posts_category_id_idx    on anon_private.posts (category, id desc);
create index anon_comments_post_id_idx     on anon_private.comments (post_id, id);
create index anon_post_authors_author_idx  on anon_private.post_authors (author_id);
create index anon_comment_authors_author_idx on anon_private.comment_authors (author_id);

-- A-7. RLS 활성화 (정책 없음 = 일반 역할 전면 거부). 소유자(함수 실행 주체)만 접근.
alter table anon_private.posts            enable row level security;
alter table anon_private.post_authors     enable row level security;
alter table anon_private.comments         enable row level security;
alter table anon_private.comment_authors  enable row level security;
alter table anon_private.comment_aliases  enable row level security;

revoke all on all tables    in schema anon_private from public, anon, authenticated;
revoke all on all sequences in schema anon_private from public, anon, authenticated;

-- A-8. 인증·권한 헬퍼 (교사 인증 회원만 통과, 오류 메시지에 식별 정보 없음)
create function anon_private.require_teacher()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'anon_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr
    where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'anon_teacher_required' using errcode = '42501';
  end if;
  return v_uid;
end
$$;
revoke all on function anon_private.require_teacher() from public, anon, authenticated;

-- A-9. 글 목록 (검색·분류·10건 페이지네이션). 반환 컬럼에 작성자 식별값 없음.
create function public.anon_list_posts(
  p_category text default null,
  p_query    text default null,
  p_page     integer default 1
)
returns table (
  id            bigint,
  category      text,
  title         text,
  excerpt       text,
  created_at    timestamptz,
  comment_count bigint,
  is_mine       boolean,
  total_count   bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := anon_private.require_teacher();
  v_page  integer := greatest(coalesce(p_page, 1), 1);
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_like  text;
begin
  if p_category is not null and p_category not in ('free', 'worry', 'question') then
    raise exception 'anon_invalid_category' using errcode = '22023';
  end if;
  -- offset 계산의 정수 오버플로·비정상적으로 큰 offset 방지 (조용히 보정하지 않고 거부)
  if v_page > 10000 then
    raise exception 'anon_invalid_page' using errcode = '22023';
  end if;
  if v_query is not null then
    if char_length(v_query) > 100 then
      raise exception 'anon_invalid_query' using errcode = '22023';
    end if;
    v_like := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  return query
  select
    ap.id,
    ap.category,
    ap.title,
    left(ap.content, 120),
    ap.created_at,
    (select count(*) from anon_private.comments ac where ac.post_id = ap.id),
    exists (select 1 from anon_private.post_authors pa where pa.post_id = ap.id and pa.author_id = v_uid),
    count(*) over ()
  from anon_private.posts ap
  where (p_category is null or ap.category = p_category)
    and (v_like is null or ap.title ilike v_like or ap.content ilike v_like)
  order by ap.id desc
  limit 10 offset (v_page - 1) * 10;
end
$$;

-- A-10. 글 상세
create function public.anon_get_post(p_post_id bigint)
returns table (
  id         bigint,
  category   text,
  title      text,
  content    text,
  created_at timestamptz,
  updated_at timestamptz,
  is_mine    boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := anon_private.require_teacher();
begin
  return query
  select
    ap.id, ap.category, ap.title, ap.content, ap.created_at, ap.updated_at,
    exists (select 1 from anon_private.post_authors pa where pa.post_id = ap.id and pa.author_id = v_uid)
  from anon_private.posts ap
  where ap.id = p_post_id;
end
$$;

-- A-11. 글 작성 (반환: 새 글 id 만)
create function public.anon_create_post(p_category text, p_title text, p_content text)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := anon_private.require_teacher();
  v_id  bigint;
begin
  if p_category is null or p_category not in ('free', 'worry', 'question') then
    raise exception 'anon_invalid_category' using errcode = '22023';
  end if;
  insert into anon_private.posts (category, title, content)
  values (p_category, btrim(p_title), btrim(p_content))
  returning anon_private.posts.id into v_id;
  insert into anon_private.post_authors (post_id, author_id) values (v_id, v_uid);
  return v_id;
end
$$;

-- A-12. 글 수정 (본인만). 타인 글/없는 글은 같은 오류로 응답(존재 여부 탐지 방지).
create function public.anon_update_post(p_post_id bigint, p_category text, p_title text, p_content text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := anon_private.require_teacher();
  v_rows integer;
begin
  if p_category is null or p_category not in ('free', 'worry', 'question') then
    raise exception 'anon_invalid_category' using errcode = '22023';
  end if;
  update anon_private.posts ap
     set category = p_category, title = btrim(p_title), content = btrim(p_content), updated_at = now()
   where ap.id = p_post_id
     and exists (select 1 from anon_private.post_authors pa where pa.post_id = ap.id and pa.author_id = v_uid);
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'anon_not_found_or_forbidden' using errcode = '42501';
  end if;
end
$$;

-- A-13. 글 삭제 (본인만, 댓글·매핑 연쇄 삭제)
create function public.anon_delete_post(p_post_id bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := anon_private.require_teacher();
  v_rows integer;
begin
  delete from anon_private.posts ap
   where ap.id = p_post_id
     and exists (select 1 from anon_private.post_authors pa where pa.post_id = ap.id and pa.author_id = v_uid);
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'anon_not_found_or_forbidden' using errcode = '42501';
  end if;
end
$$;

-- A-14. 댓글 목록: '게시글 작성자' / '익명N'. 내부 ID·매핑 키 미반환.
create function public.anon_list_comments(p_post_id bigint)
returns table (
  id           bigint,
  content      text,
  created_at   timestamptz,
  updated_at   timestamptz,
  author_label text,
  is_mine      boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := anon_private.require_teacher();
begin
  return query
  select
    ac.id,
    ac.content,
    ac.created_at,
    ac.updated_at,
    case
      when ca.author_id is not null and ca.author_id = pa.author_id then '게시글 작성자'
      else '익명' || coalesce(al.alias_no::text, '?')
    end,
    coalesce(ca.author_id = v_uid, false)
  from anon_private.comments ac
  -- 탈퇴(auth.users 삭제)로 매핑 행이 사라져도 댓글이 목록에서 사라지지 않도록 left join
  left join anon_private.comment_authors ca on ca.comment_id = ac.id
  left join anon_private.post_authors pa on pa.post_id = ac.post_id
  left join anon_private.comment_aliases al on al.post_id = ac.post_id and al.author_id = ca.author_id
  where ac.post_id = p_post_id
  order by ac.id asc;
end
$$;

-- A-15. 댓글 작성: 글 행을 잠근 뒤 익명 번호 부여(동시 작성 시 번호 중복 방지)
create function public.anon_create_comment(p_post_id bigint, p_content text)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := anon_private.require_teacher();
  v_locked  bigint;
  v_is_post_author boolean;
  v_next    integer;
  v_id      bigint;
begin
  select ap.id into v_locked from anon_private.posts ap where ap.id = p_post_id for update;
  if v_locked is null then
    raise exception 'anon_not_found_or_forbidden' using errcode = '42501';
  end if;

  select exists (
    select 1 from anon_private.post_authors pa where pa.post_id = p_post_id and pa.author_id = v_uid
  ) into v_is_post_author;

  if not v_is_post_author
     and not exists (
       select 1 from anon_private.comment_aliases al where al.post_id = p_post_id and al.author_id = v_uid
     ) then
    select coalesce(max(al.alias_no), 0) + 1 into v_next
      from anon_private.comment_aliases al where al.post_id = p_post_id;
    insert into anon_private.comment_aliases (post_id, author_id, alias_no) values (p_post_id, v_uid, v_next);
  end if;

  insert into anon_private.comments (post_id, content) values (p_post_id, btrim(p_content))
  returning anon_private.comments.id into v_id;
  insert into anon_private.comment_authors (comment_id, author_id) values (v_id, v_uid);
  return v_id;
end
$$;

-- A-16. 댓글 수정 (익명 구조 한정, 본인만). 공개 comments 의 수정 미지원 정책은 변경하지 않음.
create function public.anon_update_comment(p_comment_id bigint, p_content text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := anon_private.require_teacher();
  v_rows integer;
begin
  update anon_private.comments ac
     set content = btrim(p_content), updated_at = now()
   where ac.id = p_comment_id
     and exists (select 1 from anon_private.comment_authors ca where ca.comment_id = ac.id and ca.author_id = v_uid);
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'anon_not_found_or_forbidden' using errcode = '42501';
  end if;
end
$$;

-- A-17. 댓글 삭제 (본인만). 익명 번호 매핑은 유지되어 이후에도 번호가 바뀌지 않음.
create function public.anon_delete_comment(p_comment_id bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := anon_private.require_teacher();
  v_rows integer;
begin
  delete from anon_private.comments ac
   where ac.id = p_comment_id
     and exists (select 1 from anon_private.comment_authors ca where ca.comment_id = ac.id and ca.author_id = v_uid);
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'anon_not_found_or_forbidden' using errcode = '42501';
  end if;
end
$$;

-- A-18. 본인 전용 '비공개 익명 활동 관리' (p_kind: 'posts' | 'comments'). 본인 행만 반환.
create function public.anon_my_activity(p_kind text, p_page integer default 1)
returns table (
  kind        text,
  id          bigint,
  post_id     bigint,
  post_title  text,
  category    text,
  excerpt     text,
  created_at  timestamptz,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := anon_private.require_teacher();
  v_page integer := greatest(coalesce(p_page, 1), 1);
begin
  if p_kind is null or p_kind not in ('posts', 'comments') then
    raise exception 'anon_invalid_kind' using errcode = '22023';
  end if;
  if v_page > 10000 then
    raise exception 'anon_invalid_page' using errcode = '22023';
  end if;

  if p_kind = 'posts' then
    return query
    select 'posts'::text, ap.id, ap.id, ap.title, ap.category, left(ap.content, 120), ap.created_at,
           count(*) over ()
    from anon_private.posts ap
    join anon_private.post_authors pa on pa.post_id = ap.id
    where pa.author_id = v_uid
    order by ap.id desc
    limit 10 offset (v_page - 1) * 10;
  else
    return query
    select 'comments'::text, ac.id, ac.post_id, ap.title, ap.category, left(ac.content, 120), ac.created_at,
           count(*) over ()
    from anon_private.comments ac
    join anon_private.comment_authors ca on ca.comment_id = ac.id
    join anon_private.posts ap on ap.id = ac.post_id
    where ca.author_id = v_uid
    order by ac.id desc
    limit 10 offset (v_page - 1) * 10;
  end if;
end
$$;

-- A-19. EXECUTE 권한: PUBLIC/anon 제거, authenticated 만 허용 (함수 내부에서 교사 인증을 다시 검사)
revoke all on function public.anon_list_posts(text, text, integer)            from public, anon, authenticated;
revoke all on function public.anon_get_post(bigint)                           from public, anon, authenticated;
revoke all on function public.anon_create_post(text, text, text)              from public, anon, authenticated;
revoke all on function public.anon_update_post(bigint, text, text, text)      from public, anon, authenticated;
revoke all on function public.anon_delete_post(bigint)                        from public, anon, authenticated;
revoke all on function public.anon_list_comments(bigint)                      from public, anon, authenticated;
revoke all on function public.anon_create_comment(bigint, text)               from public, anon, authenticated;
revoke all on function public.anon_update_comment(bigint, text)               from public, anon, authenticated;
revoke all on function public.anon_delete_comment(bigint)                     from public, anon, authenticated;
revoke all on function public.anon_my_activity(text, integer)                 from public, anon, authenticated;

grant execute on function public.anon_list_posts(text, text, integer)         to authenticated;
grant execute on function public.anon_get_post(bigint)                        to authenticated;
grant execute on function public.anon_create_post(text, text, text)           to authenticated;
grant execute on function public.anon_update_post(bigint, text, text, text)   to authenticated;
grant execute on function public.anon_delete_post(bigint)                     to authenticated;
grant execute on function public.anon_list_comments(bigint)                   to authenticated;
grant execute on function public.anon_create_comment(bigint, text)            to authenticated;
grant execute on function public.anon_update_comment(bigint, text)            to authenticated;
grant execute on function public.anon_delete_comment(bigint)                  to authenticated;
grant execute on function public.anon_my_activity(text, integer)              to authenticated;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (모두 기대값과 일치해야 함)
-- =====================================================================

-- B-1. 일반 역할의 비공개 스키마·테이블 접근 불가 (기대: 전부 false)
select
  has_schema_privilege('anon', 'anon_private', 'USAGE')          as anon_schema_usage,
  has_schema_privilege('authenticated', 'anon_private', 'USAGE') as auth_schema_usage,
  bool_or(has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE'))          as anon_table_access,
  bool_or(has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE')) as auth_table_access
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'anon_private' and c.relkind = 'r';

-- B-2. 모든 비공개 테이블 RLS 활성 (기대: 5행, rls_enabled 전부 true)
select c.relname, c.relrowsecurity as rls_enabled
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'anon_private' and c.relkind = 'r' order by 1;

-- B-3. 정책이 하나도 없어야 함 (기대: 0행)
select * from pg_policies where schemaname = 'anon_private';

-- B-4. 공개 RPC: SECURITY DEFINER, search_path 고정, anon 실행 불가·authenticated 실행 가능
--      (기대: 10행, secdef=true, search_path_fixed=true, anon_exec=false, auth_exec=true, owner=적용 역할)
select p.proname,
       p.prosecdef as secdef,
       exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg where cfg = 'search_path=""') as search_path_fixed,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       pg_get_userbyid(p.proowner)                               as owner
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like 'anon\_%' escape '\'
order by 1;

-- B-5. 공개 RPC 반환 컬럼에 식별 컬럼명이 없어야 함 (기대: 0행)
select p.proname, a.argname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
     unnest(p.proargnames) as a(argname)
where n.nspname = 'public' and p.proname like 'anon\_%' escape '\'
  and a.argname in ('author_id', 'user_id', 'profile_id', 'owner_id', 'uid', 'alias_key', 'mapping_key', 'created_by', 'email');

-- B-5b. 비공개 테이블 소유자와 게시(publication) 포함 여부 (기대: 소유자=적용 역할, publication 0행)
select c.relname, pg_get_userbyid(c.relowner) as owner
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'anon_private' and c.relkind = 'r' order by 1;
select * from pg_publication_tables where schemaname = 'anon_private';

-- B-6. 헬퍼 함수 EXECUTE 불가 (기대: false, false)
select has_function_privilege('anon', 'anon_private.require_teacher()', 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', 'anon_private.require_teacher()', 'EXECUTE') as auth_exec;

-- B-7. 기존 공개 게시판 무변경 확인 (적용 전 Part 0-5 결과와 동일해야 함)
select policyname, cmd from pg_policies where schemaname = 'public' and tablename in ('posts', 'comments', 'post_likes') order by 1;


-- =====================================================================
-- Part C. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 경고: anon_private 스키마를 삭제하면 모든 익명 글·댓글·작성자 매핑이 영구 삭제됩니다.
--       삭제 후에는 복구할 수 없으며, 공개 게시판(posts/comments)에는 영향이 없습니다.
--       운영 데이터가 생긴 뒤에는 자동 롤백하지 말고, 사용자 공지·백업 후 수동으로 판단하십시오.
-- =====================================================================
-- begin;
-- drop function if exists public.anon_list_posts(text, text, integer);
-- drop function if exists public.anon_get_post(bigint);
-- drop function if exists public.anon_create_post(text, text, text);
-- drop function if exists public.anon_update_post(bigint, text, text, text);
-- drop function if exists public.anon_delete_post(bigint);
-- drop function if exists public.anon_list_comments(bigint);
-- drop function if exists public.anon_create_comment(bigint, text);
-- drop function if exists public.anon_update_comment(bigint, text);
-- drop function if exists public.anon_delete_comment(bigint);
-- drop function if exists public.anon_my_activity(text, integer);
-- drop schema if exists anon_private cascade;
-- commit;
