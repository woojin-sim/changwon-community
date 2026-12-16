-- =====================================================================
-- MIDHIGH STEP 50 — 좋아요 개인정보 보호 (적용용 마이그레이션 SQL, 자동 실행되지 않음)
--
-- 이 파일은 저장소에 보관만 하며 어떤 스크립트도 실행하지 않습니다.
-- 적용은 운영자가 Supabase SQL Editor 에서 "구간별로 나누어" 직접 수행합니다.
--
-- 목표: 좋아요 "총개수"는 승인 교사에게 계속 공개하되, "누가 어떤 글을 좋아했는지"(post_likes 행)는 본인만 읽게 한다.
--
-- 실행 순서 (반드시 이 순서. 구간 사이에 클라이언트 배포·검증이 끼어 있음)
--   [1] Part 0  읽기 전용 사전 점검
--   [2] Part A  post_like_counts RPC 추가       (이 시점에는 기존 RLS·기존 클라이언트에 아무 영향 없음)
--   [3] Part B  RPC 사후 검증 (읽기 전용)
--   [4] ---- 클라이언트(STEP 50 코드) 배포 + 검증 ----
--             * 좋아요 수 표시, 좋아요·취소, 통합피드 인기 탭 정렬, /my-activity 좋아요 탭이 정상인지 확인
--             * 열려 있던 구버전 브라우저 탭은 새로고침 필요(구버전은 post_likes 를 직접 집계함)
--   [5] Part C  post_likes SELECT 정책을 본인 행 전용으로 교체   (4번 검증이 끝난 뒤에만!)
--   [6] Part D  RLS 사후 검증 (읽기 전용)
--   [7] Part E  롤백 (주석 처리, 필요할 때만)
--
-- 순서가 중요한 이유
--   * Part C 를 클라이언트 배포보다 먼저 실행하면 구버전 클라이언트의 직접 count 가 본인 행(0 또는 1)만 세어
--     좋아요 수·인기 정렬이 즉시 틀어집니다.
--   * 새 클라이언트를 Part A 보다 먼저 배포하면 post_like_counts 가 없어 좋아요 수 조회가 오류가 됩니다.
--
-- post_like_counts 정책
--   * SECURITY DEFINER, search_path 고정, auth.uid() 로 호출자 검증. 로그인한 승인 교사(profiles.verification_status =
--     'approved')만 호출할 수 있습니다. (비승인 로그인 회원은 이전에 보이던 좋아요 수가 오류가 됩니다. 게시판 자체가 승인 교사 전용입니다.)
--   * 입력은 게시글 id 배열 1~100개(NULL 원소·빈 배열·100개 초과는 거부). 중복 id 는 합칩니다.
--   * 공개 게시판(free / welcome / question — src/lib/publicBoards.ts 의 PROFILE_BOARD_TYPES 와 같은 값) 글만 대상입니다.
--     앱의 게시글 조회는 board_type 만 거르며 삭제·숨김·초안 컬럼이 없습니다(삭제는 실제 DELETE). DEFINER 는 posts RLS 를
--     우회하므로, Part A 게이트가 "상태 컬럼 없음 + RESTRICTIVE 정책 없음 + 로그인 회원 대상 조건 없는 SELECT 정책 있음"을
--     확인하지 못하면 적용을 중단합니다(실제 posts 정책 정의는 저장소에 없어 운영자 Part 0-9 확인이 필요).
--     그 밖의 글·없는 글은 행 자체를 돌려주지 않아 둘을 구별할 수 없으며, 클라이언트는 누락을 0 으로 처리합니다.
--   * (post_id, like_count) 만 반환합니다. 좋아요를 누른 회원 id·시각·내 좋아요 여부는 반환하지 않습니다.
--   * 실행 권한은 authenticated 에만 있으며 anon·PUBLIC 은 회수합니다.
--   * 익명게시판(anon_private)과 STEP 42 보안 코드는 참조하지 않습니다.
--
-- 변경하지 않는 것
--   * post_likes 의 INSERT / DELETE 정책(user_id = auth.uid()), 테이블·컬럼·데이터, 좋아요 알림 트리거(SECURITY DEFINER 라
--     RLS 영향 없음), STEP 49 activity_liked_posts(본인 행만 읽는 INVOKER 함수라 본인 전용 RLS 와 호환).
--   * 쓰기 문장은 Part A(함수 생성)와 Part C(정책 교체)에만 있습니다. 데이터 행은 수정·삭제하지 않습니다.
--
-- 확인되지 않은 전제(게이트가 검사하며, 어긋나면 해당 구간이 중단됩니다)
--   * 기존 SELECT 정책 이름은 운영자 보고 기준 "Authenticated users can read post likes" (USING true).
--   * post_likes(post_id uuid, user_id uuid), posts(id uuid, board_type), profiles(id uuid, verification_status) 가 있을 것.
--   * 함수 소유자(SQL Editor 의 postgres)가 RLS 를 우회할 수 있을 것(DEFINER 함수가 모든 좋아요 행을 세려면 필요).
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (적용 전에 실행, 쓰기 없음)
-- =====================================================================

-- 0-1. 같은 이름의 함수가 이미 있으면 안 됨 (기대: 0행)
select p.proname, pg_get_function_identity_arguments(p.oid) as args
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'post_like_counts';

-- 0-2. 필요한 컬럼과 타입 (기대: 아래 6행)
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and ((table_name = 'posts'      and column_name in ('id', 'board_type'))
    or (table_name = 'post_likes' and column_name in ('post_id', 'user_id'))
    or (table_name = 'profiles'   and column_name in ('id', 'verification_status')))
order by table_name, column_name;

-- 0-3. post_likes RLS 와 모든 정책 (기록용: 기대 — SELECT 정책은 "Authenticated users can read post likes" 1개뿐,
--      INSERT/DELETE 는 user_id = auth.uid(). roles 열은 롤백 시 복원 값으로 씁니다. Part C 후에도 INSERT/DELETE 는 동일해야 함)
select c.relname, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced,
       has_table_privilege('authenticated', c.oid, 'SELECT') as auth_select,
       has_table_privilege('anon', c.oid, 'SELECT')          as anon_select,
       pg_get_userbyid(c.relowner) as owner
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'post_likes';
select policyname, permissive, roles, cmd, qual, with_check
from pg_policies where schemaname = 'public' and tablename = 'post_likes' order by cmd, policyname;

-- 0-4. DEFINER 함수가 RLS 를 우회할 수 있는지 (기대: current_user 가 bypassrls 또는 superuser 이거나 테이블 소유자이고 rls_forced=false)
select current_user as me, r.rolsuper, r.rolbypassrls
from pg_roles r where r.rolname = current_user;

-- 0-5. post_likes 인덱스·제약 (기록용: post_id 로 시작하는 인덱스가 없으면 개수 집계가 느릴 수 있음 — 성능은 미검증)
select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'post_likes' order by 1;
select conname, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'public.post_likes'::regclass order by 1;

-- 0-6. 트리거와 Realtime 게시 여부 (기록용: 좋아요 알림 트리거는 DEFINER. Realtime 에 post_likes 가 있으면 RLS 가 구독에도 적용됨)
select t.tgname, p.prosecdef as fn_security_definer
from pg_trigger t join pg_proc p on p.oid = t.tgfoid
where t.tgrelid = 'public.post_likes'::regclass and not t.tgisinternal order by 1;
select schemaname, tablename from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'post_likes';

-- 0-7. post_likes 를 읽는 다른 public 함수 (기록용: INVOKER 이면서 타인 행을 읽는 함수가 있으면 Part C 후 결과가 달라짐.
--      기대: STEP 49 activity_liked_posts(INVOKER, 본인 행만) 와 알림 트리거 함수(DEFINER) 외에 의심스러운 항목 없음)
select p.proname, p.prosecdef as security_definer, pg_get_function_identity_arguments(p.oid) as args
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prokind = 'f' and p.prosrc ilike '%post_likes%' order by 1;

-- 0-8. 게시판 종류별 게시글 수 (기록용)
select board_type, count(*) from public.posts group by 1 order by 1;

-- 0-9. posts 열람 규칙 (Part A 게이트가 같은 조건을 검사함. 기대: 삭제·숨김·초안 상태 컬럼 0행, RESTRICTIVE 정책 0행,
--      PERMISSIVE SELECT 정책에 로그인 회원 대상 qual = true 가 있음. 다르면 Part A 는 중단되며 함수 조건을 먼저 재검토해야 함)
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'posts'
  and column_name in ('deleted_at', 'is_deleted', 'deleted', 'is_hidden', 'hidden', 'hidden_at', 'is_draft', 'draft',
                      'is_published', 'published', 'published_at', 'is_public', 'visibility', 'status', 'moderation_status');
select policyname, permissive, roles, cmd, qual from pg_policies where schemaname = 'public' and tablename = 'posts' order by cmd, policyname;


-- =====================================================================
-- Part A. post_like_counts RPC 추가 (단일 트랜잭션, 게이트 실패 시 전체 중단)
--   기존 RLS·클라이언트에 영향이 없는 "추가"만 합니다. 클라이언트 배포 전에 실행하십시오.
-- =====================================================================
begin;

do $$
declare
  v_bad text;
begin
  if to_regprocedure('auth.uid()') is null then
    raise exception 'step50 abort: auth.uid() not found';
  end if;
  if to_regclass('public.posts') is null or to_regclass('public.post_likes') is null
     or to_regclass('public.profiles') is null then
    raise exception 'step50 abort: public.posts / post_likes / profiles not found';
  end if;

  select string_agg(want.t || '.' || want.c || ' (' || want.ty || ')', ', ') into v_bad
  from (values
    ('posts', 'id', 'uuid'), ('posts', 'board_type', 'text'),
    ('post_likes', 'post_id', 'uuid'), ('post_likes', 'user_id', 'uuid'),
    ('profiles', 'id', 'uuid'), ('profiles', 'verification_status', 'text')
  ) as want (t, c, ty)
  where not exists (
    select 1 from information_schema.columns ic
    where ic.table_schema = 'public' and ic.table_name = want.t and ic.column_name = want.c
      and (ic.data_type = want.ty or (want.ty = 'text' and ic.data_type in ('text', 'character varying')))
  );
  if v_bad is not null then
    raise exception 'step50 abort: unexpected columns/types: %', v_bad;
  end if;

  -- 회원이 스스로 교사 인증 상태를 바꿀 수 있으면 승인 게이트가 무의미해지므로 중단
  if has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE')
     or has_column_privilege('anon', 'public.profiles', 'verification_status', 'UPDATE') then
    raise exception 'step50 abort: anon/authenticated can UPDATE profiles.verification_status';
  end if;

  -- DEFINER 함수가 RLS 를 우회해 모든 좋아요 행을 세려면 소유자가 RLS 를 우회할 수 있어야 한다.
  if not exists (
    select 1 from pg_roles r where r.rolname = current_user and (r.rolsuper or r.rolbypassrls)
  ) and not exists (
    select 1 from pg_class c where c.oid = 'public.post_likes'::regclass
      and pg_get_userbyid(c.relowner) = current_user and not c.relforcerowsecurity
  ) then
    raise exception 'step50 abort: function owner (%) cannot bypass RLS on public.post_likes', current_user;
  end if;

  -- DEFINER 함수는 posts RLS 를 우회하므로, 함수의 공개 조건(board_type 3종)이 "승인 회원이 실제로 열람할 수 있는 글"과
  -- 같다는 것이 확인될 때만 진행한다(fail-closed). 저장소에는 posts SELECT 정책의 실제 정의가 없어 여기서 직접 검사한다.
  -- (1) 삭제·숨김·초안 상태 컬럼이 있으면 board_type 만으로는 부족하므로 중단 (앱도 이런 컬럼을 쓰지 않음)
  select string_agg(ic.column_name, ', ') into v_bad
  from information_schema.columns ic
  where ic.table_schema = 'public' and ic.table_name = 'posts'
    and ic.column_name in ('deleted_at', 'is_deleted', 'deleted', 'is_hidden', 'hidden', 'hidden_at', 'is_draft', 'draft',
                           'is_published', 'published', 'published_at', 'is_public', 'visibility', 'status', 'moderation_status');
  if v_bad is not null then
    raise exception 'step50 abort: posts has visibility-state columns (%); post_like_counts must filter them like the post read rule', v_bad;
  end if;
  -- (2) posts SELECT 정책: 제한(RESTRICTIVE) 정책이 없고, 로그인 회원에게 조건 없이 허용하는 정책이 있어야 한다.
  if exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'posts'
      and permissive = 'RESTRICTIVE' and cmd in ('SELECT', 'ALL')
  ) then
    raise exception 'step50 abort: RESTRICTIVE SELECT policy exists on public.posts; review it against post_like_counts';
  end if;
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'posts'
      and permissive = 'PERMISSIVE' and cmd in ('SELECT', 'ALL')
      and (roles && array['authenticated', 'public']::name[])
      and qual in ('true', '(auth.role() = ''authenticated''::text)', '(auth.uid() IS NOT NULL)')
  ) then
    raise exception 'step50 abort: no unconditional authenticated SELECT policy on public.posts; post_like_counts could expose likes of posts the caller cannot read. Review Part 0-9';
  end if;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'post_like_counts'
  ) then
    raise exception 'step50 abort: public.post_like_counts already exists';
  end if;
end
$$;

-- A-1. 공개 게시글별 좋아요 총개수 (개수만 반환, 좋아요 누른 회원 정보는 반환하지 않음)
create function public.post_like_counts(p_post_ids uuid[])
returns table (
  post_id    uuid,
  like_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'post_like_counts_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'post_like_counts_teacher_required' using errcode = '42501';
  end if;
  if p_post_ids is null or cardinality(p_post_ids) < 1 or cardinality(p_post_ids) > 100
     or array_position(p_post_ids, null) is not null then
    raise exception 'post_like_counts_invalid_ids' using errcode = '22023';
  end if;

  return query
  select p.id, count(pl.user_id)::bigint
  from public.posts p
  left join public.post_likes pl on pl.post_id = p.id
  where p.id = any (p_post_ids)
    and p.board_type in ('free', 'welcome', 'question')
  group by p.id;
end
$f$;

-- A-2. 실행 권한: 로그인 회원만 (anon 과 PUBLIC 은 회수)
revoke all on function public.post_like_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.post_like_counts(uuid[]) to authenticated;

commit;


-- =====================================================================
-- Part B. RPC 사후 검증 (읽기 전용, Part A 직후 실행)
-- =====================================================================

-- B-1. 함수 속성 (기대: 1행, security_definer=true, stable, config 에 search_path='' , anon_exec=false, auth_exec=true)
select p.proname, p.prosecdef as security_definer, p.provolatile as volatility, p.proconfig as config,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       pg_get_function_result(p.oid) as returns
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'post_like_counts';

-- B-2. 요약 (기대: functions=1, definer_functions=1, anon_exec=0, auth_exec=1, search_path_fixed=1, returns_counts_only=1)
select count(*) as functions,
       count(*) filter (where p.prosecdef) as definer_functions,
       count(*) filter (where has_function_privilege('anon', p.oid, 'EXECUTE')) as anon_exec,
       count(*) filter (where has_function_privilege('authenticated', p.oid, 'EXECUTE')) as auth_exec,
       count(*) filter (where p.proconfig::text like '%search_path=%') as search_path_fixed,
       count(*) filter (where pg_get_function_result(p.oid) = 'TABLE(post_id uuid, like_count bigint)') as returns_counts_only
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'post_like_counts';

-- B-3. 기존 post_likes 정책이 Part 0-3 과 동일 (기대: 동일 — 이 구간은 정책을 바꾸지 않음)
select policyname, cmd, roles, qual from pg_policies where schemaname = 'public' and tablename = 'post_likes' order by cmd, policyname;

-- B-4. (선택, 승인 교사 로그인 상태의 앱 화면에서 확인) 좋아요 수가 이전과 같게 보이는지. SQL Editor 에서는 auth.uid() 가 없어 호출할 수 없음.


-- =====================================================================
-- (여기서 멈추고 클라이언트 배포·검증을 먼저 끝내십시오. 아래 Part C 는 그 뒤에만 실행합니다.)
-- =====================================================================


-- =====================================================================
-- Part C. post_likes SELECT 정책을 본인 행 전용으로 교체 (단일 트랜잭션, 클라이언트 전환·검증 완료 후에만 실행)
--   INSERT / DELETE 정책, 테이블 데이터, 트리거는 건드리지 않습니다. 롤백은 Part E.
-- =====================================================================
begin;

do $$
declare
  v_other text;
begin
  if to_regprocedure('public.post_like_counts(uuid[])') is null then
    raise exception 'step50 abort: Part A (post_like_counts) is not applied';
  end if;
  if has_function_privilege('anon', 'public.post_like_counts(uuid[])', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.post_like_counts(uuid[])', 'EXECUTE') then
    raise exception 'step50 abort: post_like_counts EXECUTE grants are not as expected';
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.post_likes'::regclass) then
    raise exception 'step50 abort: RLS is not enabled on public.post_likes';
  end if;
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'post_likes'
      and policyname = 'Authenticated users can read post likes' and cmd = 'SELECT'
  ) then
    raise exception 'step50 abort: expected SELECT policy "Authenticated users can read post likes" not found (already replaced?)';
  end if;
  -- 다른 SELECT/ALL permissive 정책이 남아 있으면 교체해도 전체 공개가 유지되므로 중단
  select string_agg(policyname || ' (' || cmd || ')', ', ') into v_other
  from pg_policies
  where schemaname = 'public' and tablename = 'post_likes' and permissive = 'PERMISSIVE'
    and cmd in ('SELECT', 'ALL') and policyname <> 'Authenticated users can read post likes';
  if v_other is not null then
    raise exception 'step50 abort: other SELECT/ALL policies exist on post_likes: %', v_other;
  end if;
  -- INSERT / DELETE 정책이 있어야 좋아요·취소가 계속 동작함
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'post_likes' and cmd = 'INSERT')
     or not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'post_likes' and cmd = 'DELETE') then
    raise exception 'step50 abort: INSERT/DELETE policies on post_likes not found';
  end if;
end
$$;

drop policy "Authenticated users can read post likes" on public.post_likes;

create policy "Users can read own post likes"
  on public.post_likes
  for select
  to authenticated
  using (user_id = (select auth.uid()));

commit;


-- =====================================================================
-- Part D. RLS 사후 검증 (읽기 전용, Part C 직후 실행)
-- =====================================================================

-- D-1. 정책 (기대: SELECT 정책은 "Users can read own post likes" 1개 — qual 이 user_id = auth.uid(), INSERT/DELETE 는 Part 0-3 과 동일)
select policyname, permissive, roles, cmd, qual, with_check
from pg_policies where schemaname = 'public' and tablename = 'post_likes' order by cmd, policyname;

-- D-2. 요약 (기대: rls_enabled=1, select_policies=1, own_row_select=1, open_select=0, insert_policies/delete_policies 는 Part 0-3 과 동일, realtime_count 는 Part 0-6 과 동일)
select (select c.relrowsecurity::int from pg_class c where c.oid = 'public.post_likes'::regclass) as rls_enabled,
       count(*) filter (where cmd in ('SELECT', 'ALL')) as select_policies,
       count(*) filter (where cmd = 'SELECT' and qual like '%user_id%auth.uid()%') as own_row_select,
       count(*) filter (where cmd in ('SELECT', 'ALL') and qual = 'true') as open_select,
       count(*) filter (where cmd = 'INSERT') as insert_policies,
       count(*) filter (where cmd = 'DELETE') as delete_policies,
       (select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'post_likes') as realtime_count
from pg_policies where schemaname = 'public' and tablename = 'post_likes';

-- D-3. (앱 화면에서 확인) 승인 교사 2명으로: 좋아요 수는 두 사람 모두 같은 값으로 보이고, 내 좋아요 표시는 본인 것만,
--      좋아요·취소가 동작하며, /my-activity 좋아요 탭과 통합피드 인기 탭이 정상인지 확인. 타인의 좋아요 행은 REST 로도 조회되지 않아야 함.


-- =====================================================================
-- Part E. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 반드시 E-1(정책 복원) → E-2(함수 삭제) 순서입니다. E-2 를 먼저 하면 새 클라이언트의 좋아요 수 조회가 오류가 되고,
-- E-1 을 하지 않은 채 구버전 클라이언트로 되돌리면 좋아요 수가 본인 행만 보입니다. 데이터 손실은 없습니다.
-- E-1 의 TO 절은 Part 0-3 에서 기록한 기존 roles 값과 맞추십시오(아래는 정책 이름에서 추정한 authenticated).
-- =====================================================================
-- -- E-1. 기존 전체 공개 SELECT 정책 복원 (RPC 와 새 클라이언트는 그대로 동작)
-- begin;
-- drop policy if exists "Users can read own post likes" on public.post_likes;
-- create policy "Authenticated users can read post likes"
--   on public.post_likes for select to authenticated using (true);
-- commit;
--
-- -- E-2. RPC 삭제 (구버전 클라이언트로 되돌린 뒤에만)
-- begin;
-- drop function if exists public.post_like_counts(uuid[]);
-- commit;
