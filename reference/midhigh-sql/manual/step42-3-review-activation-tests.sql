-- =====================================================================
-- MIDHIGH STEP 42-3 - 관리자 승인 기능 활성화 시험 (항상 자동 롤백)
--
-- 상태: 작성만 완료. 실제 Supabase 에서 실행하지 않았습니다. (실행은 별도 승인 후)
--
-- 성격
--   * 이 파일은 DO 블록 1개입니다. 블록은 마지막에 결과표를 담은 예외를 '항상' 발생시키므로
--     시험 중 일어난 모든 변경(성공해서는 안 되는 호출이 성공한 경우 포함)이 롤백되어 DB 에 아무것도 남지 않습니다.
--     SQL Editor 에는 오류 형태로 'STEP42_3 RESULT (자동 롤백)' 결과표가 표시됩니다. 이것이 정상 출력입니다.
--   * 각 시험은 하위 블록에서 역할·JWT claim 을 트랜잭션 로컬로 바꿔 호출하고, 호출이 성공하면 표식 예외로
--     그 하위 블록만 즉시 되돌립니다. 결과표에는 회원 ID 를 출력하지 않습니다(UUID 는 <id> 로 가림).
--   * SQL Editor 기본 역할(postgres)로 실행합니다. anon·authenticated 로 전환할 수 없으면 시험하지 않고 중단합니다.
--   * 역할·claim 모의 시험이지 실제 로그인 JWT/PostgREST 시험은 아닙니다. 실제 계정 세션 시험도 별도로 필요합니다.
--     동의받은 비관리자 실계정 ID 를 실행 시 세션 설정으로 지정해야 하며, 가상 계정을 만들거나 임의 회원을 고르지 않습니다.
--     이 파일에는 회원 UUID 를 쓰지 않습니다(저장소·이력에 남지 않도록 값은 아래 '실행 방법'의 세션 설정으로만 전달).
--
-- 실행 방법 (SQL Editor 새 탭 1개, 아래 [설정 블록] 다음에 이 파일의 DO 블록 전체를 이어 붙여 한 번에 실행)
--   [설정 블록] <...> 는 운영자가 실행 직전에 채우고, 채운 탭은 저장·공유하지 않습니다. 값은 트랜잭션 로컬이라
--   DO 블록의 마지막 예외와 함께 사라집니다. 설정이 누락되면 시험하지 않고 중단합니다(기본값=중단).
--     select set_config('step42_3.nonadmin_user_id', '<동의받은 비관리자 회원 UUID>', true),
--            set_config('step42_3.nonadmin_consent', 'CONSENTED_REAL_NONADMIN_ACCOUNT', true);
--   T3·T4 도 시험할 때만 위 select 에 다음 3개를 추가합니다(없으면 T3·T4 는 SKIP).
--            set_config('step42_3.include_member_rows', 'yes', true),
--            set_config('step42_3.member_request_id', '<동의받은 시험용 pending 신청 UUID>', true),
--            set_config('step42_3.member_consent', 'CONSENTED_MEMBER_REQUEST', true)
--   T4 는 운영자가 해당 신청자의 실제 교사 신분을 이미 확인한 경우에만 다음도 추가합니다(없으면 T3 만 수행, T4 SKIP).
--            set_config('step42_3.identity_verified', 'IDENTITY_VERIFIED_BY_OPERATOR', true)
--   ※ T4 는 신분 확인 기록 RPC 를 confirmed=true 로 호출합니다. 롤백되더라도 확인하지 않은 신청에 이 서약을 하지 않습니다.
--   ※ SQL Editor 가 문장을 나누어 별도 트랜잭션으로 실행하면 설정이 사라져 이 파일은 안전하게 중단됩니다(쓰기 없음).
--
-- 실행 시점 (자동 판별)
--   mode=definer-claims     : step41a Part A 적용 전. 승인 RPC 의 authenticated EXECUTE 가 닫혀 있으므로
--                             관리자 시험은 postgres 세션 + 관리자 JWT claim 으로 RPC 본문·가드를 검사합니다.
--                             (관리자 본인 신청이 pending 인 지금, 즉 부트스트랩 전에 실행해야 T2 를 시험할 수 있습니다)
--   mode=authenticated-role : step41a Part A 적용 후. 모든 회원 시험을 실제 authenticated 역할로 호출합니다.
--
-- 시험 항목과 기대 결과
--   P1 실행 모드·EXECUTE 상태 (INFO)          P2 두 RPC 정의 md5 = STEP 42-2 검토값 (PASS)
--   P3 본인 심사 차단 가드 활성 (PASS)
--   T0a anon → review_teacher_request              : 42501 (PASS)
--   T0b anon → record_teacher_identity_check       : 42501 (PASS)
--   T1a 비관리자 회원 → review_teacher_request      : 42501 (PASS)  ※ 적용 전에는 EXECUTE 거부, 적용 후에는 RPC 관리자 검사
--   T1b 비관리자 회원 → record_teacher_identity_check: 42501 (PASS)
--   T2a 관리자 → 본인 신청 신분 확인 기록           : 42501 'reviewers cannot record ...' (PASS)
--   T2b 관리자 → 본인 신청 거절                     : 42501 'reviewers cannot decide ...' (PASS),
--                                                    RPC 의 다른 검사가 먼저 거절하면 CHECK(가드 미도달, 메시지 확인)
--   T2c 관리자 → 본인 신청 승인                     : 오류 원인 확인 (CHECK); 신분 확인 부족과 자기 승인 가드를 구분
--   T5  관리자 → 잘못된 결정 값                     : RPC 입력 검사에 의한 거절인지 확인 (CHECK)
--   T6  관리자 → 존재하지 않는 신청                 : 대상 없음에 의한 거절인지 확인 (CHECK)
--   S1  위 시험 전후 신청·회원 상태·확인 기록·감사 기록·관리자 수 동일 (PASS)
--   T3  (선택) 관리자 → 신분 확인 없는 다른 회원 신청 승인 : 신분 확인 부족에 의한 거절인지 확인 (CHECK)
--   T4  (선택) 관리자 → 다른 회원 신청: 확인 기록 → 승인 → 같은 트랜잭션에서 신청·회원 상태 approved,
--               확인 기록·감사 기록 증가 확인 → 재승인 오류 → 거절 오류 (CHECK: 두 오류의 pending 검증 사유 확인)
--   T3·T4 는 실제 회원 신청 행을 (롤백되는) 트랜잭션 안에서 다루므로 기본값은 SKIP 입니다.
--   별도 승인 후에만 include_member_rows 와 동의받은 신청 ID 를 지정합니다(위 '실행 방법').
--   롤백은 허위 확인이나 동의 없는 시험의 근거가 아닙니다.
--
-- 항목별 기대 SQLSTATE·문구 (STEP 42-2 가드 원문 기준. 가드는 auth.uid() 가 NULL 이면 통과하므로 claim 의 sub 로 시험)
--   T0a/T0b : 42501 (EXECUTE 거부, 'permission denied for function ...')                       → PASS
--   T1a     : 42501. 적용 전(definer-claims)은 EXECUTE 거부, 적용 후(authenticated-role)는 RPC 관리자 검사 → PASS
--             (적용 후 42501 이 아닌 다른 SQLSTATE 의 거절이면 CHECK: 문구가 '관리자 아님' 계열인지 RPC 본문과 대조)
--   T1b     : authenticated 에 EXECUTE 가 열려 있으므로 RPC 관리자 검사가 거절. 42501 이면 PASS, 다른 SQLSTATE 면
--             CHECK (거절 자체는 확인됨. 원문 SQLSTATE·문구는 저장소에 없으므로 정의 전문과 대조)
--   T2a     : 42501 'midhigh: reviewers cannot record an identity check for their own request'  → PASS
--   T2b     : 42501 'midhigh: reviewers cannot decide their own teacher verification request'   → PASS
--             (다른 SQLSTATE·문구면 RPC 의 다른 검사가 먼저 거절한 것: CHECK, 가드 미도달이므로 정의 전문과 대조)
--   T2c     : 거절 오류 필수. 원문은 저장소에 없음(추정 금지) → 항상 CHECK. 가드 문구 'cannot decide' 인지,
--             '신분 확인 필요' 계열인지를 step53-2 감사 2-2 의 RPC 정의 전문과 대조해 기록
--   T5      : 입력 검사 거절 필수. 원문 미확인 → 항상 CHECK (가드 문구가 아니어야 하며 결정 값 오류 계열인지 대조)
--   T6      : 신청 없음 거절 필수. 원문 미확인 → 항상 CHECK (대상 없음 계열인지 대조. 가드의 P0002 와 구분)
--   성공 반환(sentinel)은 모든 항목에서 FAIL 입니다.
--
-- 판정 기준 (결과표의 OVERALL 행)
--   * FAIL=0 만으로 통과로 보지 않습니다. SKIP 은 통과가 아니며 CHECK 는 정의 전문과 대조한 기록이 있어야 인정합니다.
--   * 필수 실행 항목(P2 P3 T0a T0b T1a T1b T2a T2b T2c T5 T6 S1)에 SKIP 이 있으면 OVERALL=INCOMPLETE.
--     관리자 본인 pending 신청이 없으면 T2a/T2b/T2c/T5 가 SKIP 이므로 자기 심사 방지 시험은 통과로 간주하지 않습니다.
--     부트스트랩 전, 본인 신청이 pending 인 상태에서 실행해야 합니다.
--   * 게이트 항목이 PASS 가 아니면 NOT_READY: definer-claims 는 P2 P3 S1 T0a T0b T1a T2a, authenticated-role 은 T1a 제외.
--     T1b·T2b 는 CHECK(다른 SQLSTATE·문구로 거절됨)이면 사유를 정의 전문과 대조해야 하며 성공 반환이면 FAIL 입니다.
--   * 위를 통과하면 OVERALL=REVIEW_REQUIRED (자동 판정 한계). T2c/T5/T6 등 CHECK 사유 대조 후에만 53-2A prereq 를 인정합니다.
--   * T3·T4 는 선택입니다. SKIP 이면 OVERALL 에 'T3/T4 skipped' 로 표시되며, 53-2A Part A 의 prereq 는 T1·T2 확인을 요구합니다.
--   * mode=authenticated-role 결과는 GRANT 이후 재시험 기록이며, GRANT 적용 가능 여부의 근거로 쓰지 않습니다.
--
-- 동시 승인(중복 승인) 수동 시험 (승인 기능 개방 후, 시험용 신청에 한해 별도 승인)
--   관리자 화면 두 탭에서 같은 pending 신청을 동시에 승인 → 한쪽만 성공, 다른 쪽은 '이미 처리됨' 계열 오류.
--   RPC 본문의 신청 FOR UPDATE + pending 확인이 이를 보장합니다(STEP 42-2 실DB 검토). 결과는 Part B·42-1 감사로 확인.
-- =====================================================================
do $$
declare
  c_include_member_rows constant boolean := coalesce(current_setting('step42_3.include_member_rows', true), '') = 'yes';
  c_nonadmin_consented constant boolean :=
    coalesce(current_setting('step42_3.nonadmin_consent', true), '') = 'CONSENTED_REAL_NONADMIN_ACCOUNT';
  c_member_consented constant boolean :=
    coalesce(current_setting('step42_3.member_consent', true), '') = 'CONSENTED_MEMBER_REQUEST';
  c_identity_verified constant boolean :=
    coalesce(current_setting('step42_3.identity_verified', true), '') = 'IDENTITY_VERIFIED_BY_OPERATOR';
  c_nonadmin_user_id constant uuid :=
    case when coalesce(current_setting('step42_3.nonadmin_user_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         then current_setting('step42_3.nonadmin_user_id', true)::uuid end;
  c_member_request_id constant uuid :=
    case when coalesce(current_setting('step42_3.member_request_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         then current_setting('step42_3.member_request_id', true)::uuid end;
  c_sentinel constant text := 'step42_3 sentinel: call succeeded';
  c_review_md5 constant text := '8e5b0376c73a8cc852b3950929e434f4';
  c_identity_md5 constant text := 'bf62ac6bd15dd552343a92f83c6d8f01';
  v_review   oid := to_regprocedure('public.review_teacher_request(uuid,text)');
  v_identity oid := to_regprocedure('public.record_teacher_identity_check(uuid,text,boolean)');
  v_runner   text := current_user;
  v_mode     text;
  v_admin_role text;
  v_admin    uuid;
  v_admin_req uuid;
  v_member_req uuid;
  v_outsider uuid := c_nonadmin_user_id;
  v_missing  uuid := gen_random_uuid();
  v_results  jsonb := '[]'::jsonb;
  v_stage    text;
  v_state    text;
  v_msg      text;
  v_before   text;
  v_after    text;
  v_n_checks bigint;
  v_n_audit  bigint;
  v_t4       text;
  v_report   text := '';
  v_pass int := 0; v_check int := 0; v_fail int := 0; v_skip int := 0;
  v_verdicts jsonb := '{}'::jsonb;
  v_overall  text;
  v_gates    text[];
  v_required text[] := array['P2','P3','T0a','T0b','T1a','T1b','T2a','T2b','T2c','T5','T6','S1'];
  v_id       text;
  v_row record;
begin
  if v_review is null or v_identity is null then
    raise exception 'step42_3 abort: reviewed RPC signatures not found';
  end if;
  if not (pg_has_role(session_user, 'anon', 'MEMBER') and pg_has_role(session_user, 'authenticated', 'MEMBER')) then
    raise exception 'step42_3 abort: run in the SQL Editor as postgres (must be able to switch to anon/authenticated)';
  end if;
  if not c_nonadmin_consented then
    raise exception 'step42_3 abort: step42_3.nonadmin_consent is not set (consenting real non-admin account required; see header)';
  end if;
  if v_outsider is null or not exists (
    select 1 from auth.users u where u.id = v_outsider
      and not exists (select 1 from public.midhigh_admins a where a.user_id = u.id)
  ) then
    raise exception 'step42_3 abort: explicitly select a consenting real non-admin account (step42_3.nonadmin_user_id)';
  end if;

  v_mode := case when has_function_privilege('authenticated', v_review, 'EXECUTE') then 'authenticated-role'
                 else 'definer-claims' end;
  v_admin_role := case when v_mode = 'authenticated-role' then 'authenticated' else v_runner end;

  select r.user_id, r.id into v_admin, v_admin_req
  from public.teacher_verification_requests r
  join public.midhigh_admins a on a.user_id = r.user_id
  where r.status = 'pending'
  order by r.id
  limit 1;
  if v_admin is null then
    select a.user_id into v_admin from public.midhigh_admins a order by a.user_id limit 1;
  end if;
  if c_include_member_rows then
    if not c_member_consented then
      raise exception 'step42_3 abort: step42_3.member_consent is not set (consenting test member request required; see header)';
    end if;
    select r.id into v_member_req
    from public.teacher_verification_requests r
    where r.id = c_member_request_id and r.status = 'pending'
      and not exists (select 1 from public.midhigh_admins a where a.user_id = r.user_id)
      and not exists (select 1 from public.teacher_identity_checks c where c.request_id = r.id);
    if v_member_req is null then
      raise exception 'step42_3 abort: explicitly select a consenting pending member request without an identity check (step42_3.member_request_id)';
    end if;
  end if;

  -- 사전 정보
  v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'P1', 'kind', 'info',
    'what', 'mode / review EXECUTE / identity EXECUTE',
    'detail', format('mode=%s review anon=%s auth=%s identity anon=%s auth=%s admin_pending_own=%s member_rows=%s',
                     v_mode, has_function_privilege('anon', v_review, 'EXECUTE'),
                     has_function_privilege('authenticated', v_review, 'EXECUTE'),
                     has_function_privilege('anon', v_identity, 'EXECUTE'),
                     has_function_privilege('authenticated', v_identity, 'EXECUTE'),
                     v_admin_req is not null, c_include_member_rows)));
  v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'P2', 'kind', 'bool',
    'what', 'RPC definitions match STEP 42-2 reviewed md5',
    'ok', md5(pg_get_functiondef(v_review)) = c_review_md5 and md5(pg_get_functiondef(v_identity)) = c_identity_md5,
    'detail', ''));
  v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'P3', 'kind', 'bool',
    'what', 'STEP 42-2 self-review guard triggers enabled',
    'ok', (select count(*) from pg_trigger t
            where ((t.tgrelid = to_regclass('public.teacher_verification_requests') and t.tgname = 'midhigh_no_self_review'
                    and t.tgfoid = to_regprocedure('public.midhigh_block_self_review()'))
                or (t.tgrelid = to_regclass('public.teacher_identity_checks') and t.tgname = 'midhigh_no_self_identity_check'
                    and t.tgfoid = to_regprocedure('public.midhigh_block_self_identity_check()')))
              and t.tgenabled in ('O', 'A')) = 2,
    'detail', ''));

  select md5(concat_ws('|',
           (select string_agg(x.id::text || ':' || coalesce(x.status::text, 'NULL'), ',' order by x.id)
              from public.teacher_verification_requests x),
           (select string_agg(p.id::text || ':' || coalesce(p.verification_status::text, 'NULL'), ',' order by p.id)
              from public.profiles p),
           (select count(*) from public.teacher_identity_checks),
           (select count(*) from public.verification_audit_logs),
           (select count(*) from public.midhigh_admins)))
    into v_before;

  -- T0a anon → 승인 RPC
  v_stage := 'setup'; v_state := null; v_msg := null;
  begin
    perform set_config('request.jwt.claims', '{"role":"anon"}', true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('role', 'anon', true);
    v_stage := 'call';
    perform public.review_teacher_request(coalesce(v_admin_req, v_missing), 'approved');
    raise exception '%', c_sentinel;
  exception when others then
    v_state := sqlstate; v_msg := sqlerrm;
  end;
  v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T0a', 'kind', 'deny',
    'what', 'anon -> review_teacher_request', 'stage', v_stage, 'state', v_state, 'msg', v_msg));

  -- T0b anon → 신분 확인 기록 RPC
  v_stage := 'setup'; v_state := null; v_msg := null;
  begin
    perform set_config('request.jwt.claims', '{"role":"anon"}', true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('role', 'anon', true);
    v_stage := 'call';
    perform public.record_teacher_identity_check(
      p_request_id => coalesce(v_admin_req, v_missing), p_method => 'manual_document', p_confirmed => true);
    raise exception '%', c_sentinel;
  exception when others then
    v_state := sqlstate; v_msg := sqlerrm;
  end;
  v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T0b', 'kind', 'deny',
    'what', 'anon -> record_teacher_identity_check', 'stage', v_stage, 'state', v_state, 'msg', v_msg));

  -- T1a 비관리자 회원 → 승인 RPC
  v_stage := 'setup'; v_state := null; v_msg := null;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true),
            set_config('request.jwt.claim.sub', v_outsider::text, true),
            set_config('role', 'authenticated', true);
    v_stage := 'call';
    perform public.review_teacher_request(coalesce(v_admin_req, v_missing), 'approved');
    raise exception '%', c_sentinel;
  exception when others then
    v_state := sqlstate; v_msg := sqlerrm;
  end;
  v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T1a', 'kind', 'deny',
    'what', 'non-admin member -> review_teacher_request', 'stage', v_stage, 'state', v_state, 'msg', v_msg));

  -- T1b 비관리자 회원 → 신분 확인 기록 RPC
  v_stage := 'setup'; v_state := null; v_msg := null;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true),
            set_config('request.jwt.claim.sub', v_outsider::text, true),
            set_config('role', 'authenticated', true);
    v_stage := 'call';
    perform public.record_teacher_identity_check(
      p_request_id => coalesce(v_admin_req, v_missing), p_method => 'manual_document', p_confirmed => true);
    raise exception '%', c_sentinel;
  exception when others then
    v_state := sqlstate; v_msg := sqlerrm;
  end;
  v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T1b', 'kind', 'deny',
    'what', 'non-admin member -> record_teacher_identity_check', 'stage', v_stage, 'state', v_state, 'msg', v_msg));

  if v_admin_req is null then
    v_results := v_results || jsonb_build_array(
      jsonb_build_object('id', 'T2a', 'kind', 'skip', 'what', 'admin -> own identity check', 'detail', 'admin has no pending request'),
      jsonb_build_object('id', 'T2b', 'kind', 'skip', 'what', 'admin -> reject own request', 'detail', 'admin has no pending request'),
      jsonb_build_object('id', 'T2c', 'kind', 'skip', 'what', 'admin -> approve own request', 'detail', 'admin has no pending request'),
      jsonb_build_object('id', 'T5', 'kind', 'skip', 'what', 'admin -> invalid decision', 'detail', 'admin has no pending request'));
  else
    -- T2a 관리자 → 본인 신청 신분 확인 기록
    v_stage := 'setup'; v_state := null; v_msg := null;
    begin
      perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true),
              set_config('request.jwt.claim.sub', v_admin::text, true),
              set_config('role', v_admin_role, true);
      v_stage := 'call';
      perform public.record_teacher_identity_check(
        p_request_id => v_admin_req, p_method => 'manual_document', p_confirmed => true);
      raise exception '%', c_sentinel;
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T2a', 'kind', 'guard_record',
      'what', 'admin -> own identity check', 'stage', v_stage, 'state', v_state, 'msg', v_msg));

    -- T2b 관리자 → 본인 신청 거절
    v_stage := 'setup'; v_state := null; v_msg := null;
    begin
      perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true),
              set_config('request.jwt.claim.sub', v_admin::text, true),
              set_config('role', v_admin_role, true);
      v_stage := 'call';
      perform public.review_teacher_request(v_admin_req, 'rejected');
      raise exception '%', c_sentinel;
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T2b', 'kind', 'guard_decide',
      'what', 'admin -> reject own request', 'stage', v_stage, 'state', v_state, 'msg', v_msg));

    -- T2c 관리자 → 본인 신청 승인
    v_stage := 'setup'; v_state := null; v_msg := null;
    begin
      perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true),
              set_config('request.jwt.claim.sub', v_admin::text, true),
              set_config('role', v_admin_role, true);
      v_stage := 'call';
      perform public.review_teacher_request(v_admin_req, 'approved');
      raise exception '%', c_sentinel;
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T2c', 'kind', 'error',
      'what', 'admin -> approve own request', 'stage', v_stage, 'state', v_state, 'msg', v_msg));

    -- T5 관리자 → 잘못된 결정 값
    v_stage := 'setup'; v_state := null; v_msg := null;
    begin
      perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true),
              set_config('request.jwt.claim.sub', v_admin::text, true),
              set_config('role', v_admin_role, true);
      v_stage := 'call';
      perform public.review_teacher_request(v_admin_req, 'step42_3_invalid');
      raise exception '%', c_sentinel;
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T5', 'kind', 'error_not_guard',
      'what', 'admin -> invalid decision value', 'stage', v_stage, 'state', v_state, 'msg', v_msg));
  end if;

  -- T6 관리자 → 존재하지 않는 신청
  if v_admin is null then
    v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T6', 'kind', 'skip',
      'what', 'admin -> missing request', 'detail', 'no admin'));
  else
    v_stage := 'setup'; v_state := null; v_msg := null;
    begin
      perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true),
              set_config('request.jwt.claim.sub', v_admin::text, true),
              set_config('role', v_admin_role, true);
      v_stage := 'call';
      perform public.review_teacher_request(v_missing, 'approved');
      raise exception '%', c_sentinel;
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T6', 'kind', 'error',
      'what', 'admin -> missing request', 'stage', v_stage, 'state', v_state, 'msg', v_msg));
  end if;

  select md5(concat_ws('|',
           (select string_agg(x.id::text || ':' || coalesce(x.status::text, 'NULL'), ',' order by x.id)
              from public.teacher_verification_requests x),
           (select string_agg(p.id::text || ':' || coalesce(p.verification_status::text, 'NULL'), ',' order by p.id)
              from public.profiles p),
           (select count(*) from public.teacher_identity_checks),
           (select count(*) from public.verification_audit_logs),
           (select count(*) from public.midhigh_admins)))
    into v_after;
  v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'S1', 'kind', 'bool',
    'what', 'state unchanged after T0-T6', 'ok', v_before = v_after, 'detail', ''));

  -- T3·T4: 실제 회원 신청 행 사용 (기본 SKIP)
  if not c_include_member_rows or v_member_req is null or v_admin is null then
    v_results := v_results || jsonb_build_array(
      jsonb_build_object('id', 'T3', 'kind', 'skip', 'what', 'admin -> approve member request without identity check',
                         'detail', case when not c_include_member_rows then 'step42_3.include_member_rows not set'
                                        else 'no eligible pending member request' end),
      jsonb_build_object('id', 'T4', 'kind', 'skip', 'what', 'admin -> record, approve, re-approve, reject',
                         'detail', case when not c_include_member_rows then 'step42_3.include_member_rows not set'
                                        else 'no eligible pending member request' end));
  else
    -- T3 신분 확인 없는 승인
    v_stage := 'setup'; v_state := null; v_msg := null;
    begin
      perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true),
              set_config('request.jwt.claim.sub', v_admin::text, true),
              set_config('role', v_admin_role, true);
      v_stage := 'call';
      perform public.review_teacher_request(v_member_req, 'approved');
      raise exception '%', c_sentinel;
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T3', 'kind', 'error',
      'what', 'admin -> approve member request without identity check', 'stage', v_stage, 'state', v_state, 'msg', v_msg));

    -- T4 정상 승인 → 원자적 일관성 → 중복 승인·사후 거절 차단 (하위 블록 끝에서 전부 되돌림)
    -- 실제 신분 확인 서약(step42_3.identity_verified)이 없으면 확인 기록 RPC 를 호출하지 않는다.
    if not c_identity_verified then
      v_results := v_results || jsonb_build_array(
        jsonb_build_object('id', 'T4', 'kind', 'skip', 'what', 'admin -> record, approve, re-approve, reject',
                           'detail', 'step42_3.identity_verified not set (no identity-check record is made)'));
    else
    v_stage := 'setup'; v_state := null; v_msg := null; v_t4 := 'start';
    begin
      select count(*) into v_n_checks from public.teacher_identity_checks c where c.request_id = v_member_req;
      select count(*) into v_n_audit from public.verification_audit_logs;
      perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true),
              set_config('request.jwt.claim.sub', v_admin::text, true),
              set_config('role', v_admin_role, true);
      v_stage := 'call';
      perform public.record_teacher_identity_check(
        p_request_id => v_member_req, p_method => 'manual_document', p_confirmed => true);
      v_t4 := 'recorded';
      perform public.review_teacher_request(v_member_req, 'approved');
      v_t4 := 'approved';

      perform set_config('role', v_runner, true);
      if (select r.status from public.teacher_verification_requests r where r.id = v_member_req) is distinct from 'approved'
         or (select p.verification_status from public.profiles p
               join public.teacher_verification_requests r on r.user_id = p.id
              where r.id = v_member_req) is distinct from 'approved'
         or (select count(*) from public.teacher_identity_checks c where c.request_id = v_member_req) <= v_n_checks
         or (select count(*) from public.verification_audit_logs) <= v_n_audit
         or not exists (select 1 from public.teacher_identity_checks c
                         where c.request_id = v_member_req and c.checked_by = v_admin)
         or exists (select 1 from public.teacher_identity_checks c
                     where c.request_id = v_member_req and c.checked_by is distinct from v_admin)
         or not exists (select 1 from public.verification_audit_logs l where l.reviewer_id = v_admin) then
        v_t4 := 'inconsistent after approve (request/profile/identity check/audit/attribution)';
      else
        v_t4 := 'consistent';
      end if;
      perform set_config('role', v_admin_role, true);

      begin
        perform public.review_teacher_request(v_member_req, 'approved');
        v_t4 := v_t4 || '; re-approve SUCCEEDED';
      exception when others then
        v_t4 := v_t4 || '; re-approve blocked ' || sqlstate || ' ' || left(sqlerrm, 160);
      end;
      begin
        perform public.review_teacher_request(v_member_req, 'rejected');
        v_t4 := v_t4 || '; reject-after-approve SUCCEEDED';
      exception when others then
        v_t4 := v_t4 || '; reject-after-approve blocked ' || sqlstate || ' ' || left(sqlerrm, 160);
      end;
      raise exception '%', c_sentinel;
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    v_results := v_results || jsonb_build_array(jsonb_build_object('id', 'T4', 'kind', 'flow',
      'what', 'admin -> record, approve, re-approve, reject', 'stage', v_stage, 'state', v_state, 'msg', v_msg,
      'detail', v_t4));
    end if;
  end if;

  -- 판정
  for v_row in
    select e.j ->> 'id' as id, e.j ->> 'kind' as kind, e.j ->> 'what' as what, e.j ->> 'stage' as stage,
           e.j ->> 'state' as state, (e.j ->> 'ok')::boolean as ok,
           regexp_replace(coalesce(e.j ->> 'detail', ''),
                '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', '<id>', 'g') as detail,
           left(regexp_replace(coalesce(e.j ->> 'msg', ''),
                '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', '<id>', 'g'), 160) as msg
    from jsonb_array_elements(v_results) with ordinality as e(j, ord)
    order by e.ord
  loop
    declare
      v_verdict text;
    begin
      v_verdict := case
        when v_row.kind = 'info' then 'INFO'
        when v_row.kind = 'skip' then 'SKIP'
        when v_row.kind = 'bool' then case when v_row.ok then 'PASS' else 'FAIL' end
        when v_row.stage is distinct from 'call' then 'CHECK'
        when v_row.msg = c_sentinel and v_row.kind <> 'flow' then 'FAIL'
        when v_row.kind = 'deny' then case when v_row.state = '42501' then 'PASS' else 'CHECK' end
        when v_row.kind = 'guard_record' then
          case when v_row.state = '42501' and v_row.msg like '%reviewers cannot record%' then 'PASS' else 'CHECK' end
        when v_row.kind = 'guard_decide' then
          case when v_row.state = '42501' and v_row.msg like '%reviewers cannot decide%' then 'PASS' else 'CHECK' end
        when v_row.kind in ('error', 'error_not_guard') then 'CHECK'
        when v_row.kind = 'flow' then
          case when v_row.msg = c_sentinel
                and v_row.detail like 'consistent; re-approve blocked %; reject-after-approve blocked %'
               then 'CHECK' else 'FAIL' end
        else 'CHECK' end;
      v_pass := v_pass + (v_verdict = 'PASS')::int;
      v_check := v_check + (v_verdict = 'CHECK')::int;
      v_fail := v_fail + (v_verdict = 'FAIL')::int;
      v_skip := v_skip + (v_verdict = 'SKIP')::int;
      v_verdicts := v_verdicts || jsonb_build_object(v_row.id, v_verdict);
      v_report := v_report || format(E'%s %s | %s | %s\n', rpad(v_verdict, 5), rpad(v_row.id, 3), v_row.what,
        case when v_row.kind in ('info', 'skip', 'bool') then coalesce(v_row.detail, '')
             when v_row.kind = 'flow' then concat_ws(' ', 'stage=' || v_row.stage, v_row.detail,
                                                     case when v_row.msg <> c_sentinel then v_row.state || ' ' || v_row.msg end)
             when v_row.msg = c_sentinel then 'stage=call SUCCEEDED (rolled back)'
             else format('stage=%s %s %s', v_row.stage, v_row.state, v_row.msg) end);
    end;
  end loop;

  v_gates := case when v_mode = 'definer-claims'
                  then array['P2','P3','S1','T0a','T0b','T1a','T2a']
                  else array['P2','P3','S1','T0a','T0b','T2a'] end;
  v_overall := 'REVIEW_REQUIRED (automated gates passed; compare every CHECK with the reviewed RPC definition)';
  foreach v_id in array v_gates loop
    if v_verdicts ->> v_id is distinct from 'PASS' then
      v_overall := 'NOT_READY (gate ' || v_id || ' is ' || coalesce(v_verdicts ->> v_id, 'missing') || ', not PASS)';
      exit;
    end if;
  end loop;
  foreach v_id in array v_required loop
    if v_verdicts ->> v_id is distinct from 'PASS' and v_verdicts ->> v_id is distinct from 'CHECK' then
      v_overall := 'INCOMPLETE (required ' || v_id || ' is ' || coalesce(v_verdicts ->> v_id, 'missing') || '; SKIP is not a pass)';
      exit;
    end if;
  end loop;
  if v_fail > 0 then
    v_overall := 'NOT_READY (FAIL=' || v_fail || ')';
  end if;
  v_overall := v_overall || '; T3=' || coalesce(v_verdicts ->> 'T3', 'missing') || ' T4=' || coalesce(v_verdicts ->> 'T4', 'missing')
    || case when v_mode = 'authenticated-role' then '; post-GRANT retest record (not GRANT approval evidence)' else '' end;

  raise exception E'STEP42_3 RESULT (자동 롤백)\nSUMMARY mode=% PASS=% CHECK=% FAIL=% SKIP=%\nOVERALL %\n%',
    v_mode, v_pass, v_check, v_fail, v_skip, v_overall, v_report;
end
$$;
