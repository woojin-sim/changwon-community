-- =====================================================================
-- MIDHIGH STEP 53-2A - review_teacher_request 실행 권한(authenticated EXECUTE) 최소 보완 (적용안)
--
-- 상태: 작성만 완료. 실제 Supabase 에는 적용하지 않았습니다. (운영자 검토·승인 전 실행 금지)
--
-- 실DB 확인 결과 (운영자 보고)
--   review_teacher_request(uuid,text)           : SECURITY DEFINER, ACL = postgres, service_role,
--                                                 authenticated EXECUTE = false, service_role EXECUTE = true
--   record_teacher_identity_check(uuid,text,boolean) : SECURITY DEFINER, authenticated EXECUTE = true
--
-- 무엇을 하는가 (이 파일의 유일한 권한 변경)
--   public.review_teacher_request(uuid, text) 에 authenticated EXECUTE 를 부여합니다.
--   함수 본문, 소유자, search_path, 인증 상태 값(pending/approved/rejected), 트리거, 데이터는 바꾸지 않습니다.
--   anon_private, STEP 42 보안 코드, 익명게시판 함수, 구독(STEP 52) 정책도 건드리지 않습니다.
--
-- 왜 authenticated 이어야 하는가
--   * 관리자 화면(src/app/admin/verifications/page.tsx)은 브라우저의 로그인 세션 클라이언트
--     (createClient from "@/lib/supabase/client", JWT = authenticated)로 supabase.rpc('review_teacher_request')
--     를 호출합니다. EXECUTE 가 없으면 관리자도 42501 로 거부됩니다.
--   * service_role 서버 경로로 우회하면 안 됩니다. service_role 호출은 auth.uid() 가 NULL 이라
--     (1) 함수 본문의 "auth.uid() ∈ midhigh_admins" 관리자 검사를 통과할 수 없거나(검사가 NULL 을 거절),
--     (2) STEP 42-2 자기 심사 방지 트리거가 "auth.uid() IS NULL 이면 통과"로 설계되어 있어 본인 심사 차단이 꺼집니다.
--     따라서 서버 우회는 보안을 약화시키고, 관리자 본인 JWT 로 호출하는 현재 구조가 안전한 구조입니다.
--
-- 안전 근거와 한계 (반드시 읽으십시오)
--   [근거 - 저장소 문서·SQL 기준]
--   * 비관리자 차단: 함수 본문이 auth.uid() 와 public.midhigh_admins 로 관리자 여부를 판정(STEP 42-1 점검 항목).
--     회원은 midhigh_admins 에 INSERT/UPDATE/DELETE 할 수 없어야 하며 Part A 게이트가 이를 확인합니다.
--   * 자기 심사 차단: 함수 본문에는 없음(STEP 42-2 실DB 감사). 대신 BEFORE 트리거 2개
--     (midhigh_no_self_review / midhigh_no_self_identity_check, README: 실DB 적용·활성)가 막습니다.
--     auth.uid() 가 신청자 본인이면 42501 로 RPC 전체를 롤백합니다. Part A 게이트가 활성 상태·종류를 확인합니다.
--   * 상태 값 위조 차단: 회원은 profiles.verification_status, teacher_verification_requests.status 를 직접
--     UPDATE 할 수 없어야 하며 게이트가 컬럼 단위까지 확인합니다.
--   * 함수 본문 고정: 본문 md5(pg_get_functiondef 기준)가 STEP 42-2 실DB 검토값과 같을 때만 부여합니다.
--   [한계]
--   * 이 저장소에는 review_teacher_request 의 SQL 원본이 없습니다. 본문이 안전하다는 증명은 사람이
--     Part 0 / step53-2 감사 2-2 의 정의 전문을 읽고 확인해야 하며, 문자열 검사는 필요조건일 뿐입니다.
--   * 두 관리자의 담합, auth.uid() 가 NULL 인 운영자 SQL 세션은 기술적으로 막지 못합니다(STEP 42-2 문서화된 한계).
--   * 이 SQL 은 UI 잠금(REVIEW_ACTIONS_ENABLED = false)을 해제하지 않습니다. 권한 부여 후에도 화면의 승인·반려
--     버튼은 잠긴 채입니다. 다만 EXECUTE 가 열리면 회원이 API 로 직접 호출할 수 있으므로(본문이 거절해야 함)
--     부여 직후 비관리자 거절 시험이 필수입니다.
--
-- scripts/sql/step41a-teacher-review-grant.sql 과의 관계
--   같은 GRANT 를 하는 STEP 41-A 적용안이 이미 저장소에 있습니다(수정하지 않음). 이 파일은 같은 md5 고정값을 쓰고,
--   게이트를 같은 수준 이상(트리거 종류·타이밍 확인 추가)으로 두며 사후 확인을 더한 STEP 53 용 사본입니다.
--   둘 중 하나만 실행하세요. 한쪽을 적용하면 다른 쪽은 "authenticated 가 이미 EXECUTE" 로 중단됩니다.
--
-- 실행 순서
--   Part 0  읽기 전용 사전 점검 (번호 하나씩 선택 실행. 0-7 이 모두 true 여야 Part A 가능)
--   Part A  적용 (BEGIN ... COMMIT, 확인 값 2개를 바꾼 뒤 한 번에 실행)
--   Part B  읽기 전용 사후 검증
--   Part C  롤백 (주석 처리됨)
--
-- 안전 규칙
--   * Part 0 / Part B 는 select 만 사용합니다. 회원 이름·이메일·UUID·서류 내용은 출력하지 않습니다(건수만).
--   * Part A 는 권한(GRANT/REVOKE) 외에 아무것도 바꾸지 않으며 한 트랜잭션입니다.
--   * 승인 RPC 자체는 어디에서도 호출하지 않습니다(호출은 상태를 바꾸므로 읽기 전용 점검에 부적합).
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (변경 없음). SQL Editor 에서 번호 하나씩 선택 실행하세요.
-- =====================================================================

-- 0-1. 승인 RPC 와 신분 확인 RPC 의 속성·권한·본문 지문
--   기대: review_teacher_request  1행, secdef=true, owner=postgres, search_path 고정,
--           anon_exec=false, auth_exec=false(부여 전), service_role_exec=true, public_acl=false,
--           def_md5 = 8e5b0376c73a8cc852b3950929e434f4
--         record_teacher_identity_check 1행, secdef=true, owner=postgres, anon_exec=false, auth_exec=true,
--           def_md5 = bf62ac6bd15dd552343a92f83c6d8f01
--   위험 신호: def_md5 가 다름(정의가 바뀜: 정의를 다시 검토하기 전에는 Part A 금지) / 오버로드가 2개 이상 /
--             anon_exec=true 또는 public_acl=true / search_path 미고정.
select p.oid::regprocedure::text                                   as fn,
       p.prosecdef                                                 as secdef,
       pg_get_userbyid(p.proowner)                                 as owner,
       p.proconfig::text                                           as config,
       p.proacl::text                                              as acl,
       has_function_privilege('anon', p.oid, 'EXECUTE')            as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE')   as auth_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE')    as service_role_exec,
       exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_acl,
       md5(pg_get_functiondef(p.oid))                              as def_md5,
       (select count(*) from pg_proc x
         where x.pronamespace = 'public'::regnamespace and x.proname = p.proname) as overload_count
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in ('review_teacher_request', 'record_teacher_identity_check')
order by p.proname;


-- 0-2. 자기 심사 방지 트리거 2개의 설치·활성 여부 (midhigh_block_self_review 의 실제 연결 확인)
--   enabled_flag: O=항상 동작(정상) / A=항상 동작 / D=비활성(위험) / R=복제 모드에서만 동작(위험)
--   기대: 2행.
--     midhigh_no_self_review         on teacher_verification_requests, enabled O, is_row/is_before/on_update = true
--     midhigh_no_self_identity_check on teacher_identity_checks,       enabled O, is_row/is_before/on_insert/on_update = true
--   위험 신호: 행이 없음(트리거 미설치) / enabled_flag 가 D 또는 R / is_before=false / 연결 함수가 다름.
--   0행이면 Part A 는 반드시 중단됩니다(step42-2-self-review-guard.sql 적용 필요).
select t.tgrelid::regclass::text                          as on_table,
       t.tgname                                           as trigger_name,
       t.tgenabled::text                                  as enabled_flag,
       ((t.tgtype & 1) = 1)                               as is_row,
       ((t.tgtype & 2) = 2)                               as is_before,
       ((t.tgtype & 4) = 4)                               as on_insert,
       ((t.tgtype & 16) = 16)                             as on_update,
       t.tgfoid::regprocedure::text                       as function_signature,
       pg_get_triggerdef(t.oid)                           as trigger_definition
from pg_trigger t
where not t.tgisinternal
  and t.tgname in ('midhigh_no_self_review', 'midhigh_no_self_identity_check')
order by t.tgname;


-- 0-3. 트리거 함수 midhigh_block_self_review / midhigh_block_self_identity_check 의 속성
--   기대: 2행, secdef=false(INVOKER), config 에 search_path="" , anon/authenticated/PUBLIC EXECUTE 없음,
--         body_uses_auth_uid=true, body_raises_42501=true.
--   위험 신호: 행이 없음 / secdef=true / search_path 미고정 / 회원 EXECUTE 가능.
select p.oid::regprocedure::text                                   as fn,
       p.prosecdef                                                 as secdef,
       p.proconfig::text                                           as config,
       has_function_privilege('anon', p.oid, 'EXECUTE')            as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE')   as auth_exec,
       (p.prosrc ~* 'auth\.uid\(\)')                               as body_uses_auth_uid,
       (p.prosrc ~ '42501')                                        as body_raises_42501,
       md5(p.prosrc)                                               as body_md5
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in ('midhigh_block_self_review', 'midhigh_block_self_identity_check')
order by p.proname;


-- 0-4. 회원이 승인 관련 데이터를 직접 쓸 수 있는 경로 (모두 false 여야 함)
--   기대: 모든 열 false.
--   위험 신호: 하나라도 true 이면 회원이 스스로 관리자/승인 상태/신분 확인 기록을 만들 수 있음 -> Part A 금지, 즉시 보고.
select r.role_name,
       (has_table_privilege(r.role_name, 'public.midhigh_admins', 'INSERT,UPDATE,DELETE')
        or has_any_column_privilege(r.role_name, 'public.midhigh_admins', 'INSERT,UPDATE'))                 as admins_write,
       has_column_privilege(r.role_name, 'public.profiles', 'verification_status', 'INSERT,UPDATE')         as profile_status_write,
       has_column_privilege(r.role_name, 'public.teacher_verification_requests', 'status', 'UPDATE')       as request_status_update,
       (has_table_privilege(r.role_name, 'public.teacher_identity_checks', 'INSERT,UPDATE,DELETE')
        or has_any_column_privilege(r.role_name, 'public.teacher_identity_checks', 'INSERT,UPDATE'))       as identity_check_write,
       has_schema_privilege(r.role_name, 'public', 'CREATE')                                               as can_create_in_public
from (values ('anon'), ('authenticated')) r(role_name)
order by r.role_name;


-- 0-5. 관리자 테이블 현황 (건수와 정책 구조만. 관리자 ID 는 출력하지 않음)
--   기대: admin_count >= 1(관리자가 없으면 승인 불가), 정책에 authenticated 의 INSERT/UPDATE/DELETE 가 없음.
--   위험 신호: 회원이 쓸 수 있는 INSERT/UPDATE/DELETE 정책 / RLS 꺼짐.
select 'admins' as item, (select count(*) from public.midhigh_admins)::text as value, null::text as detail
union all
select 'rls_enabled', c.relrowsecurity::text, null
from pg_class c where c.oid = 'public.midhigh_admins'::regclass
union all
select 'policy', p.policyname || ' / ' || p.cmd, p.roles::text
from pg_policies p where p.schemaname = 'public' and p.tablename = 'midhigh_admins'
order by 1, 2;


-- 0-6. 승인 관련 테이블을 다루면서 회원이 실행할 수 있는 다른 함수 (다른 승인 경로 점검, 본문은 출력하지 않음)
--   기대: review_teacher_request 외에 회원이 실행 가능하면서 승인 상태를 바꾸는 함수가 없거나, 있다면 의도한 것.
--   위험 신호: auth_exec 또는 anon_exec 가 true 인 함수가 verification_status/요청 상태를 쓰는 경우(admin 검사 확인 필요).
--   (record_teacher_identity_check 는 의도된 authenticated 실행 함수입니다. 트리거 함수는 제외합니다.)
select p.oid::regprocedure::text                                   as fn,
       p.prosecdef                                                 as secdef,
       p.proconfig::text                                           as config,
       has_function_privilege('anon', p.oid, 'EXECUTE')            as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE')   as auth_exec,
       (p.prosrc ~* 'auth\.uid\(\)')                               as body_uses_auth_uid,
       (p.prosrc ~* 'midhigh_admins')                              as body_checks_admins
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.prokind = 'f'
  and p.prorettype <> 'trigger'::regtype
  and p.proname <> 'review_teacher_request'
  and p.prosrc ~* '(verification_status|teacher_verification_requests|teacher_identity_checks|midhigh_admins)'
  and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
order by p.proname, p.oid::regprocedure::text;


-- 0-7. Part A 게이트 요약 (한 행. 모든 열이 true 여야 Part A 가 중단 없이 통과합니다)
--   기대: ready = true. false 인 열이 있으면 그 항목을 해소하기 전에는 Part A 를 실행하지 않습니다.
--   참고: 이 요약은 Part A 게이트의 일부(결정적 항목)만 보여 줍니다. 사람의 정의 검토 확인(confirm)과
--         본문 키워드 검사는 Part A 에서 수행합니다.
with fn as (
  select to_regprocedure('public.review_teacher_request(uuid,text)')            as review_oid,
         to_regprocedure('public.record_teacher_identity_check(uuid,text,boolean)') as identity_oid
)
select
  (select count(*) from pg_proc x where x.proname = 'review_teacher_request') = 1                      as single_review_fn,
  md5(pg_get_functiondef(fn.review_oid)) = '8e5b0376c73a8cc852b3950929e434f4'                           as review_md5_pinned,
  md5(pg_get_functiondef(fn.identity_oid)) = 'bf62ac6bd15dd552343a92f83c6d8f01'                         as identity_md5_pinned,
  (select p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres'
          and coalesce(p.proconfig, '{}'::text[])::text ~ 'search_path='
   from pg_proc p where p.oid = fn.review_oid)                                                         as review_definer_postgres_searchpath,
  not has_function_privilege('anon', fn.review_oid, 'EXECUTE')                                          as anon_closed,
  not has_function_privilege('authenticated', fn.review_oid, 'EXECUTE')                                 as auth_still_closed,
  has_function_privilege('authenticated', fn.identity_oid, 'EXECUTE')                                   as identity_rpc_open_to_admins,
  exists (select 1 from pg_trigger t
          where t.tgrelid = to_regclass('public.teacher_verification_requests')
            and t.tgname = 'midhigh_no_self_review'
            and t.tgfoid = to_regprocedure('public.midhigh_block_self_review()')
            and t.tgenabled in ('O', 'A') and (t.tgtype & 19) = 19)                                    as self_review_trigger_active,
  exists (select 1 from pg_trigger t
          where t.tgrelid = to_regclass('public.teacher_identity_checks')
            and t.tgname = 'midhigh_no_self_identity_check'
            and t.tgfoid = to_regprocedure('public.midhigh_block_self_identity_check()')
            and t.tgenabled in ('O', 'A') and (t.tgtype & 23) = 23)                                    as self_identity_trigger_active,
  not has_table_privilege('authenticated', 'public.midhigh_admins', 'INSERT,UPDATE,DELETE')             as admins_not_member_writable,
  not has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'INSERT,UPDATE')  as profile_status_not_member_writable,
  not has_column_privilege('authenticated', 'public.teacher_verification_requests', 'status', 'UPDATE') as request_status_not_member_writable,
  not has_schema_privilege('authenticated', 'public', 'CREATE')                                         as no_member_create_in_public
from fn;


-- 0-8. 적용 전 기준선: 상태별 건수 (Part B 의 B-2 와 비교. 개인 식별 정보 없음)
--   기대: 건수 기록. 적용 후 값이 같아야 합니다(권한 부여만으로 어떤 회원 상태도 바뀌지 않음).
select 'profiles.verification_status=' || coalesce(verification_status::text, '(NULL)') as item, count(*) as row_count
from public.profiles group by 1
union all
select 'requests.status=' || coalesce(status::text, '(NULL)'), count(*)
from public.teacher_verification_requests group by 1
union all
select 'teacher_identity_checks rows', count(*) from public.teacher_identity_checks
union all
select 'midhigh_admins rows', count(*) from public.midhigh_admins
order by 1;


-- =====================================================================
-- Part A. 적용 (한 트랜잭션). 아래 A-1 의 확인 값 2개를 바꾼 뒤 BEGIN 부터 COMMIT 까지 한 번에 실행합니다.
--   값이 기본값이면 A-2 게이트가 예외로 중단하며, 중단되면 트랜잭션 전체가 롤백되어 아무 권한도 바뀌지 않습니다.
--   (SQL Editor 가 오류 후 트랜잭션을 열어 둔 경우 ROLLBACK; 을 한 번 실행하세요.)
-- =====================================================================
begin;

set local lock_timeout = '5s';

-- A-1. 고정값 2개(STEP 42-2 실DB 검토 md5)와 사람이 바꿔야 하는 값 2개
set local step53_2a.def_md5 = '8e5b0376c73a8cc852b3950929e434f4';
set local step53_2a.identity_md5 = 'bf62ac6bd15dd552343a92f83c6d8f01';
-- 운영자가 review_teacher_request 정의 전문(Part 0 대신 step53-2 감사 2-2 결과)을 직접 읽고 아래를 확인했다면
-- 'FUNCTION_DEFINITION_REVIEWED':  auth.uid() NULL 거절 / auth.uid() ∈ midhigh_admins 검사 / 결정값 approved·rejected 만 /
-- pending 신청만·행 잠금 / 승인 시 신분 확인 기록 필요 / 상태 갱신과 감사 기록이 한 함수 안 / 호출자 입력 동적 SQL 없음
set local step53_2a.confirm = 'FUNCTION_DEFINITION_REVIEWED';
-- 부여 전 활성화 시험(step42-3-review-activation-tests.sql, definer-claims 모드)에서 FAIL=0 이고
-- T1(비관리자 거절)·T2(본인 심사 거절)가 확인되었다면 'ACTIVATION_TESTS_PASSED'
set local step53_2a.prereq = 'ACTIVATION_TESTS_PASSED';

-- A-2. 게이트: 하나라도 어긋나면 예외로 중단 (트랜잭션 전체 롤백)
do $$
declare
  v_oid      oid := to_regprocedure('public.review_teacher_request(uuid,text)');
  v_identity oid := to_regprocedure('public.record_teacher_identity_check(uuid,text,boolean)');
  v_req      regclass := to_regclass('public.teacher_verification_requests');
  v_chk      regclass := to_regclass('public.teacher_identity_checks');
  v_g1       oid := to_regprocedure('public.midhigh_block_self_review()');
  v_g2       oid := to_regprocedure('public.midhigh_block_self_identity_check()');
  v_def      text;
  v_cfg      text[];
begin
  if v_oid is null then
    raise exception 'step53_2a abort: public.review_teacher_request(uuid,text) not found';
  end if;
  if (select count(*) from pg_proc p where p.proname = 'review_teacher_request') <> 1 then
    raise exception 'step53_2a abort: review_teacher_request has overloads or exists in another schema';
  end if;

  if coalesce(current_setting('step53_2a.confirm', true), '') <> 'FUNCTION_DEFINITION_REVIEWED' then
    raise exception 'step53_2a abort: function definition not confirmed by a human (step53_2a.confirm)';
  end if;
  if coalesce(current_setting('step53_2a.prereq', true), '') <> 'ACTIVATION_TESTS_PASSED' then
    raise exception 'step53_2a abort: pre-grant activation tests not confirmed (step53_2a.prereq)';
  end if;

  -- 정의 고정
  v_def := pg_get_functiondef(v_oid);
  if coalesce(current_setting('step53_2a.def_md5', true), '') <> md5(v_def) then
    raise exception 'step53_2a abort: function definition md5 mismatch (reviewed=%, actual=%)',
      coalesce(current_setting('step53_2a.def_md5', true), '<null>'), md5(v_def);
  end if;

  -- 함수 속성
  if not (select p.prosecdef from pg_proc p where p.oid = v_oid) then
    raise exception 'step53_2a abort: function is not SECURITY DEFINER';
  end if;
  if (select pg_get_userbyid(p.proowner) from pg_proc p where p.oid = v_oid) <> 'postgres' then
    raise exception 'step53_2a abort: function owner is not postgres';
  end if;
  select p.proconfig into v_cfg from pg_proc p where p.oid = v_oid;
  if not exists (select 1 from unnest(coalesce(v_cfg, '{}'::text[])) c where c like 'search_path=%') then
    raise exception 'step53_2a abort: function has no fixed search_path';
  end if;
  if has_function_privilege('anon', v_oid, 'EXECUTE') then
    raise exception 'step53_2a abort: anon (or PUBLIC) already has EXECUTE';
  end if;
  if has_function_privilege('authenticated', v_oid, 'EXECUTE') then
    raise exception 'step53_2a abort: authenticated already has EXECUTE (nothing to do; do not also run step41a)';
  end if;

  -- 본문 필요조건 (충분조건 아님: 사람의 정의 검토가 우선)
  if v_def !~* 'auth\.uid\(\)'           then raise exception 'step53_2a abort: body does not use auth.uid()'; end if;
  if v_def !~* 'midhigh_admins'          then raise exception 'step53_2a abort: body does not check midhigh_admins'; end if;
  if v_def !~* 'teacher_identity_checks' then raise exception 'step53_2a abort: body does not check teacher_identity_checks'; end if;
  if v_def !~* '''approved'''            then raise exception 'step53_2a abort: body does not reference ''approved'''; end if;
  if v_def !~* '''rejected'''            then raise exception 'step53_2a abort: body does not reference ''rejected'''; end if;
  if v_def !~* '(audit|log)'             then raise exception 'step53_2a abort: body does not appear to write an audit record'; end if;

  -- 회원이 관리자·인증 상태·신분 확인 기록을 직접 만들 수 없어야 함 (컬럼 단위 GRANT 포함)
  if has_table_privilege('authenticated', 'public.midhigh_admins', 'INSERT,UPDATE,DELETE')
     or has_table_privilege('anon', 'public.midhigh_admins', 'INSERT,UPDATE,DELETE')
     or has_any_column_privilege('authenticated', 'public.midhigh_admins', 'INSERT,UPDATE')
     or has_any_column_privilege('anon', 'public.midhigh_admins', 'INSERT,UPDATE') then
    raise exception 'step53_2a abort: members can write public.midhigh_admins';
  end if;
  if has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'INSERT,UPDATE')
     or has_column_privilege('anon', 'public.profiles', 'verification_status', 'INSERT,UPDATE') then
    raise exception 'step53_2a abort: members can INSERT/UPDATE profiles.verification_status';
  end if;
  if has_column_privilege('authenticated', 'public.teacher_verification_requests', 'status', 'UPDATE')
     or has_column_privilege('anon', 'public.teacher_verification_requests', 'status', 'UPDATE') then
    raise exception 'step53_2a abort: members can UPDATE teacher_verification_requests.status';
  end if;
  if has_table_privilege('authenticated', 'public.teacher_identity_checks', 'INSERT,UPDATE,DELETE')
     or has_table_privilege('anon', 'public.teacher_identity_checks', 'INSERT,UPDATE,DELETE')
     or has_any_column_privilege('authenticated', 'public.teacher_identity_checks', 'INSERT,UPDATE')
     or has_any_column_privilege('anon', 'public.teacher_identity_checks', 'INSERT,UPDATE') then
    raise exception 'step53_2a abort: members can write public.teacher_identity_checks directly';
  end if;
  if has_schema_privilege('authenticated', 'public', 'CREATE') or has_schema_privilege('anon', 'public', 'CREATE') then
    raise exception 'step53_2a abort: members can create objects in schema public (definer function hijack risk)';
  end if;

  -- 자기 심사 방지 트리거: 존재·연결 함수·활성(O/A)·ROW+BEFORE(+UPDATE / +INSERT+UPDATE) 모두 확인
  if v_g1 is null or v_g2 is null then
    raise exception 'step53_2a abort: STEP 42-2 guard functions missing (apply step42-2-self-review-guard.sql first)';
  end if;
  if not exists (select 1 from pg_trigger t
                 where t.tgrelid = v_req and t.tgname = 'midhigh_no_self_review' and t.tgfoid = v_g1
                   and not t.tgisinternal and t.tgenabled in ('O', 'A') and (t.tgtype & 19) = 19)
     or not exists (select 1 from pg_trigger t
                    where t.tgrelid = v_chk and t.tgname = 'midhigh_no_self_identity_check' and t.tgfoid = v_g2
                      and not t.tgisinternal and t.tgenabled in ('O', 'A') and (t.tgtype & 23) = 23) then
    raise exception 'step53_2a abort: self-review guard triggers missing, disabled, or not BEFORE ROW (apply/repair step42-2 first)';
  end if;
  if exists (select 1 from pg_proc p
             where p.oid in (v_g1, v_g2)
               and (p.prosecdef
                    or not coalesce(p.proconfig, '{}'::text[]) @> array['search_path=""']
                    or has_function_privilege('anon', p.oid, 'EXECUTE')
                    or has_function_privilege('authenticated', p.oid, 'EXECUTE')
                    or p.prosrc !~* 'auth\.uid\(\)'
                    or p.prosrc !~ '42501')) then
    raise exception 'step53_2a abort: guard functions were altered (INVOKER, search_path="", no member EXECUTE, auth.uid() + 42501)';
  end if;

  -- 신분 확인 기록 RPC: 검토 정의 그대로, definer/postgres, anon 불가, 관리자 화면(authenticated)에서 호출 가능
  if v_identity is null
     or (select count(*) from pg_proc p where p.proname = 'record_teacher_identity_check') <> 1 then
    raise exception 'step53_2a abort: record_teacher_identity_check(uuid,text,boolean) not found or overloaded';
  end if;
  if coalesce(current_setting('step53_2a.identity_md5', true), '') <> md5(pg_get_functiondef(v_identity)) then
    raise exception 'step53_2a abort: record_teacher_identity_check definition differs from the STEP 42-2 reviewed md5';
  end if;
  if not (select p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres' from pg_proc p where p.oid = v_identity) then
    raise exception 'step53_2a abort: record_teacher_identity_check must be SECURITY DEFINER owned by postgres';
  end if;
  if has_function_privilege('anon', v_identity, 'EXECUTE') then
    raise exception 'step53_2a abort: anon can execute record_teacher_identity_check';
  end if;
  if not has_function_privilege('authenticated', v_identity, 'EXECUTE') then
    raise exception 'step53_2a abort: admins cannot record identity checks, so every approval would fail';
  end if;
end
$$;

-- A-3. 권한 부여: PUBLIC/anon 은 명시적으로 제거하고 authenticated 에만 부여
--      (함수 본문이 관리자를 최종 판정, service_role 권한은 건드리지 않음)
revoke all on function public.review_teacher_request(uuid, text) from public, anon;
grant execute on function public.review_teacher_request(uuid, text) to authenticated;

-- A-4. 사후 확인: 정의 무변경, 의도한 권한만 변경. 하나라도 어긋나면 전체 롤백
do $$
declare
  v_oid      oid := to_regprocedure('public.review_teacher_request(uuid,text)');
  v_identity oid := to_regprocedure('public.record_teacher_identity_check(uuid,text,boolean)');
begin
  if md5(pg_get_functiondef(v_oid)) <> current_setting('step53_2a.def_md5')
     or md5(pg_get_functiondef(v_identity)) <> current_setting('step53_2a.identity_md5') then
    raise exception 'step53_2a abort: RPC definition changed during apply';
  end if;
  if not has_function_privilege('authenticated', v_oid, 'EXECUTE') then
    raise exception 'step53_2a abort: authenticated EXECUTE was not granted';
  end if;
  if has_function_privilege('anon', v_oid, 'EXECUTE')
     or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where p.oid = v_oid and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
    raise exception 'step53_2a abort: anon or PUBLIC can execute review_teacher_request';
  end if;
end
$$;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (기대값과 일치해야 함). 번호 하나씩 선택 실행하세요.
-- =====================================================================

-- B-1. 승인 RPC 권한 (기대: secdef=true, anon_exec=false, auth_exec=true, service_role_exec=true,
--      public_acl=false, def_md5 = 0-1 과 동일, acl 에 authenticated=X/postgres 가 추가됨)
select p.oid::regprocedure::text                                   as fn,
       p.prosecdef                                                 as secdef,
       has_function_privilege('anon', p.oid, 'EXECUTE')            as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE')   as auth_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE')    as service_role_exec,
       exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_acl,
       md5(pg_get_functiondef(p.oid))                              as def_md5,
       p.proacl::text                                              as acl
from pg_proc p
where p.oid = 'public.review_teacher_request(uuid,text)'::regprocedure;

-- B-2. 회원 상태·기록이 적용만으로 바뀌지 않았는지 (기대: 0-8 과 모든 행 동일)
select 'profiles.verification_status=' || coalesce(verification_status::text, '(NULL)') as item, count(*) as row_count
from public.profiles group by 1
union all
select 'requests.status=' || coalesce(status::text, '(NULL)'), count(*)
from public.teacher_verification_requests group by 1
union all
select 'teacher_identity_checks rows', count(*) from public.teacher_identity_checks
union all
select 'midhigh_admins rows', count(*) from public.midhigh_admins
order by 1;

-- B-3. 자기 심사 방지 트리거가 그대로 활성인지 (기대: 0-2 와 동일, enabled_flag = O)
select t.tgrelid::regclass::text as on_table, t.tgname as trigger_name, t.tgenabled::text as enabled_flag,
       t.tgfoid::regprocedure::text as function_signature
from pg_trigger t
where not t.tgisinternal and t.tgname in ('midhigh_no_self_review', 'midhigh_no_self_identity_check')
order by t.tgname;

-- B-4. 익명게시판 함수 권한 무변경 (기대: STEP 41 적용 상태와 동일 - anon_exec=false, auth_exec=true)
select p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname like 'anon\_%' escape '\'
order by 1;

-- B-5. 부여 직후 반드시 할 시험 (이 파일은 실행하지 않음 - 별도 승인 후)
--   1) scripts/sql/step42-3-review-activation-tests.sql 을 authenticated-role 모드로 실행(항상 롤백).
--      기대: FAIL=0, T1a(비관리자 호출 -> 42501) / T2(본인 심사·본인 신분 확인 -> 42501 'reviewers cannot ...') PASS.
--   2) 실제 로그인 JWT 시험: 비관리자 회원 세션이 supabase.rpc('review_teacher_request') 를 호출하면 거절되는지,
--      관리자 세션이 본인 신청에 호출하면 거절되는지(상태 변화 없음) 확인. 테스트용 신청 행은 동의받은 계정만 사용.
--   3) 화면 잠금(REVIEW_ACTIONS_ENABLED) 해제는 1)·2) 통과 후 별도 승인으로만 진행.
--   시험 실패 또는 예상 밖 동작이 있으면 즉시 Part C 로 EXECUTE 를 회수하세요.


-- =====================================================================
-- Part C. 롤백 (필요 시에만, 기본 주석 처리)
--   authenticated 의 EXECUTE 만 회수합니다. 이미 처리된 승인/반려, profiles 상태, 감사 기록, 트리거에는 영향이 없고
--   데이터 손실도 없습니다. 회수 후 관리자 화면은 다시 42501 을 받으며(UI 는 잠금 상태) service_role 권한은 그대로입니다.
-- =====================================================================
-- begin;
-- revoke execute on function public.review_teacher_request(uuid, text) from authenticated;
-- commit;
-- -- 확인 (기대: auth_exec=false, anon_exec=false, service_role_exec=true)
-- -- select has_function_privilege('authenticated', 'public.review_teacher_request(uuid,text)', 'EXECUTE') as auth_exec,
-- --        has_function_privilege('anon', 'public.review_teacher_request(uuid,text)', 'EXECUTE') as anon_exec,
-- --        has_function_privilege('service_role', 'public.review_teacher_request(uuid,text)', 'EXECUTE') as service_role_exec;
