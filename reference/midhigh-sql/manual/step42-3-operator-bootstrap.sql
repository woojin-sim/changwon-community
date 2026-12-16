-- =====================================================================
-- MIDHIGH STEP 42-3 - 초기 운영자 교사 인증: 1회용 독립 검증자 부트스트랩 (A안, 적용안)
--
-- 상태: 작성만 완료. 실제 Supabase 에는 적용하지 않았습니다. (사용자 승인 전 실행 금지)
--
-- 해결하려는 상황
--   관리자 1명(운영자)에게 pending 신청 1개, 승인된 관리자 0명. STEP 42-2 가드 때문에 운영자는 본인 신청을
--   승인할 수 없고(의도된 동작), 상시 두 번째 관리자는 두지 않습니다(1인 운영).
--
-- 방법 (가드 해제 없음, 운영자 JWT 사용 없음, 인증 상태 직접 UPDATE 없음, 기존 RPC 재작성 없음)
--   * 운영자가 아닌 실존 검증자 V 가 일반 회원 계정으로 로그인해 /operator-verification 화면에서 1회 제출합니다.
--   * public.midhigh_bootstrap_verify_operator(text, boolean) 가 V 의 1회용 검증 권한(대상 신청 1건, 2시간)을
--     확인한 뒤, '같은 트랜잭션 안에서만' V 를 midhigh_admins 에 두고 기존 두 RPC 를 그대로 호출합니다.
--       record_teacher_identity_check(운영자 신청)  → 확인자 = V (auth.uid())
--       review_teacher_request(운영자 신청, 'approved') → 심사자 = V, 기존 감사 기록 INSERT 그대로
--     호출 직후 V 의 관리자 행을 삭제하고 커밋합니다. 중간에 하나라도 실패하면 전체가 롤백되어
--     V 가 관리자로 남거나 일부만 기록되는 상태가 생기지 않습니다. 다른 세션은 커밋 전 행을 볼 수 없으므로
--     V 는 이 호출 밖에서 관리자 권한(다른 회원의 신청·서류 열람, 다른 신청 승인)을 한 번도 갖지 않습니다.
--   * STEP 42-2 가드는 활성 상태 그대로 동작합니다(심사자 V ≠ 신청자 운영자). 두 RPC 정의는 실DB 검토 md5 로
--     고정되어, 바뀌면 적용·실행 모두 중단됩니다.
--
-- 한계 (반드시 읽으십시오)
--   * 운영자는 DB·Auth 최고 권한자이므로 V 계정을 가장하는 것을 기술적으로 완전히 막을 수는 없습니다.
--     이 절차의 독립성은 (1) V 본인 로그인 세션을 요구하고 (2) 감사 기록의 심사자·확인자(V)와
--     V 의 서면 확인서를 대조할 수 있게 하는 '탐지 가능성'에 기반합니다.
--   * V 는 운영자와 다른 실존 인물이어야 하며, 운영자가 만든 다른 계정(차명·가상 계정)은 금지입니다.
--   * V 의 서명 확인서는 대상 신청·검증 권한·방법·일시와 연결해 별도 보호된 보관소에 남깁니다.
--     확인서와 기존 신분 확인·감사 기록의 확인자/심사자 일치를 검토해야 하며, 확보되었다고 가정하지 않습니다.
--   * 확인되지 않은 midhigh_admins 구조(다른 필수 컬럼, 트리거, 이 테이블을 참조하는 FK, FORCE RLS)가 있으면 Part A 가 중단됩니다.
--
-- DB 가 실제로 강제하는 것 vs 설명일 뿐인 것
--   강제됨  : V 본인 JWT(auth.uid()=V) 필요. 직접 DB 세션(session_user=current_user, 예: SQL Editor 에서 claims 를 흉내)은 42501.
--            발급된 권한 1건(미사용·미회수·만료 전)만 사용 가능, 동시에 열린 권한은 V당 1건·신청당 1건(부분 유니크 인덱스).
--            만료 상한 2시간은 테이블 CHECK(created_at+2 hours), 검증자≠대상 CHECK, 방법 값 CHECK.
--            대상은 '유일한 관리자의 pending 신청' 하나뿐이며 함수는 다른 신청을 지정할 인자가 없음.
--            V 의 관리자 행은 한 트랜잭션 안에서만 존재(다른 세션에는 보이지 않음)하고 같은 트랜잭션에서 삭제·확인됨.
--            기록된 확인자(checked_by)·심사자(reviewer_id)가 V 인지 함수가 직접 단언하며 어긋나면 전체 롤백.
--   설명뿐  : '1회' 는 '성공 1회' 입니다. 실패한 호출은 전체 롤백되어 권한이 열린 채 남고 만료 전 재시도 횟수는
--            DB 가 제한하지 않으며 실패 시도는 DB 에 기록되지 않습니다(예외가 롤백되므로 저장 불가. API/Postgres 로그에서만 확인).
--            관리자 권한 부여·회수는 별도 행으로 남지 않고 grants.used_at/method + 신분 확인·감사 기록이 흔적입니다.
--            운영자(DB 소유자)는 이 테이블·함수를 수정할 수 있으므로 위 제한은 운영자 본인에 대한 기술적 차단이 아닙니다.
--   FK/보존 : checked_by·reviewer_id 의 FK 대상·ON DELETE 동작은 저장소에서 확인되지 않았습니다. Part 0 의 0-12 가 읽기 전용으로
--            확인하고, FK 가 CASCADE/SET NULL 이거나 auth.users 외 대상이면 Part A 가 중단됩니다(증빙 소실 방지).
--            NO ACTION/RESTRICT 면 증빙은 보존되지만 V 계정 삭제가 막히므로, V 계정 삭제 전 보존 정책을 별도 결정해야 합니다.
--
-- 실행 순서 (각 단계 별도 승인)
--   Part 0  읽기 전용 준비 점검 (SELECT 1개, 결과 표 1개, 회원 ID 출력 없음)
--   Part A  검증자 확보·오프라인 확인 일정 확정 후: 함수 생성 + 1회용 검증 권한 발급 (한 트랜잭션, 값 2개)
--   Part B  읽기 전용 사후 확인 (SELECT 1개)
--   Part C  종료·권한 회수 (주석 처리됨): V 의 제출 직후 또는 2시간 만료 시 즉시 실행
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 준비 점검 (변경 없음)
--   기대: 0-01·0-02·0-05·0-06·0-09·0-10·0-11·0-12 = OK, 0-03 = OK(관리자 화면 신분 확인 기록 가능),
--         0-12 = CHECK 이면 FK 가 없어 증빙이 고아가 될 수 있음(보존 정책 검토), RISK 면 Part A 중단,
--         0-13 = CHECK(API 가 authenticator 로 접속한다는 점은 SQL Editor 에서 확인 불가 → 적용 후 실계정 시험으로 확인),
--         0-07 = OK(관리자 1명, 그 관리자의 pending 신청 1개, 승인된 관리자 0명, 그 신청의 기존 확인 기록 0건),
--         0-08 = CHECK(사람이 'manual_document'·'school_email' 허용 여부 확인)
-- =====================================================================
with
fn as (
  select to_regprocedure('public.review_teacher_request(uuid,text)') as review,
         to_regprocedure('public.record_teacher_identity_check(uuid,text,boolean)') as identity,
         (select count(*) from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('review_teacher_request', 'record_teacher_identity_check')) as rpc_count
),
guard as (
  select (select count(*) from pg_trigger t
           where ((t.tgrelid = to_regclass('public.teacher_verification_requests')
                   and t.tgname = 'midhigh_no_self_review'
                   and t.tgfoid = to_regprocedure('public.midhigh_block_self_review()'))
               or (t.tgrelid = to_regclass('public.teacher_identity_checks')
                   and t.tgname = 'midhigh_no_self_identity_check'
                   and t.tgfoid = to_regprocedure('public.midhigh_block_self_identity_check()')))
             and t.tgenabled in ('O', 'A')) as active_triggers,
         (select count(*) from pg_proc p
           where p.oid in (to_regprocedure('public.midhigh_block_self_review()'),
                           to_regprocedure('public.midhigh_block_self_identity_check()'))
             and not p.prosecdef
             and coalesce(p.proconfig, '{}') @> array['search_path=""']
             and not has_function_privilege('anon', p.oid, 'EXECUTE')
             and not has_function_privilege('authenticated', p.oid, 'EXECUTE')) as sound_functions
),
adm as (
  select c.oid, c.relforcerowsecurity as force_rls, pg_get_userbyid(c.relowner) as owner
  from pg_class c
  where c.oid = to_regclass('public.midhigh_admins')
),
adm_info as (
  select (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
           where a.attrelid = adm.oid and a.attname = 'user_id' and not a.attisdropped) as user_id_type,
         (select count(*) from pg_constraint k
           where k.conrelid = adm.oid and k.contype in ('p', 'u')
             and k.conkey = array[(select a.attnum from pg_attribute a
                                    where a.attrelid = adm.oid and a.attname = 'user_id')]) as user_id_unique,
         (select coalesce(string_agg(a.attname::text, ', ' order by a.attnum), '없음') from pg_attribute a
           where a.attrelid = adm.oid and a.attnum > 0 and not a.attisdropped and a.attname <> 'user_id'
             and a.attnotnull and not a.atthasdef and a.attidentity = '' and a.attgenerated = '') as required_columns,
         (select coalesce(string_agg(t.tgname || ' enabled=' || t.tgenabled::text, ', ' order by t.tgname), '없음')
            from pg_trigger t where t.tgrelid = adm.oid and not t.tgisinternal) as triggers,
         (select coalesce(string_agg(k.conrelid::regclass::text || '.' || k.conname, ', ' order by 1), '없음')
            from pg_constraint k where k.contype = 'f' and k.confrelid = adm.oid) as referenced_by,
         adm.force_rls, adm.owner,
         (adm.owner = current_user
          or coalesce((select r.rolbypassrls from pg_roles r where r.rolname = current_user), false)) as rls_bypass,
         has_table_privilege(current_user, adm.oid, 'INSERT') and has_table_privilege(current_user, adm.oid, 'DELETE')
           as runner_write
  from adm
),
boot as (
  select (select count(*) from public.midhigh_admins) as admins,
         (select count(*) from public.teacher_verification_requests r
            join public.midhigh_admins a on a.user_id = r.user_id where r.status = 'pending') as admin_pending,
         (select count(*) from public.teacher_verification_requests r
            join public.midhigh_admins a on a.user_id = r.user_id where r.status = 'approved') as admin_approved,
         (select count(*) from public.teacher_identity_checks c
            join public.teacher_verification_requests r on r.id = c.request_id
            join public.midhigh_admins a on a.user_id = r.user_id where r.status = 'pending') as admin_pending_checks
),
types as (
  select (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
           where a.attrelid = to_regclass('public.teacher_verification_requests') and a.attname = 'id') as req_id,
         (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
           where a.attrelid = to_regclass('public.teacher_verification_requests') and a.attname = 'user_id') as req_user
),
attr_raw as (
  select c.col,
         (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
           where a.attrelid = to_regclass(c.tbl) and a.attname = c.col and not a.attisdropped) as col_type,
         (select count(*) from pg_constraint k
           where k.contype = 'f' and k.conrelid = to_regclass(c.tbl)
             and k.conkey @> array[(select a.attnum from pg_attribute a
                                     where a.attrelid = to_regclass(c.tbl) and a.attname = c.col)]) as fk_n,
         (select count(*) from pg_constraint k
           where k.contype = 'f' and k.conrelid = to_regclass(c.tbl)
             and k.conkey = array[(select a.attnum from pg_attribute a
                                    where a.attrelid = to_regclass(c.tbl) and a.attname = c.col)]
             and k.confrelid = to_regclass('auth.users') and k.confdeltype in ('a', 'r')) as fk_safe,
         (select coalesce(string_agg(k.confrelid::regclass::text || '/del=' || k.confdeltype::text, ','), '없음')
            from pg_constraint k
           where k.contype = 'f' and k.conrelid = to_regclass(c.tbl)
             and k.conkey @> array[(select a.attnum from pg_attribute a
                                     where a.attrelid = to_regclass(c.tbl) and a.attname = c.col)]) as fk_desc
  from (values ('public.teacher_identity_checks', 'checked_by'),
               ('public.verification_audit_logs', 'reviewer_id')) as c(tbl, col)
),
attr as (
  select string_agg(r.col || ': type=' || coalesce(r.col_type, '없음') || ' fk=' || r.fk_desc, ' | ' order by r.col) as summary,
         bool_and(coalesce(r.col_type, '') = 'uuid') as all_uuid,
         bool_and(r.fk_n = r.fk_safe) as fks_safe,
         bool_and(r.fk_n > 0) as all_fk
  from attr_raw r
),
names as (
  select to_regnamespace('midhigh_bootstrap') is not null as schema_exists,
         to_regclass('midhigh_bootstrap.operator_verification_grants') is not null as table_exists,
         (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
            and p.proname = 'midhigh_bootstrap_verify_operator') as fn_count
)
select v.k, v.item, v.value, v.expected, v.verdict
from fn, guard, adm_info, boot, types, names, attr
cross join lateral (values
  ('0-01', 'review_teacher_request(uuid,text) 정의 md5',
   coalesce(md5(pg_get_functiondef(fn.review)), '없음'),
   '8e5b0376c73a8cc852b3950929e434f4 (STEP 42-2 실DB 검토값)',
   case when fn.review is not null
         and md5(pg_get_functiondef(fn.review)) = '8e5b0376c73a8cc852b3950929e434f4' then 'OK' else 'RISK' end),
  ('0-02', 'record_teacher_identity_check(uuid,text,boolean) 정의·속성',
   case when fn.identity is null then '없음 (인자 형식 불일치 포함)'
        else format('rpc_count=%s args=%s md5=%s secdef=%s owner=%s anon_exec=%s', fn.rpc_count,
                    pg_get_function_identity_arguments(fn.identity), md5(pg_get_functiondef(fn.identity)),
                    (select p.prosecdef from pg_proc p where p.oid = fn.identity)::text,
                    (select pg_get_userbyid(p.proowner) from pg_proc p where p.oid = fn.identity),
                    has_function_privilege('anon', fn.identity, 'EXECUTE')::text) end,
   'rpc_count=2 args=p_request_id uuid, p_method text, p_confirmed boolean md5=bf62ac6bd15dd552343a92f83c6d8f01 secdef=true owner=postgres anon_exec=false',
   case when fn.identity is not null and fn.rpc_count = 2
         and pg_get_function_identity_arguments(fn.identity) = 'p_request_id uuid, p_method text, p_confirmed boolean'
         and md5(pg_get_functiondef(fn.identity)) = 'bf62ac6bd15dd552343a92f83c6d8f01'
         and (select p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres' from pg_proc p where p.oid = fn.identity)
         and not has_function_privilege('anon', fn.identity, 'EXECUTE') then 'OK' else 'RISK' end),
  ('0-03', 'record_teacher_identity_check authenticated EXECUTE (관리자 화면이 사용)',
   case when fn.identity is null then '없음' else has_function_privilege('authenticated', fn.identity, 'EXECUTE')::text end,
   'true (false 면 승인 기능을 열어도 신분 확인 기록 불가 → 별도 검토)',
   case when fn.identity is not null and has_function_privilege('authenticated', fn.identity, 'EXECUTE')
        then 'OK' else 'CHECK' end),
  ('0-04', 'review_teacher_request EXECUTE (승인 기능 개방 상태)',
   case when fn.review is null then '없음'
        else format('anon=%s authenticated=%s', has_function_privilege('anon', fn.review, 'EXECUTE')::text,
                    has_function_privilege('authenticated', fn.review, 'EXECUTE')::text) end,
   'anon=false (authenticated 는 step41a 적용 전 false, 적용 후 true — 부트스트랩은 어느 쪽이든 가능)',
   case when fn.review is null or has_function_privilege('anon', fn.review, 'EXECUTE') then 'RISK' else 'INFO' end),
  ('0-05', 'STEP 42-2 본인 심사 차단 가드',
   format('active_triggers=%s sound_functions=%s', guard.active_triggers, guard.sound_functions),
   'active_triggers=2 sound_functions=2 (INVOKER, search_path="", anon/authenticated EXECUTE 없음)',
   case when guard.active_triggers = 2 and guard.sound_functions = 2 then 'OK' else 'RISK' end),
  ('0-06', 'midhigh_admins 구조 (트랜잭션 내 임시 행 전제)',
   format('user_id_type=%s user_id_unique=%s other_required=%s triggers=%s referenced_by=%s force_rls=%s owner=%s runner=%s rls_bypass=%s runner_write=%s',
          coalesce(adm_info.user_id_type, '없음'), adm_info.user_id_unique, adm_info.required_columns,
          adm_info.triggers, adm_info.referenced_by, adm_info.force_rls::text, adm_info.owner, current_user,
          adm_info.rls_bypass::text, adm_info.runner_write::text),
   'user_id_type=uuid user_id_unique>=1 other_required=없음 triggers=없음 referenced_by=없음 force_rls=false runner=postgres rls_bypass=true runner_write=true',
   case when adm_info.user_id_type = 'uuid' and adm_info.user_id_unique >= 1 and adm_info.required_columns = '없음'
         and adm_info.triggers = '없음' and adm_info.referenced_by = '없음'
         and not adm_info.force_rls and current_user = 'postgres'
         and adm_info.rls_bypass and adm_info.runner_write then 'OK' else 'RISK' end),
  ('0-07', '부트스트랩 대상 상태',
   format('admins=%s admin_pending=%s admin_approved=%s admin_pending_checks=%s',
          boot.admins, boot.admin_pending, boot.admin_approved, boot.admin_pending_checks),
   'admins=1 admin_pending=1 admin_approved=0 admin_pending_checks=0 (기존 확인 기록이 있으면 출처 검토 전 중단)',
   case when boot.admins = 1 and boot.admin_pending = 1 and boot.admin_approved = 0 and boot.admin_pending_checks = 0
        then 'OK' else 'CHECK' end),
  ('0-08', 'teacher_identity_checks CHECK 제약 (확인 방법 값)',
   coalesce((select string_agg(k.conname || ': ' || pg_get_constraintdef(k.oid), ' | ' order by k.conname)
               from pg_constraint k
              where k.conrelid = to_regclass('public.teacher_identity_checks') and k.contype = 'c'),
            '없음 (값 검사는 RPC 본문이 담당)'),
   'manual_document, school_email 이 허용되는지 사람이 확인',
   'CHECK'),
  ('0-09', '신청 id·user_id 형식', format('id=%s user_id=%s', coalesce(types.req_id, '없음'), coalesce(types.req_user, '없음')),
   'id=uuid user_id=uuid',
   case when types.req_id = 'uuid' and types.req_user = 'uuid' then 'OK' else 'RISK' end),
  ('0-10', '부트스트랩 이름 사용 여부',
   format('schema=%s table=%s function=%s', names.schema_exists::text, names.table_exists::text, names.fn_count),
   'function=0 (schema·table 은 이전 실행 기록이면 true 가능)',
   case when names.fn_count = 0 then 'OK' else 'RISK' end),
  ('0-11', 'public 스키마 CREATE (definer 함수 탈취 방지)',
   format('anon=%s authenticated=%s', has_schema_privilege('anon', 'public', 'CREATE')::text,
          has_schema_privilege('authenticated', 'public', 'CREATE')::text),
   'anon=false authenticated=false',
   case when has_schema_privilege('anon', 'public', 'CREATE')
          or has_schema_privilege('authenticated', 'public', 'CREATE') then 'RISK' else 'OK' end),
  ('0-12', '확인자·심사자 기록 컬럼과 FK (임시 검증자 계정의 증빙 보존)',
   attr.summary,
   'checked_by·reviewer_id = uuid, FK 는 auth.users 단일 참조 + NO ACTION(a)/RESTRICT(r). CASCADE(c)·SET NULL(n)·SET DEFAULT(d) 이면 계정 삭제 시 증빙 소실',
   case when not attr.all_uuid or not attr.fks_safe then 'RISK'
        when not attr.all_fk then 'CHECK' else 'OK' end),
  ('0-13', 'API 접속 역할 (직접 DB 세션 거절의 전제)',
   format('authenticator_exists=%s authenticator_in_authenticated=%s runner_session_user=%s',
          exists (select 1 from pg_roles r where r.rolname = 'authenticator')::text,
          case when exists (select 1 from pg_roles r where r.rolname = 'authenticator')
               then pg_has_role('authenticator', 'authenticated', 'MEMBER')::text else '없음' end,
          session_user),
   'authenticator_exists=true authenticator_in_authenticated=true (실제 API 접속 역할은 적용 후 실계정 호출로 확인)',
   case when not exists (select 1 from pg_roles r where r.rolname = 'authenticator') then 'RISK' else 'CHECK' end)
) v(k, item, value, expected, verdict)
order by v.k;


-- =====================================================================
-- Part A. 적용 (한 트랜잭션)
--   전제: Part 0 결과 검토 완료, 실존 검증자 V 확보, V 가 운영자 신분·재직 증빙을 직접 확인할 일정 확정,
--         V 가 일반 회원으로 가입해 둔 상태. V 의 user id 는 SQL Editor 에서만 채우고 저장소·대화에 남기지 않습니다.
-- =====================================================================
begin;

-- A-1. 사람이 채워야 하는 값 2개. placeholder 그대로면 A-2 게이트에서 항상 중단됩니다.
set local step42_3.verifier = 'REPLACE_WITH_VERIFIER_USER_ID';
set local step42_3.confirm = 'NOT_CONFIRMED';   -- V 가 운영자와 다른 실존 인물이고 Part 0 을 검토했다면 'INDEPENDENT_VERIFIER_CONFIRMED'

-- A-2. 게이트: 하나라도 어긋나면 예외로 중단 (트랜잭션 전체 롤백, 아무것도 만들어지지 않음)
do $$
declare
  v_review   oid := to_regprocedure('public.review_teacher_request(uuid,text)');
  v_identity oid := to_regprocedure('public.record_teacher_identity_check(uuid,text,boolean)');
  v_admins   regclass := to_regclass('public.midhigh_admins');
  v_req      regclass := to_regclass('public.teacher_verification_requests');
  v_verifier uuid;
  v_subject  uuid;
  v_checks   regclass := to_regclass('public.teacher_identity_checks');
  v_audit    regclass := to_regclass('public.verification_audit_logs');
  v_chk_att  smallint;
  v_rev_att  smallint;
begin
  if coalesce(current_setting('step42_3.confirm', true), '') <> 'INDEPENDENT_VERIFIER_CONFIRMED' then
    raise exception 'step42_3 abort: independent verifier not confirmed by a human (step42_3.confirm)';
  end if;
  begin
    v_verifier := current_setting('step42_3.verifier', true)::uuid;
  exception when invalid_text_representation then
    raise exception 'step42_3 abort: step42_3.verifier is not a user id';
  end;
  if v_verifier is null then
    raise exception 'step42_3 abort: step42_3.verifier is not set';
  end if;
  if current_user <> 'postgres' then
    raise exception 'step42_3 abort: run as postgres (owner of the reviewed RPCs)';
  end if;

  -- 기존 RPC: STEP 42-2 에서 검토한 정의 그대로여야 함
  if v_review is null or v_identity is null
     or (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
           and p.proname in ('review_teacher_request', 'record_teacher_identity_check')) <> 2 then
    raise exception 'step42_3 abort: reviewed RPC signatures not found or overloaded';
  end if;
  if pg_get_function_identity_arguments(v_identity) <> 'p_request_id uuid, p_method text, p_confirmed boolean' then
    raise exception 'step42_3 abort: record_teacher_identity_check argument names differ';
  end if;
  if md5(pg_get_functiondef(v_review)) <> '8e5b0376c73a8cc852b3950929e434f4'
     or md5(pg_get_functiondef(v_identity)) <> 'bf62ac6bd15dd552343a92f83c6d8f01' then
    raise exception 'step42_3 abort: RPC definition differs from the STEP 42-2 reviewed md5';
  end if;
  if exists (select 1 from pg_proc p where p.oid in (v_review, v_identity)
             and not (p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres')) then
    raise exception 'step42_3 abort: RPCs must be SECURITY DEFINER owned by postgres';
  end if;
  if has_function_privilege('anon', v_review, 'EXECUTE') or has_function_privilege('anon', v_identity, 'EXECUTE') then
    raise exception 'step42_3 abort: anon can execute an approval RPC';
  end if;

  -- STEP 42-2 가드: 활성 + 함수 무결성
  if not exists (select 1 from pg_trigger t
                 where t.tgrelid = v_req and t.tgname = 'midhigh_no_self_review'
                   and t.tgfoid = to_regprocedure('public.midhigh_block_self_review()')
                   and t.tgenabled in ('O', 'A'))
     or not exists (select 1 from pg_trigger t
                    where t.tgrelid = to_regclass('public.teacher_identity_checks')
                      and t.tgname = 'midhigh_no_self_identity_check'
                      and t.tgfoid = to_regprocedure('public.midhigh_block_self_identity_check()')
                      and t.tgenabled in ('O', 'A')) then
    raise exception 'step42_3 abort: STEP 42-2 self-review guard missing or disabled';
  end if;
  if exists (select 1 from pg_proc p
             where p.oid in (to_regprocedure('public.midhigh_block_self_review()'),
                             to_regprocedure('public.midhigh_block_self_identity_check()'))
               and (p.prosecdef
                    or not coalesce(p.proconfig, '{}') @> array['search_path=""']
                    or p.prosrc !~ 'auth\.uid\(\)' or p.prosrc !~ '42501'
                    or has_function_privilege('anon', p.oid, 'EXECUTE')
                    or has_function_privilege('authenticated', p.oid, 'EXECUTE'))) then
    raise exception 'step42_3 abort: STEP 42-2 guard functions were altered';
  end if;

  -- midhigh_admins: 트랜잭션 내 임시 행을 안전하게 넣고 지울 수 있는 구조인지
  if v_admins is null or v_req is null then
    raise exception 'step42_3 abort: midhigh_admins or teacher_verification_requests not found';
  end if;
  if (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
      where a.attrelid = v_admins and a.attname = 'user_id' and not a.attisdropped) is distinct from 'uuid' then
    raise exception 'step42_3 abort: midhigh_admins.user_id is not uuid';
  end if;
  if not exists (select 1 from pg_constraint k
                 where k.conrelid = v_admins and k.contype in ('p', 'u')
                   and k.conkey = array[(select a.attnum from pg_attribute a
                                          where a.attrelid = v_admins and a.attname = 'user_id')]) then
    raise exception 'step42_3 abort: midhigh_admins.user_id is not unique';
  end if;
  if exists (select 1 from pg_attribute a
             where a.attrelid = v_admins and a.attnum > 0 and not a.attisdropped and a.attname <> 'user_id'
               and a.attnotnull and not a.atthasdef and a.attidentity = '' and a.attgenerated = '') then
    raise exception 'step42_3 abort: midhigh_admins has other required columns (unreviewed structure)';
  end if;
  if exists (select 1 from pg_trigger t where t.tgrelid = v_admins and not t.tgisinternal) then
    raise exception 'step42_3 abort: midhigh_admins has triggers (unreviewed side effects)';
  end if;
  -- 임시 관리자 행 삭제가 확인·감사 기록으로 CASCADE/SET NULL 되거나 막히지 않아야 함
  if exists (select 1 from pg_constraint k where k.contype = 'f' and k.confrelid = v_admins) then
    raise exception 'step42_3 abort: other tables reference midhigh_admins (temporary row removal could cascade)';
  end if;
  if (select c.relforcerowsecurity from pg_class c where c.oid = v_admins) then
    raise exception 'step42_3 abort: midhigh_admins forces RLS on its owner';
  end if;
  if not (pg_get_userbyid((select c.relowner from pg_class c where c.oid = v_admins)) = current_user
          or coalesce((select r.rolbypassrls from pg_roles r where r.rolname = current_user), false)) then
    raise exception 'step42_3 abort: postgres would be subject to RLS on midhigh_admins';
  end if;
  if not (has_table_privilege(current_user, v_admins, 'INSERT') and has_table_privilege(current_user, v_admins, 'DELETE')) then
    raise exception 'step42_3 abort: postgres cannot insert/delete midhigh_admins rows';
  end if;
  if (select format_type(a.atttypid, a.atttypmod) from pg_attribute a where a.attrelid = v_req and a.attname = 'id')
       is distinct from 'uuid'
     or (select format_type(a.atttypid, a.atttypmod) from pg_attribute a where a.attrelid = v_req and a.attname = 'user_id')
       is distinct from 'uuid' then
    raise exception 'step42_3 abort: teacher_verification_requests.id/user_id are not uuid';
  end if;

  -- 부트스트랩 대상: 관리자 1명, 그 관리자의 pending 신청 1개, 승인된 관리자 0명
  if (select count(*) from public.midhigh_admins) <> 1 then
    raise exception 'step42_3 abort: bootstrap applies only while exactly one admin exists';
  end if;
  if (select count(*) from public.teacher_verification_requests r
        join public.midhigh_admins a on a.user_id = r.user_id where r.status = 'pending') <> 1 then
    raise exception 'step42_3 abort: the admin must have exactly one pending request';
  end if;
  if exists (select 1 from public.teacher_verification_requests r
               join public.midhigh_admins a on a.user_id = r.user_id where r.status = 'approved') then
    raise exception 'step42_3 abort: an admin is already approved (use the normal review flow)';
  end if;
  if exists (select 1 from public.teacher_identity_checks c
               join public.teacher_verification_requests r on r.id = c.request_id
               join public.midhigh_admins a on a.user_id = r.user_id where r.status = 'pending') then
    raise exception 'step42_3 abort: the operator request already has an identity check (review its origin first)';
  end if;
  select a.user_id into v_subject from public.midhigh_admins a;

  -- 검증자: 실제 가입 계정, 운영자와 다른 계정, 관리자가 아님
  if not exists (select 1 from auth.users u where u.id = v_verifier) then
    raise exception 'step42_3 abort: verifier account not found';
  end if;
  if v_verifier = v_subject or exists (select 1 from public.midhigh_admins a where a.user_id = v_verifier) then
    raise exception 'step42_3 abort: verifier must be a different, non-admin account';
  end if;

  select a.attnum into v_chk_att from pg_attribute a
   where a.attrelid = v_checks and a.attname = 'checked_by' and not a.attisdropped;
  select a.attnum into v_rev_att from pg_attribute a
   where a.attrelid = v_audit and a.attname = 'reviewer_id' and not a.attisdropped;
  if v_chk_att is null or v_rev_att is null
     or (select a.atttypid from pg_attribute a where a.attrelid = v_checks and a.attnum = v_chk_att) is distinct from 'uuid'::regtype
     or (select a.atttypid from pg_attribute a where a.attrelid = v_audit and a.attnum = v_rev_att) is distinct from 'uuid'::regtype then
    raise exception 'step42_3 abort: checked_by / reviewer_id columns not found as uuid (attribution unverified)';
  end if;
  if exists (select 1 from pg_constraint k
             where k.contype = 'f'
               and ((k.conrelid = v_checks and k.conkey @> array[v_chk_att])
                 or (k.conrelid = v_audit and k.conkey @> array[v_rev_att]))
               and not (k.confrelid = to_regclass('auth.users') and k.conkey in (array[v_chk_att], array[v_rev_att])
                        and k.confdeltype in ('a', 'r'))) then
    raise exception 'step42_3 abort: checked_by / reviewer_id FK is not a plain auth.users reference (evidence could be cascaded or nulled)';
  end if;
  if not exists (select 1 from pg_roles r where r.rolname = 'authenticator') then
    raise exception 'step42_3 abort: authenticator role not found (direct-session rejection cannot be relied on)';
  end if;

  -- 이름 충돌·이전 실행 흔적
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
             and p.proname = 'midhigh_bootstrap_verify_operator') then
    raise exception 'step42_3 abort: bootstrap function already exists (run Part C first)';
  end if;
  if to_regnamespace('midhigh_bootstrap') is not null then
    if pg_get_userbyid((select n.nspowner from pg_namespace n where n.nspname = 'midhigh_bootstrap')) <> current_user
       or has_schema_privilege('anon', 'midhigh_bootstrap', 'USAGE')
       or has_schema_privilege('authenticated', 'midhigh_bootstrap', 'USAGE') then
      raise exception 'step42_3 abort: schema midhigh_bootstrap exists with unexpected owner or member access';
    end if;
  end if;
  if to_regclass('midhigh_bootstrap.operator_verification_grants') is not null then
    if pg_get_userbyid((select c.relowner from pg_class c
                        where c.oid = to_regclass('midhigh_bootstrap.operator_verification_grants'))) <> current_user then
      raise exception 'step42_3 abort: grant table has an unexpected owner';
    end if;
    if not exists (select 1 from pg_constraint k
                   where k.conrelid = to_regclass('midhigh_bootstrap.operator_verification_grants')
                     and k.conname = 'operator_verification_grants_window' and k.contype = 'c'
                     and pg_get_constraintdef(k.oid) like '%02:00:00%') then
      raise exception 'step42_3 abort: existing grant table lacks the 2-hour window CHECK (run Part C first)';
    end if;
    if exists (select 1 from midhigh_bootstrap.operator_verification_grants g
               where g.used_at is null and g.revoked_at is null) then
      raise exception 'step42_3 abort: an unused grant is still open (run Part C first)';
    end if;
  end if;

  if has_schema_privilege('anon', 'public', 'CREATE') or has_schema_privilege('authenticated', 'public', 'CREATE') then
    raise exception 'step42_3 abort: members can create objects in schema public (definer function hijack risk)';
  end if;
end
$$;

-- A-3. 검증 권한 기록 (API 비노출 스키마, 회원 접근 없음, 증빙 보존을 위해 FK·CASCADE 없음)
create schema if not exists midhigh_bootstrap;
revoke all on schema midhigh_bootstrap from public, anon, authenticated, service_role;

create table if not exists midhigh_bootstrap.operator_verification_grants (
  id               uuid primary key default gen_random_uuid(),
  request_id       uuid not null,
  subject_user_id  uuid not null,
  verifier_user_id uuid not null,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null,
  used_at          timestamptz,
  revoked_at       timestamptz,
  method           text,
  constraint operator_verification_grants_distinct check (verifier_user_id <> subject_user_id),
  constraint operator_verification_grants_window check (expires_at > created_at and expires_at <= created_at + interval '2 hours'),
  constraint operator_verification_grants_method check (method is null or method in ('school_email', 'manual_document')),
  constraint operator_verification_grants_used check ((used_at is null) = (method is null)),
  constraint operator_verification_grants_final check (used_at is null or revoked_at is null)
);
revoke all on table midhigh_bootstrap.operator_verification_grants from public, anon, authenticated, service_role;
alter table midhigh_bootstrap.operator_verification_grants enable row level security;
create unique index if not exists operator_verification_grants_open_verifier
  on midhigh_bootstrap.operator_verification_grants (verifier_user_id) where used_at is null and revoked_at is null;
create unique index if not exists operator_verification_grants_open_request
  on midhigh_bootstrap.operator_verification_grants (request_id) where used_at is null and revoked_at is null;

-- A-4. 검증자 전용 1회용 함수 (SECURITY DEFINER, search_path 고정, 모든 객체 스키마 명시, 동적 SQL 없음)
create function public.midhigh_bootstrap_verify_operator(p_method text, p_confirmed boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid     uuid := auth.uid();
  v_grant   midhigh_bootstrap.operator_verification_grants%rowtype;
  v_owner   uuid;
  v_status  text;
  v_removed integer;
  v_audit_n integer;
begin
  if v_uid is null then
    raise exception 'midhigh bootstrap: login required' using errcode = '42501';
  end if;
  -- API(PostgREST) 세션은 session_user 가 authenticator 라 통과. DB 직접 세션(SQL Editor 등)에서 claims 를 흉내 내는 호출은 거절
  if session_user = current_user then
    raise exception 'midhigh bootstrap: direct database sessions are not allowed' using errcode = '42501';
  end if;

  select g.* into v_grant
  from midhigh_bootstrap.operator_verification_grants g
  where g.verifier_user_id = v_uid
    and g.used_at is null
    and g.revoked_at is null
    and g.expires_at > now()
  for update;
  if not found then
    raise exception 'midhigh bootstrap: no active verification grant' using errcode = '42501';
  end if;

  if p_confirmed is not true or p_method is null or p_method not in ('school_email', 'manual_document') then
    raise exception 'midhigh bootstrap: verifier attestation is incomplete' using errcode = '22023';
  end if;

  if md5(pg_get_functiondef('public.review_teacher_request(uuid,text)'::regprocedure)) <> '8e5b0376c73a8cc852b3950929e434f4'
     or md5(pg_get_functiondef('public.record_teacher_identity_check(uuid,text,boolean)'::regprocedure))
        <> 'bf62ac6bd15dd552343a92f83c6d8f01' then
    raise exception 'midhigh bootstrap: reviewed RPC definition changed' using errcode = '55000';
  end if;
  if (select count(*) from pg_catalog.pg_trigger t
      where ((t.tgrelid = 'public.teacher_verification_requests'::regclass and t.tgname = 'midhigh_no_self_review'
              and t.tgfoid = 'public.midhigh_block_self_review()'::regprocedure)
          or (t.tgrelid = 'public.teacher_identity_checks'::regclass and t.tgname = 'midhigh_no_self_identity_check'
              and t.tgfoid = 'public.midhigh_block_self_identity_check()'::regprocedure))
        and t.tgenabled in ('O', 'A')) <> 2 then
    raise exception 'midhigh bootstrap: self-review guard missing or disabled' using errcode = '55000';
  end if;

  if exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'midhigh bootstrap: verifier must not be an admin' using errcode = '42501';
  end if;
  if (select count(*) from public.midhigh_admins) <> 1
     or not exists (select 1 from public.midhigh_admins a where a.user_id = v_grant.subject_user_id) then
    raise exception 'midhigh bootstrap: subject is no longer the only admin' using errcode = '55000';
  end if;
  if exists (select 1 from public.teacher_verification_requests r
               join public.midhigh_admins a on a.user_id = r.user_id
              where r.status = 'approved') then
    raise exception 'midhigh bootstrap: an admin is already approved' using errcode = '55000';
  end if;

  select r.user_id, r.status into v_owner, v_status
  from public.teacher_verification_requests r
  where r.id = v_grant.request_id
  for update;
  if not found
     or v_owner is distinct from v_grant.subject_user_id
     or v_status is distinct from 'pending'
     or v_owner = v_uid then
    raise exception 'midhigh bootstrap: target is not the pending operator request' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.teacher_identity_checks c where c.request_id = v_grant.request_id) then
    raise exception 'midhigh bootstrap: operator request already has an identity check' using errcode = '55000';
  end if;

  -- 이 트랜잭션 안에서만 검증자를 관리자 테이블에 둔다 (아래에서 삭제, 실패 시 전체 롤백)
  select count(*) into v_audit_n from public.verification_audit_logs l where l.reviewer_id = v_uid;
  insert into public.midhigh_admins (user_id) values (v_uid);

  perform public.record_teacher_identity_check(
    p_request_id => v_grant.request_id, p_method => p_method, p_confirmed => true);
  if not exists (select 1 from public.teacher_identity_checks c where c.request_id = v_grant.request_id) then
    raise exception 'midhigh bootstrap: identity check was not recorded' using errcode = '55000';
  end if;
  perform public.review_teacher_request(v_grant.request_id, 'approved');

  -- 기존 RPC 가 실제로 V 를 확인자·심사자로 기록했는지 단언 (미확인 가정 방지, 어긋나면 전체 롤백)
  if exists (select 1 from public.teacher_identity_checks c
              where c.request_id = v_grant.request_id and c.checked_by is distinct from v_uid)
     or not exists (select 1 from public.teacher_identity_checks c
                     where c.request_id = v_grant.request_id and c.checked_by = v_uid) then
    raise exception 'midhigh bootstrap: identity check was not attributed to the verifier' using errcode = '55000';
  end if;
  if (select count(*) from public.verification_audit_logs l where l.reviewer_id = v_uid) <= v_audit_n then
    raise exception 'midhigh bootstrap: review audit row was not attributed to the verifier' using errcode = '55000';
  end if;

  delete from public.midhigh_admins a where a.user_id = v_uid;
  get diagnostics v_removed = row_count;
  if v_removed <> 1 or exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'midhigh bootstrap: temporary reviewer row not removed' using errcode = '55000';
  end if;
  if not exists (select 1 from public.teacher_identity_checks c where c.request_id = v_grant.request_id) then
    raise exception 'midhigh bootstrap: identity check lost after reviewer row removal' using errcode = '55000';
  end if;

  select r.status into v_status from public.teacher_verification_requests r where r.id = v_grant.request_id;
  if v_status is distinct from 'approved' then
    raise exception 'midhigh bootstrap: request was not approved' using errcode = '55000';
  end if;

  update midhigh_bootstrap.operator_verification_grants g
     set used_at = now(), method = p_method
   where g.id = v_grant.id;
end
$fn$;

-- Supabase 기본 권한이 새 public 함수에 EXECUTE 를 자동 부여하므로 회수 후 authenticated 에만 부여
-- (함수 본문이 발급된 검증 권한을 판정. 권한 없는 회원은 42501)
revoke all on function public.midhigh_bootstrap_verify_operator(text, boolean) from public, anon, service_role;
grant execute on function public.midhigh_bootstrap_verify_operator(text, boolean) to authenticated;

-- A-5. 1회용 검증 권한 발급: 대상은 유일한 관리자의 pending 신청 1건(게이트가 확인), 2시간 후 만료
insert into midhigh_bootstrap.operator_verification_grants (request_id, subject_user_id, verifier_user_id, expires_at)
select r.id, r.user_id, current_setting('step42_3.verifier')::uuid, now() + interval '2 hours'
from public.teacher_verification_requests r
join public.midhigh_admins a on a.user_id = r.user_id
where r.status = 'pending';

-- A-6. 사후 확인: 하나라도 어긋나면 전체 롤백
do $$
declare
  v_fn oid := to_regprocedure('public.midhigh_bootstrap_verify_operator(text,boolean)');
begin
  if md5(pg_get_functiondef('public.review_teacher_request(uuid,text)'::regprocedure)) <> '8e5b0376c73a8cc852b3950929e434f4'
     or md5(pg_get_functiondef('public.record_teacher_identity_check(uuid,text,boolean)'::regprocedure))
        <> 'bf62ac6bd15dd552343a92f83c6d8f01' then
    raise exception 'step42_3 abort: RPC definition changed during apply';
  end if;
  if v_fn is null or not exists (select 1 from pg_proc p where p.oid = v_fn and p.prosecdef
                                   and pg_get_userbyid(p.proowner) = current_user
                                   and coalesce(p.proconfig, '{}') @> array['search_path=""']) then
    raise exception 'step42_3 abort: bootstrap function attributes unexpected';
  end if;
  if has_function_privilege('anon', v_fn, 'EXECUTE') or has_function_privilege('service_role', v_fn, 'EXECUTE')
     or not has_function_privilege('authenticated', v_fn, 'EXECUTE') then
    raise exception 'step42_3 abort: bootstrap function EXECUTE must be authenticated only';
  end if;
  if has_schema_privilege('anon', 'midhigh_bootstrap', 'USAGE')
     or has_schema_privilege('authenticated', 'midhigh_bootstrap', 'USAGE')
     or has_table_privilege('anon', 'midhigh_bootstrap.operator_verification_grants', 'SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('authenticated', 'midhigh_bootstrap.operator_verification_grants', 'SELECT,INSERT,UPDATE,DELETE')
     or not (select c.relrowsecurity from pg_class c
             where c.oid = 'midhigh_bootstrap.operator_verification_grants'::regclass) then
    raise exception 'step42_3 abort: grant table is reachable by members';
  end if;
  if (select count(*) from midhigh_bootstrap.operator_verification_grants g
      where g.used_at is null and g.revoked_at is null and g.expires_at > now()) <> 1 then
    raise exception 'step42_3 abort: expected exactly one open grant';
  end if;
  if (select count(*) from public.midhigh_admins) <> 1 then
    raise exception 'step42_3 abort: admin count changed';
  end if;
end
$$;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 확인 (회원 ID 출력 없음)
--   V 제출 전 기대: fn_exists=true, open_grants=1, used_grants=0
--   V 제출 후 기대: used_grants=1, last_request_status=approved, last_identity_check=true,
--                   verifier_is_admin=false, admins=1, admin_approved=1
--   Part C 후 기대: fn_exists=false, open_grants=0
-- =====================================================================
select to_regprocedure('public.midhigh_bootstrap_verify_operator(text,boolean)') is not null as fn_exists,
       (select count(*) from midhigh_bootstrap.operator_verification_grants g
         where g.used_at is null and g.revoked_at is null and g.expires_at > now()) as open_grants,
       (select count(*) from midhigh_bootstrap.operator_verification_grants g
         where g.used_at is null and g.revoked_at is null and g.expires_at <= now()) as expired_unrevoked,
       (select count(*) from midhigh_bootstrap.operator_verification_grants g where g.used_at is not null) as used_grants,
       (select count(*) from midhigh_bootstrap.operator_verification_grants g where g.revoked_at is not null) as revoked_grants,
       (select r.status from midhigh_bootstrap.operator_verification_grants g
          join public.teacher_verification_requests r on r.id = g.request_id
         where g.used_at is not null order by g.used_at desc limit 1) as last_request_status,
       (select g.method from midhigh_bootstrap.operator_verification_grants g
         where g.used_at is not null order by g.used_at desc limit 1) as last_method,
       (select exists (select 1 from public.teacher_identity_checks c where c.request_id = g.request_id)
          from midhigh_bootstrap.operator_verification_grants g
         where g.used_at is not null order by g.used_at desc limit 1) as last_identity_check,
       exists (select 1 from midhigh_bootstrap.operator_verification_grants g
                 join public.midhigh_admins a on a.user_id = g.verifier_user_id) as verifier_is_admin,
       (select count(*) from public.midhigh_admins) as admins,
       (select count(*) from public.teacher_verification_requests r
          join public.midhigh_admins a on a.user_id = r.user_id where r.status = 'approved') as admin_approved;


-- =====================================================================
-- Part C. 종료·권한 회수 (주석 처리됨)
--   V 의 제출 직후(Part B 확인 후) 또는 2시간 만료 시 즉시 주석을 해제해 실행합니다.
--   함수를 삭제해 경로를 없애고, 미사용 권한은 철회 기록을 남깁니다. 검증 권한 기록(증빙)은 삭제하지 않습니다.
--   V 의 관리자 행은 호출 트랜잭션 안에서 이미 삭제되므로 지속되는 관리자 권한은 없습니다. 이후 검증자 화면도 삭제합니다.
--   다시 발급하려면 Part 0 → Part A 를 새로 승인받아 실행합니다.
-- =====================================================================
-- begin;
-- drop function if exists public.midhigh_bootstrap_verify_operator(text, boolean);
-- update midhigh_bootstrap.operator_verification_grants set revoked_at = now() where used_at is null and revoked_at is null;
-- commit;
