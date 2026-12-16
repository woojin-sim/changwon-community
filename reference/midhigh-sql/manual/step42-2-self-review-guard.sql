-- =====================================================================
-- MIDHIGH STEP 42-2 - 관리자 본인 인증 신청 심사 차단 가드 (적용안)
--
-- 상태: 작성만 완료. 실제 Supabase 에는 적용하지 않았습니다. (사용자 승인 전 실행 금지)
--
-- 해결하는 결함 (STEP 42-2 실DB 감사 결과)
--   * public.review_teacher_request(uuid,text) 에 '신청자 user_id = 심사자 auth.uid()' 거절 조건이 없음
--     → 관리자가 본인 신청을 승인/거절할 수 있음
--   * public.record_teacher_identity_check 에도 본인 신청의 신분 확인 기록 차단이 없음
--     → 관리자가 본인 신청의 신분 확인 기록을 만들고 이어서 본인 승인까지 가능
--
-- 방법: 두 RPC 를 다시 쓰지 않고(CREATE OR REPLACE 없음) BEFORE 트리거 2개를 추가합니다.
--   * 이 저장소와 대화에는 두 RPC 의 검증된 본문이 없으므로 본문을 재작성하지 않습니다.
--     두 RPC 의 정의(md5)·소유자·권한·search_path·관리자 검사·행 잠금·pending 검증·감사 INSERT 는 그대로입니다.
--   * 트리거는 RPC 안의 UPDATE/INSERT 에서 실행되고, 예외를 내면 RPC 전체(신청 상태·profiles·감사 기록)가
--     함께 롤백되므로 일부만 반영되는 상태가 생기지 않습니다. RPC 가 아닌 다른 쓰기 경로에도 똑같이 적용됩니다.
--   - midhigh_no_self_review         : teacher_verification_requests 의 status 가 pending 이 아닌 값으로 바뀔 때
--                                      신청자 = auth.uid() 이면 42501. 로그인 세션에서 신청자(user_id) 변경도 42501.
--   - midhigh_no_self_identity_check : teacher_identity_checks INSERT/UPDATE 시 대상 신청의 신청자 = auth.uid() 이면 42501.
--                                      대상 신청을 찾지 못하면 P0002 (fail-closed).
--   * 트리거 함수는 SECURITY INVOKER + search_path='' 입니다. 두 RPC 가 SECURITY DEFINER 이므로 트리거는 RPC 소유자
--     권한으로 실행되어, RPC 가 이미 잠근 같은 신청 행을 읽습니다(아래 게이트가 definer 여부를 확인).
--     anon/authenticated 에는 트리거 함수 EXECUTE 를 주지 않습니다(트리거 함수는 직접 호출도 불가).
--
-- 차단하지 않는 것 (의도된 한계)
--   * auth.uid() 가 NULL 인 세션(SQL Editor, service_role 등 JWT 없는 운영자 세션)은 막지 않습니다.
--     운영자 SQL 로 본인 인증을 직접 바꾸는 것은 정책으로 금지하며, STEP 42-1 점검(7-03/7-05)으로 사후 탐지합니다.
--   * 두 관리자가 서로를 승인하는 담합은 기술적으로 막지 못합니다(감사 기록으로 추적).
--   * 본인 신청을 pending 으로 되돌리는 전환은 막지 않습니다(재신청 흐름 보존).
--
-- 실행 순서
--   Part 0  scripts/sql/step42-2-readonly-check.sql (읽기 전용, 결과 표 1개) 실행 → 1·2·3 구역 검토
--   Part A  적용 (BEGIN ... COMMIT, 값 3개를 채운 뒤 한 번에 실행)
--   Part B  읽기 전용 사후 확인 (SELECT 1개) + 별도 승인 후 실계정 차단 시험(주석)
--   Part C  되돌리기 (주석 처리됨, 초기 관리자 인증 우회 용도로 사용 금지)
-- =====================================================================


-- =====================================================================
-- Part 0. 사전 확인 (변경 없음)
--   scripts/sql/step42-2-readonly-check.sql 결과에서 아래를 확인한 뒤에만 Part A 를 실행합니다.
--   [ ] 3-01 OK : review_teacher_request md5 → step42_2.review_md5, 본문에 UPDATE public.teacher_verification_requests
--   [ ] 3-02 OK : record_teacher_identity_check 1개, md5 → step42_2.identity_md5, 본문에 INSERT INTO public.teacher_identity_checks
--   [ ] 3-03    : 두 RPC 외에 회원이 실행할 수 있는 다른 승인 경로가 없음 (있으면 이 가드에 막히는지 함께 검토)
--   [ ] 3-04    : auth.uid() 존재
--   [ ] 3-05 OK : 가드 이름 충돌 없음
--   [ ] 3-06 OK : requests.user_id = uuid, identity_checks.request_id 형식 = requests.id 형식, 상태 값에 'pending' 포함
--   [ ] 1 구역  : 가입 트리거가 인증 상태·관리자·신분 확인 기록을 만들지 않음 (가드는 가입 경로를 막지 않음)
-- =====================================================================


-- =====================================================================
-- Part A. 적용 (한 트랜잭션)
-- =====================================================================
begin;

-- A-1. 사람이 채워야 하는 값 3개. placeholder 그대로면 A-2 게이트에서 항상 중단됩니다.
set local step42_2.review_md5 = 'REPLACE_WITH_review_md5_FROM_CHECK_3_01';
set local step42_2.identity_md5 = 'REPLACE_WITH_identity_md5_FROM_CHECK_3_02';
set local step42_2.confirm = 'NOT_CONFIRMED';   -- Part 0 점검표를 모두 확인했다면 'SELF_REVIEW_GUARD_REVIEWED'

-- A-2. 게이트: 하나라도 어긋나면 예외로 중단 (트랜잭션 전체 롤백, 아무것도 만들어지지 않음)
do $$
declare
  v_review   oid := to_regprocedure('public.review_teacher_request(uuid,text)');
  v_identity oid;
  v_req      regclass := to_regclass('public.teacher_verification_requests');
  v_chk      regclass := to_regclass('public.teacher_identity_checks');
  v_review_def   text;
  v_identity_def text;
begin
  if coalesce(current_setting('step42_2.confirm', true), '') <> 'SELF_REVIEW_GUARD_REVIEWED' then
    raise exception 'step42_2 abort: read-only check not confirmed by a human (step42_2.confirm)';
  end if;

  -- 두 RPC: 존재, 오버로드 없음, md5 일치 (사람이 검토한 본문 그대로일 때만 진행)
  if v_review is null then
    raise exception 'step42_2 abort: public.review_teacher_request(uuid,text) not found';
  end if;
  if (select count(*) from pg_proc p where p.proname = 'review_teacher_request') <> 1 then
    raise exception 'step42_2 abort: review_teacher_request has overloads';
  end if;
  if (select count(*) from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname = 'record_teacher_identity_check') <> 1 then
    raise exception 'step42_2 abort: public.record_teacher_identity_check missing or overloaded';
  end if;
  select p.oid into v_identity from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.proname = 'record_teacher_identity_check';

  v_review_def := pg_get_functiondef(v_review);
  v_identity_def := pg_get_functiondef(v_identity);
  if coalesce(current_setting('step42_2.review_md5', true), '') <> md5(v_review_def) then
    raise exception 'step42_2 abort: review_teacher_request md5 mismatch (reviewed=%, actual=%)',
      coalesce(current_setting('step42_2.review_md5', true), '<null>'), md5(v_review_def);
  end if;
  if coalesce(current_setting('step42_2.identity_md5', true), '') <> md5(v_identity_def) then
    raise exception 'step42_2 abort: record_teacher_identity_check md5 mismatch (reviewed=%, actual=%)',
      coalesce(current_setting('step42_2.identity_md5', true), '<null>'), md5(v_identity_def);
  end if;

  -- 트리거가 실제 승인·확인 경로에 놓이는지 (아니면 가드가 아무것도 막지 못하므로 중단)
  if v_review_def !~* 'update\s+public\.teacher_verification_requests\M' then
    raise exception 'step42_2 abort: review_teacher_request does not UPDATE public.teacher_verification_requests';
  end if;
  if v_identity_def !~* 'insert\s+into\s+public\.teacher_identity_checks\M' then
    raise exception 'step42_2 abort: record_teacher_identity_check does not INSERT INTO public.teacher_identity_checks';
  end if;
  if v_identity_def !~* 'public\.teacher_verification_requests\M' then
    raise exception 'step42_2 abort: record_teacher_identity_check does not read public.teacher_verification_requests';
  end if;
  -- 트리거 함수(INVOKER)가 RPC 소유자 권한으로 신청 행을 읽도록 두 RPC 모두 definer 여야 함
  if not (select p.prosecdef from pg_proc p where p.oid = v_review)
     or not (select p.prosecdef from pg_proc p where p.oid = v_identity) then
    raise exception 'step42_2 abort: both RPCs must be SECURITY DEFINER (guard reads the request as the RPC owner)';
  end if;

  -- 승인 RPC 는 아직 회원에게 닫혀 있어야 함 (이 단계에서 권한을 열지 않음)
  if has_function_privilege('anon', v_review, 'EXECUTE')
     or has_function_privilege('authenticated', v_review, 'EXECUTE') then
    raise exception 'step42_2 abort: review_teacher_request is already executable by anon/authenticated';
  end if;

  -- 테이블·컬럼 형식
  if v_req is null or v_chk is null then
    raise exception 'step42_2 abort: teacher_verification_requests or teacher_identity_checks not found';
  end if;
  if (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
      where a.attrelid = v_req and a.attname = 'user_id' and not a.attisdropped) is distinct from 'uuid' then
    raise exception 'step42_2 abort: teacher_verification_requests.user_id is not uuid';
  end if;
  if not exists (select 1 from pg_attribute a where a.attrelid = v_req and a.attname = 'status' and not a.attisdropped) then
    raise exception 'step42_2 abort: teacher_verification_requests.status not found';
  end if;
  if (select a.atttypid from pg_attribute a where a.attrelid = v_chk and a.attname = 'request_id' and not a.attisdropped)
     is distinct from
     (select a.atttypid from pg_attribute a where a.attrelid = v_req and a.attname = 'id' and not a.attisdropped) then
    raise exception 'step42_2 abort: teacher_identity_checks.request_id type differs from teacher_verification_requests.id';
  end if;
  if to_regprocedure('auth.uid()') is null
     or (select p.prorettype from pg_proc p where p.oid = to_regprocedure('auth.uid()')) <> 'uuid'::regtype then
    raise exception 'step42_2 abort: auth.uid() returning uuid not found';
  end if;
  if not has_table_privilege(v_req, 'TRIGGER') or not has_table_privilege(v_chk, 'TRIGGER') then
    raise exception 'step42_2 abort: current role lacks TRIGGER privilege on the target tables';
  end if;

  -- 이름 충돌 없음 (이미 적용된 상태에서 다시 실행하지 않음)
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
             and p.proname in ('midhigh_block_self_review', 'midhigh_block_self_identity_check'))
     or exists (select 1 from pg_trigger t where t.tgrelid in (v_req, v_chk)
                and t.tgname in ('midhigh_no_self_review', 'midhigh_no_self_identity_check')) then
    raise exception 'step42_2 abort: guard function or trigger name already exists';
  end if;
end
$$;

-- A-3. 트리거 함수 2개 (SECURITY INVOKER, search_path 고정, 모든 객체 스키마 명시)
create function public.midhigh_block_self_review()
returns trigger
language plpgsql
set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return new;
  end if;
  if new.user_id is distinct from old.user_id then
    raise exception 'midhigh: teacher verification request owner cannot be changed'
      using errcode = '42501';
  end if;
  if new.status is distinct from old.status
     and new.status is distinct from 'pending'
     and old.user_id = v_uid then
    raise exception 'midhigh: reviewers cannot decide their own teacher verification request'
      using errcode = '42501';
  end if;
  return new;
end
$fn$;

create function public.midhigh_block_self_identity_check()
returns trigger
language plpgsql
set search_path = ''
as $fn$
declare
  v_uid   uuid := auth.uid();
  v_owner uuid;
begin
  if v_uid is null then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    select r.user_id into v_owner
    from public.teacher_verification_requests r
    where r.id = old.request_id;
    if v_owner = v_uid then
      raise exception 'midhigh: reviewers cannot record an identity check for their own request'
        using errcode = '42501';
    end if;
  end if;
  select r.user_id into v_owner
  from public.teacher_verification_requests r
  where r.id = new.request_id;
  if not found then
    raise exception 'midhigh: teacher verification request for identity check not found'
      using errcode = 'P0002';
  end if;
  if v_owner = v_uid then
    raise exception 'midhigh: reviewers cannot record an identity check for their own request'
      using errcode = '42501';
  end if;
  return new;
end
$fn$;

-- Supabase 기본 권한이 새 public 함수에 EXECUTE 를 자동 부여하므로 명시적으로 회수
revoke all on function public.midhigh_block_self_review() from public, anon, authenticated;
revoke all on function public.midhigh_block_self_identity_check() from public, anon, authenticated;

-- A-4. 트리거 2개
create trigger midhigh_no_self_review
  before update on public.teacher_verification_requests
  for each row
  when (new.status is distinct from old.status or new.user_id is distinct from old.user_id)
  execute function public.midhigh_block_self_review();

create trigger midhigh_no_self_identity_check
  before insert or update on public.teacher_identity_checks
  for each row
  execute function public.midhigh_block_self_identity_check();

-- A-5. 사후 확인: 두 RPC 무변경·승인 RPC 닫힘·가드 속성·트리거 활성. 하나라도 어긋나면 전체 롤백
do $$
declare
  v_review   oid := to_regprocedure('public.review_teacher_request(uuid,text)');
  v_identity oid := (select p.oid from pg_proc p
                     where p.pronamespace = 'public'::regnamespace and p.proname = 'record_teacher_identity_check');
  v_g1 oid := to_regprocedure('public.midhigh_block_self_review()');
  v_g2 oid := to_regprocedure('public.midhigh_block_self_identity_check()');
begin
  if md5(pg_get_functiondef(v_review)) <> current_setting('step42_2.review_md5')
     or md5(pg_get_functiondef(v_identity)) <> current_setting('step42_2.identity_md5') then
    raise exception 'step42_2 abort: RPC definition changed during apply';
  end if;
  if has_function_privilege('anon', v_review, 'EXECUTE')
     or has_function_privilege('authenticated', v_review, 'EXECUTE') then
    raise exception 'step42_2 abort: review_teacher_request became executable by members';
  end if;
  if v_g1 is null or v_g2 is null then
    raise exception 'step42_2 abort: guard functions missing';
  end if;
  if has_function_privilege('anon', v_g1, 'EXECUTE') or has_function_privilege('authenticated', v_g1, 'EXECUTE')
     or has_function_privilege('anon', v_g2, 'EXECUTE') or has_function_privilege('authenticated', v_g2, 'EXECUTE') then
    raise exception 'step42_2 abort: guard functions are executable by anon/authenticated';
  end if;
  if exists (select 1 from pg_proc p where p.oid in (v_g1, v_g2)
             and (p.prosecdef or not coalesce(p.proconfig, '{}'::text[]) @> array['search_path=""'])) then
    raise exception 'step42_2 abort: guard functions must be SECURITY INVOKER with search_path=""';
  end if;
  if not exists (select 1 from pg_trigger t
                 where t.tgrelid = to_regclass('public.teacher_verification_requests')
                   and t.tgname = 'midhigh_no_self_review' and t.tgfoid = v_g1 and t.tgenabled in ('O', 'A'))
     or not exists (select 1 from pg_trigger t
                    where t.tgrelid = to_regclass('public.teacher_identity_checks')
                      and t.tgname = 'midhigh_no_self_identity_check' and t.tgfoid = v_g2 and t.tgenabled in ('O', 'A')) then
    raise exception 'step42_2 abort: guard triggers missing or disabled';
  end if;
end
$$;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 확인
-- =====================================================================

-- B-1. (기대: review_md5·identity_md5 가 3-01·3-02 와 동일, review_anon_exec=false, review_auth_exec=false,
--       guard_triggers 2개 enabled=O, guard_functions 2개 secdef=false config={search_path=""} anon=false auth=false)
select md5(pg_get_functiondef(to_regprocedure('public.review_teacher_request(uuid,text)'))) as review_md5,
       (select md5(pg_get_functiondef(p.oid)) from pg_proc p
         where p.pronamespace = 'public'::regnamespace and p.proname = 'record_teacher_identity_check') as identity_md5,
       has_function_privilege('anon', to_regprocedure('public.review_teacher_request(uuid,text)'), 'EXECUTE') as review_anon_exec,
       has_function_privilege('authenticated', to_regprocedure('public.review_teacher_request(uuid,text)'), 'EXECUTE') as review_auth_exec,
       (select string_agg(format('%s.%s enabled=%s fn=%s', t.tgrelid::regclass, t.tgname, t.tgenabled, t.tgfoid::regprocedure),
                          ' | ' order by t.tgname)
          from pg_trigger t
         where t.tgname in ('midhigh_no_self_review', 'midhigh_no_self_identity_check')) as guard_triggers,
       (select string_agg(format('%s secdef=%s config=%s anon=%s auth=%s', p.oid::regprocedure, p.prosecdef::text, p.proconfig,
                                 has_function_privilege('anon', p.oid, 'EXECUTE')::text,
                                 has_function_privilege('authenticated', p.oid, 'EXECUTE')::text),
                          ' | ' order by p.proname)
          from pg_proc p
         where p.pronamespace = 'public'::regnamespace
           and p.proname in ('midhigh_block_self_review', 'midhigh_block_self_identity_check')) as guard_functions;

-- B-2. 실계정 차단 시험 (별도 승인 후에만, 주석 해제해 SQL Editor 에서 한 블록씩 실행, 항상 rollback)
--      승인 RPC 의 authenticated EXECUTE 는 닫힌 채로, postgres 세션에 관리자 A 의 JWT sub 만 설정해 호출합니다.
--      기대: 두 호출 모두 42501 'reviewers cannot ...' 로 실패. 실패하지 않더라도 rollback 으로 아무것도 남지 않습니다.
--      다른 메시지(예: RPC 자체의 '신분 확인 기록 없음' 검사)로 실패하면 가드까지 도달하지 않은 것이므로 판정 보류입니다.
--      A 의 user_id / 신청 id 는 SQL Editor 에서만 채우고 저장소·대화에 남기지 마십시오.
-- begin;
-- select set_config('request.jwt.claims', json_build_object('sub', 'REPLACE_WITH_ADMIN_A_USER_ID', 'role', 'authenticated')::text, true);
-- select public.record_teacher_identity_check(p_request_id => 'REPLACE_WITH_ADMIN_A_REQUEST_ID', p_method => 'school_email', p_confirmed => true);
-- rollback;
-- begin;
-- select set_config('request.jwt.claims', json_build_object('sub', 'REPLACE_WITH_ADMIN_A_USER_ID', 'role', 'authenticated')::text, true);
-- select public.review_teacher_request('REPLACE_WITH_ADMIN_A_REQUEST_ID', 'rejected');
-- rollback;


-- =====================================================================
-- Part C. 되돌리기 (주석 처리됨)
--   초기 관리자 인증을 위해 가드를 잠시 해제하는 용도로 사용 금지 (README STEP 42-2 의 초기 관리자 절차를 따름).
--   승인 RPC 가 회원에게 열린 상태(step41a 적용 후)에서는 아래 DO 블록이 중단시킵니다.
-- =====================================================================
-- begin;
-- do $$
-- begin
--   if has_function_privilege('anon', to_regprocedure('public.review_teacher_request(uuid,text)'), 'EXECUTE')
--      or has_function_privilege('authenticated', to_regprocedure('public.review_teacher_request(uuid,text)'), 'EXECUTE') then
--     raise exception 'step42_2 rollback abort: review_teacher_request is executable by members; close it first';
--   end if;
-- end
-- $$;
-- drop trigger if exists midhigh_no_self_identity_check on public.teacher_identity_checks;
-- drop trigger if exists midhigh_no_self_review on public.teacher_verification_requests;
-- drop function if exists public.midhigh_block_self_identity_check();
-- drop function if exists public.midhigh_block_self_review();
-- commit;
