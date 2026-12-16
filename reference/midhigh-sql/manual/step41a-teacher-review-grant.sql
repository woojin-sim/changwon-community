-- =====================================================================
-- MIDHIGH STEP 41-A - 교사 인증 승인 RPC(review_teacher_request) 관리자 실행 경로 정상화 (적용안)
--
-- 상태: 작성만 완료. 실제 Supabase 에는 적용하지 않았습니다. (사용자 승인 전 실행 금지)
--
-- 무엇을 하는가
--   public.review_teacher_request(uuid, text) 에 authenticated EXECUTE 를 부여합니다. 그 외 아무것도
--   변경하지 않습니다(함수 본문, midhigh_admins, profiles, teacher_*, 익명게시판 anon_private / anon_* 전부 무변경).
--
-- 왜 authenticated 에 EXECUTE 가 필요한가
--   관리자 화면(src/app/admin/verifications/page.tsx)은 관리자 본인의 로그인 세션(JWT, authenticated 역할)으로
--   supabase.rpc('review_teacher_request') 를 직접 호출합니다. 서버 전용 관리자 경로나 service_role 은
--   저장소에 없습니다. EXECUTE 가 없으면 관리자도 42501 로 거부됩니다.
--   authenticated 는 '로그인한 모든 회원'이므로, 일반 회원이 호출해도 함수 '본문'이 midhigh_admins 로
--   관리자 여부를 검사해 거절한다는 점이 이 부여가 안전한 유일한 근거입니다.
--
-- 중요한 한계 (반드시 읽으십시오)
--   * 이 저장소에는 review_teacher_request 의 SQL 원본이 없고, 앱(공개 키)으로는 함수 본문을 읽을 수 없습니다.
--     따라서 본문이 안전하다는 증명은 이 파일만으로 불가능합니다.
--   * 그래서 Part A 는 (1) 사람이 Part 0-2 로 본문을 직접 읽고, (2) 그 본문의 md5 가 아래 고정값(STEP 42-3 부터
--     STEP 42-2 실DB 검토값)과 일치해야만,
--     (3) 본문 md5 가 일치하고 주변 권한 게이트(관리자 테이블·인증 상태·신분 확인 기록 쓰기 권한)가 모두
--     통과할 때만 EXECUTE 를 부여하도록 만들었습니다. 기본값(placeholder)으로는 항상 중단됩니다.
--   * STEP 42-1 이후 전제조건: scripts/sql/step42-1-teacher-review-audit.sql (읽기 전용, 결과 1개) 의 RISK 가 0 이고
--     CHECK 항목(본인 신청 승인 차단, 신청 INSERT 정책, 감사 기록 구조 등)을 사람이 검토한 뒤에만
--     step41a.step42_audit 를 'STEP42_1_AUDIT_PASSED' 로 바꿉니다. 그 전에는 Part A 가 항상 중단됩니다.
--   * STEP 42-2 이후 전제조건: 실DB 감사에서 이 RPC 에 본인 신청 승인 차단이 없음이 확인되었습니다.
--     scripts/sql/step42-2-self-review-guard.sql 의 트리거 2개가 활성 상태가 아니면 Part A 가 중단됩니다
--     (STEP 42-1 점검 1-23 도 그때까지 RISK).
--   * STEP 42-3 보완: 두 RPC 의 정의 md5 를 STEP 42-2 실DB 검토값으로 고정했습니다. 신분 확인 기록 RPC 가
--     검토 정의 그대로이고 authenticated 가 실행할 수 있어야 하며(아니면 승인이 항상 실패), 가드 함수가
--     INVOKER·search_path 고정·회원 EXECUTE 없음 상태여야 합니다. 적용 전·후 시험은
--     scripts/sql/step42-3-review-activation-tests.sql (항상 롤백) 로 합니다.
--   * 본문 문자열 검사(auth.uid(), midhigh_admins 등)는 '필요조건'일 뿐 충분조건이 아닙니다.
--     관리자 검사가 올바른지(예: auth.uid() 와 midhigh_admins.user_id 비교, 호출자 입력으로 관리자 판정 불가,
--     본인 신청 승인 차단 여부)는 Part 0-2 를 읽는 사람이 판단해야 합니다.
--
-- 실행 순서
--   Part 0  읽기 전용 사전 점검 (쿼리를 하나씩 실행하고 결과를 확인)
--   Part A  적용 (BEGIN ... COMMIT, 확인 값 2개를 바꾼 뒤 한 번에 실행)
--   Part B  읽기 전용 사후 검증
--   Part C  롤백 (주석 처리됨)
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (변경 없음)
--   STEP 42-1: 아래 쿼리들은 SQL Editor 에서 마지막 결과만 보이고 컬럼 단위 GRANT 를 놓칠 수 있으므로,
--   실제 확인은 scripts/sql/step42-1-teacher-review-audit.sql (SELECT 1개, 결과 표 1개) 로 합니다.
-- =====================================================================

-- 0-1. 함수 속성과 본문 해시 (기대: 1행, secdef=true, owner=postgres, search_path 고정, auth_exec=false, anon_exec=false)
--      STEP 42-3: def_md5 는 STEP 42-2 실DB 검토값(8e5b0376c73a8cc852b3950929e434f4)으로 Part A 에 고정되어 있습니다.
--      결과가 다르면 정의가 바뀐 것이므로 Part A 를 실행하지 말고 Part 0-2 부터 다시 검토합니다.
select p.oid::regprocedure                                   as fn,
       p.prosecdef                                           as secdef,
       pg_get_userbyid(p.proowner)                           as owner,
       p.proconfig                                           as config,
       p.proacl::text                                        as acl,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       md5(pg_get_functiondef(p.oid))                        as def_md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'review_teacher_request';

-- 0-2. 함수 본문 전문 (사람이 직접 읽고 아래 항목을 확인한 뒤에만 Part A 를 실행)
--      [ ] 첫 부분에서 auth.uid() 가 NULL 이면 거절한다
--      [ ] auth.uid() 가 public.midhigh_admins 에 있는지 확인하고, 없으면 거절한다 (호출자 입력으로 관리자 판정 불가)
--      [ ] p_decision 을 'approved' / 'rejected' 로만 허용한다
--      [ ] 신청이 pending 인지, 승인 시 teacher_identity_checks 기록이 있는지 확인한다
--      [ ] profiles.verification_status 와 신청 status 갱신, 감사 기록 INSERT 가 모두 이 함수 안에서 이뤄진다
--      [ ] 관리자가 본인 신청을 승인하지 못하게 막는다 (STEP 42-2: 본문에 없음 확인 → 가드 트리거로 차단, 게이트가 확인)
--      [ ] 동적 SQL(execute) 로 호출자 입력을 이어 붙이지 않는다
select pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'review_teacher_request';

-- 0-3. 관리자 테이블: 일반 회원이 스스로 관리자가 될 수 없어야 함 (기대: 모든 *_priv = false)
select has_table_privilege('authenticated', 'public.midhigh_admins', 'INSERT') as auth_insert,
       has_table_privilege('authenticated', 'public.midhigh_admins', 'UPDATE') as auth_update,
       has_table_privilege('authenticated', 'public.midhigh_admins', 'DELETE') as auth_delete,
       has_table_privilege('anon',          'public.midhigh_admins', 'INSERT,UPDATE,DELETE') as anon_write;
select policyname, cmd, roles::text, qual, with_check from pg_policies
where schemaname = 'public' and tablename = 'midhigh_admins';
select (select count(*) from public.midhigh_admins) as admin_count;   -- 회원 ID 는 조회하지 않음

-- 0-4. 인증 상태·신청·신분 확인 기록을 회원이 직접 쓸 수 없어야 함 (기대: 전부 false)
select has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE')                 as profile_status_update,
       has_column_privilege('authenticated', 'public.teacher_verification_requests', 'status', 'UPDATE')        as request_status_update,
       has_table_privilege('authenticated', 'public.teacher_identity_checks', 'INSERT,UPDATE,DELETE')           as identity_check_write;
select tablename, policyname, cmd, roles::text, qual, with_check from pg_policies
where schemaname = 'public' and tablename in ('teacher_verification_requests', 'teacher_identity_checks')
order by 1, 2;

-- 0-5. definer 함수 탈취 방지: authenticated 가 public 스키마에 객체를 만들 수 없어야 함 (기대: false)
select has_schema_privilege('authenticated', 'public', 'CREATE') as auth_can_create_in_public;

-- 0-6. 같은 계열 관리자 RPC 의 현재 권한 (기존 설계 확인용: 이 RPC 들이 이미 authenticated 에 열려 있는지)
select p.oid::regprocedure as fn, p.prosecdef as secdef, has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('record_teacher_identity_check', 'finalize_teacher_document_deletion', 'review_teacher_request')
order by 1;

-- 0-7. 감사 기록 테이블·트리거 존재 확인 (기대: 승인 이력이 남는 테이블 또는 트리거가 보임)
select table_name from information_schema.tables
where table_schema = 'public' and (table_name ilike '%audit%' or table_name ilike '%review%') order by 1;
select c.relname as table_name, t.tgname, t.tgenabled from pg_trigger t join pg_class c on c.oid = t.tgrelid
where not t.tgisinternal and c.relnamespace = 'public'::regnamespace
  and c.relname in ('profiles', 'teacher_verification_requests', 'teacher_identity_checks') order by 1, 2;

-- 0-8. 현재 상태 분포 (참고)
select status, count(*) from public.teacher_verification_requests group by 1 order by 1;
select verification_status, count(*) from public.profiles group by 1 order by 1;


-- =====================================================================
-- Part A. 적용 (한 트랜잭션)
-- =====================================================================
begin;

-- A-1. 고정값 2개(STEP 42-2 실DB 검토 md5)와 사람이 바꿔야 하는 값 2개. placeholder 그대로면 A-2 게이트에서 항상 중단됩니다.
set local step41a.def_md5 = '8e5b0376c73a8cc852b3950929e434f4';
set local step41a.identity_md5 = 'bf62ac6bd15dd552343a92f83c6d8f01';
set local step41a.confirm = 'NOT_CONFIRMED';   -- Part 0-2 의 본문을 직접 읽고 점검표를 확인했다면 'FUNCTION_DEFINITION_REVIEWED'
set local step41a.step42_audit = 'NOT_PASSED'; -- STEP 42-1 점검 RISK 0 + CHECK 검토 + STEP 42-3 활성화 시험 FAIL=0 시에만 'STEP42_1_AUDIT_PASSED'

-- A-2. 게이트: 하나라도 어긋나면 예외로 중단 (트랜잭션 전체 롤백, 아무 권한도 변경되지 않음)
do $$
declare
  v_oid  oid := to_regprocedure('public.review_teacher_request(uuid,text)');
  v_identity oid := to_regprocedure('public.record_teacher_identity_check(uuid,text,boolean)');
  v_def  text;
  v_cfg  text[];
begin
  if v_oid is null then
    raise exception 'step41a abort: public.review_teacher_request(uuid,text) not found';
  end if;
  if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'review_teacher_request') <> 1 then
    raise exception 'step41a abort: review_teacher_request has overloads; review each before granting';
  end if;

  if coalesce(current_setting('step41a.confirm', true), '') <> 'FUNCTION_DEFINITION_REVIEWED' then
    raise exception 'step41a abort: function definition not confirmed by a human (step41a.confirm)';
  end if;
  if coalesce(current_setting('step41a.step42_audit', true), '') <> 'STEP42_1_AUDIT_PASSED' then
    raise exception 'step41a abort: STEP 42-1 read-only audit not passed (step41a.step42_audit)';
  end if;

  v_def := pg_get_functiondef(v_oid);
  if coalesce(current_setting('step41a.def_md5', true), '') <> md5(v_def) then
    raise exception 'step41a abort: function definition md5 mismatch (reviewed=%, actual=%)',
      coalesce(current_setting('step41a.def_md5', true), '<null>'), md5(v_def);
  end if;

  -- 함수 속성
  if not (select prosecdef from pg_proc where oid = v_oid) then
    raise exception 'step41a abort: function is not SECURITY DEFINER (admin check would run as the caller)';
  end if;
  if (select pg_get_userbyid(proowner) from pg_proc where oid = v_oid) <> 'postgres' then
    raise exception 'step41a abort: function owner is not postgres';
  end if;
  select proconfig into v_cfg from pg_proc where oid = v_oid;
  if not exists (select 1 from unnest(coalesce(v_cfg, '{}'::text[])) c where c like 'search_path=%') then
    raise exception 'step41a abort: function has no fixed search_path';
  end if;
  if has_function_privilege('anon', v_oid, 'EXECUTE') then
    raise exception 'step41a abort: anon (or PUBLIC) already has EXECUTE';
  end if;
  if has_function_privilege('authenticated', v_oid, 'EXECUTE') then
    raise exception 'step41a abort: authenticated already has EXECUTE (nothing to do)';
  end if;

  -- 본문 필요조건 (충분조건 아님: Part 0-2 의 사람 검토가 우선)
  if v_def !~* 'auth\.uid\(\)'               then raise exception 'step41a abort: body does not use auth.uid()'; end if;
  if v_def !~* 'midhigh_admins'              then raise exception 'step41a abort: body does not check midhigh_admins'; end if;
  if v_def !~* 'teacher_identity_checks'     then raise exception 'step41a abort: body does not check teacher_identity_checks'; end if;
  if v_def !~* '''approved'''                then raise exception 'step41a abort: body does not reference ''approved'''; end if;
  if v_def !~* '''rejected'''                then raise exception 'step41a abort: body does not reference ''rejected'''; end if;
  if v_def !~* '(audit|log)'                 then raise exception 'step41a abort: body does not appear to write an audit record'; end if;

  -- 주변 권한: 회원이 관리자·인증 상태·신분 확인 기록을 직접 만들 수 없어야 함
  --   (has_table_privilege 는 컬럼 단위 GRANT 를 보지 않으므로 INSERT/UPDATE 는 has_any_column_privilege 로 함께 검사)
  if has_table_privilege('authenticated', 'public.midhigh_admins', 'INSERT,UPDATE,DELETE')
     or has_table_privilege('anon', 'public.midhigh_admins', 'INSERT,UPDATE,DELETE')
     or has_any_column_privilege('authenticated', 'public.midhigh_admins', 'INSERT,UPDATE')
     or has_any_column_privilege('anon', 'public.midhigh_admins', 'INSERT,UPDATE') then
    raise exception 'step41a abort: members can write public.midhigh_admins';
  end if;
  -- 앱은 profiles 를 update 만 하므로(profile-setup) verification_status 의 INSERT 도 회원에게 필요 없음
  if has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'INSERT,UPDATE')
     or has_column_privilege('anon', 'public.profiles', 'verification_status', 'INSERT,UPDATE') then
    raise exception 'step41a abort: members can INSERT/UPDATE profiles.verification_status';
  end if;
  if has_column_privilege('authenticated', 'public.teacher_verification_requests', 'status', 'UPDATE')
     or has_column_privilege('anon', 'public.teacher_verification_requests', 'status', 'UPDATE') then
    raise exception 'step41a abort: members can UPDATE teacher_verification_requests.status';
  end if;
  if has_table_privilege('authenticated', 'public.teacher_identity_checks', 'INSERT,UPDATE,DELETE')
     or has_table_privilege('anon', 'public.teacher_identity_checks', 'INSERT,UPDATE,DELETE')
     or has_any_column_privilege('authenticated', 'public.teacher_identity_checks', 'INSERT,UPDATE')
     or has_any_column_privilege('anon', 'public.teacher_identity_checks', 'INSERT,UPDATE') then
    raise exception 'step41a abort: members can write public.teacher_identity_checks directly';
  end if;
  if has_schema_privilege('authenticated', 'public', 'CREATE') or has_schema_privilege('anon', 'public', 'CREATE') then
    raise exception 'step41a abort: members can create objects in schema public (definer function hijack risk)';
  end if;

  -- STEP 42-2: 관리자 본인 신청 심사 차단 가드(scripts/sql/step42-2-self-review-guard.sql)가 활성 상태여야 함
  if not exists (select 1 from pg_trigger t
                 where t.tgrelid = to_regclass('public.teacher_verification_requests')
                   and t.tgname = 'midhigh_no_self_review'
                   and t.tgfoid = to_regprocedure('public.midhigh_block_self_review()')
                   and t.tgenabled in ('O', 'A'))
     or not exists (select 1 from pg_trigger t
                    where t.tgrelid = to_regclass('public.teacher_identity_checks')
                      and t.tgname = 'midhigh_no_self_identity_check'
                      and t.tgfoid = to_regprocedure('public.midhigh_block_self_identity_check()')
                      and t.tgenabled in ('O', 'A')) then
    raise exception 'step41a abort: STEP 42-2 self-review guard missing or disabled (apply step42-2-self-review-guard.sql first)';
  end if;
  if exists (select 1 from pg_proc p
             where p.oid in (to_regprocedure('public.midhigh_block_self_review()'),
                             to_regprocedure('public.midhigh_block_self_identity_check()'))
               and (p.prosecdef
                    or not coalesce(p.proconfig, '{}'::text[]) @> array['search_path=""']
                    or has_function_privilege('anon', p.oid, 'EXECUTE')
                    or has_function_privilege('authenticated', p.oid, 'EXECUTE'))) then
    raise exception 'step41a abort: STEP 42-2 guard functions were altered (INVOKER, search_path="", no member EXECUTE)';
  end if;

  -- STEP 42-3: 신분 확인 기록 RPC 도 STEP 42-2 검토 정의 그대로이고 관리자 화면(authenticated)에서 호출 가능해야 함
  if v_identity is null
     or (select count(*) from pg_proc p
         where p.pronamespace = 'public'::regnamespace and p.proname = 'record_teacher_identity_check') <> 1 then
    raise exception 'step41a abort: record_teacher_identity_check(uuid,text,boolean) not found or overloaded';
  end if;
  if coalesce(current_setting('step41a.identity_md5', true), '') <> md5(pg_get_functiondef(v_identity)) then
    raise exception 'step41a abort: record_teacher_identity_check definition differs from the STEP 42-2 reviewed md5';
  end if;
  if not (select p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres' from pg_proc p where p.oid = v_identity) then
    raise exception 'step41a abort: record_teacher_identity_check must be SECURITY DEFINER owned by postgres';
  end if;
  if has_function_privilege('anon', v_identity, 'EXECUTE') then
    raise exception 'step41a abort: anon can execute record_teacher_identity_check';
  end if;
  if not has_function_privilege('authenticated', v_identity, 'EXECUTE') then
    raise exception 'step41a abort: admins cannot record identity checks, so every approval would fail';
  end if;
end
$$;

-- A-3. 권한 부여: PUBLIC/anon 은 명시적으로 제거하고 authenticated 에만 부여 (함수 본문이 관리자를 최종 판정)
revoke all on function public.review_teacher_request(uuid, text) from public, anon;
grant execute on function public.review_teacher_request(uuid, text) to authenticated;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (기대값과 일치해야 함)
-- =====================================================================

-- B-1. (기대: anon_exec=false, auth_exec=true, secdef=true, def_md5 가 Part 0-1 과 동일)
select p.oid::regprocedure as fn, p.prosecdef as secdef,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       md5(pg_get_functiondef(p.oid))                            as def_md5,
       p.proacl::text                                            as acl
from pg_proc p where p.oid = 'public.review_teacher_request(uuid,text)'::regprocedure;

-- B-2. 익명게시판·공개 게시판 무변경 (기대: 10행, 전부 anon_exec=false / auth_exec=true — STEP 41 적용 상태와 동일)
select p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'anon\_%' escape '\' order by 1;

-- B-3. 회원 6명의 상태가 이 적용만으로 바뀌지 않았는지 (기대: Part 0-8 과 동일)
select verification_status, count(*) from public.profiles group by 1 order by 1;

-- B-4. 활성화 시험(별도 승인): scripts/sql/step42-3-review-activation-tests.sql 을 SQL Editor 에서 실행합니다.
--      이 적용 후에는 mode=authenticated-role 로 실행되어 일반 회원 호출 거절(T1a), 본인 심사 거절(T2),
--      잘못된 입력 거절(T5·T6)을 authenticated 역할로 확인합니다(실제 로그인 JWT 시험은 별도).
--      결과는 항상 롤백됩니다. 기대: FAIL=0, CHECK 사유 확인 기록, 필수 T1~T4 미실행 없음.


-- =====================================================================
-- Part C. 롤백 (필요 시에만, 기본 주석 처리)
--   EXECUTE 만 회수합니다. 이미 승인/반려된 요청, profiles 상태, 감사 기록에는 영향이 없고 데이터 손실도 없습니다.
--   (승인된 회원을 다시 pending 으로 돌리는 기능은 이 SQL 에 없습니다.)
-- =====================================================================
-- begin;
-- revoke execute on function public.review_teacher_request(uuid, text) from authenticated;
-- commit;
