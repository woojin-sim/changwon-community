-- pgTAP: admin_audit_logs 검증 - 자동 생성, 같은 트랜잭션 보장, 추가 전용, 수행 주체 위조 한계.
-- 로컬 DB 전용. 가상 회원만 사용하고 ROLLBACK 으로 종료하므로 데이터가 남지 않는다.
begin;

create extension if not exists pgtap with schema extensions;

select plan(56);

-- 가상 회원. b1=최고관리자, b2=다른 최고관리자(위조 시험용), b3=일반관리자, b4=일반 회원
insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
values
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-b1@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-b2@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000b3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-b3@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000b4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-b4@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000b5', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-b5@example.invalid', now(), now());

select is((select count(*) from public.admin_audit_logs), 0::bigint, '시작 시점에 감사 기록이 없다');

-- ===== 1) 서버 키(service_role) 요청으로 권한 변경 → 감사 기록 자동 생성 =====
reset role;
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;

-- (1) 최초 부여, 수행 주체 미상
insert into public.admin_roles (user_id, role, granted_by, note) values ('00000000-0000-4000-8000-0000000000b1', 'super_admin', null, 'bootstrap');
reset role;
select is((select count(*) from public.admin_audit_logs), 1::bigint, '최초 부여 시 감사 기록 1건이 생긴다');
select results_eq(
  $$select action, actor_kind, actor_user_id, target_user_id, old_role, new_role, old_status, new_status, reason from public.admin_audit_logs order by seq$$,
  $$values ('grant_first'::text, 'unspecified'::text, null::uuid, '00000000-0000-4000-8000-0000000000b1'::uuid, null::text, 'super_admin'::text, 'none'::text, 'active'::text, 'bootstrap'::text)$$,
  '최초 부여: grant_first, 수행 주체 미상은 unspecified + NULL(임의 uuid 없음), 변경 전 none → 후 active'
);
select is((select count(*) from public.admin_audit_logs where admin_role_id = (select id from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000b1')), 1::bigint, '감사 기록이 admin_roles 행 id 를 가리킨다');

-- (2) 최고 관리자가 일반 관리자 부여
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000b3', 'admin', '00000000-0000-4000-8000-0000000000b1');
reset role;
select results_eq(
  $$select action, actor_kind, actor_user_id, old_status, new_status, new_role from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000b3' order by seq$$,
  $$values ('grant_first'::text, 'admin_member'::text, '00000000-0000-4000-8000-0000000000b1'::uuid, 'none'::text, 'active'::text, 'admin'::text)$$,
  '일반 관리자 부여: 수행 주체(부여자)가 admin_member 로 기록된다'
);

-- (3) 해제
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
update public.admin_roles set revoked_at = now(), revoked_by = '00000000-0000-4000-8000-0000000000b1' where user_id = '00000000-0000-4000-8000-0000000000b3' and revoked_at is null;
reset role;
select results_eq(
  $$select action, actor_kind, actor_user_id, old_role, new_role, old_status, new_status from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000b3' order by seq desc limit 1$$,
  $$values ('revoke'::text, 'admin_member'::text, '00000000-0000-4000-8000-0000000000b1'::uuid, 'admin'::text, 'admin'::text, 'active'::text, 'revoked'::text)$$,
  '해제: revoke, 해제자가 수행 주체, active → revoked'
);

-- 같은 트랜잭션의 now() 는 모두 같아 '직전 기록' 판별이 모호해지므로, 시험용으로 이전 이력의 시각만 소유자 권한으로 과거로 옮긴다(감사 기록은 만들어지지 않는다).
reset role;
alter table public.admin_roles disable trigger admin_roles_guard;
update public.admin_roles set granted_at = granted_at - interval '2 days', revoked_at = revoked_at - interval '2 days'
  where user_id = '00000000-0000-4000-8000-0000000000b3' and revoked_at is not null;
alter table public.admin_roles enable trigger admin_roles_guard;
select is((select count(*) from public.admin_audit_logs), 3::bigint, '시험용 시각 보정은 감사 기록을 만들지 않는다');

-- (4) 해제 후 재부여
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000b3', 'admin', '00000000-0000-4000-8000-0000000000b1');
reset role;
select results_eq(
  $$select action, old_role, new_role, old_status, new_status from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000b3' order by seq desc limit 1$$,
  $$values ('grant_additional'::text, 'admin'::text, 'admin'::text, 'revoked'::text, 'active'::text)$$,
  '재부여: grant_additional, 변경 전 상태는 revoked'
);

alter table public.admin_roles disable trigger admin_roles_guard;
update public.admin_roles set granted_at = granted_at - interval '1 day' where user_id = '00000000-0000-4000-8000-0000000000b3' and revoked_at is null;
alter table public.admin_roles enable trigger admin_roles_guard;

-- (5) 역할 변경(같은 트랜잭션에서 해제 + 다른 역할로 신규 부여)
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
update public.admin_roles set revoked_at = now(), revoked_by = '00000000-0000-4000-8000-0000000000b1' where user_id = '00000000-0000-4000-8000-0000000000b3' and revoked_at is null;
insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000b3', 'super_admin', '00000000-0000-4000-8000-0000000000b1');
reset role;
select results_eq(
  $$select action, old_role, new_role, old_status, new_status from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000b3' order by seq desc limit 2$$,
  $$values ('role_change'::text, 'admin'::text, 'super_admin'::text, 'active'::text, 'active'::text), ('revoke'::text, 'admin'::text, 'admin'::text, 'active'::text, 'revoked'::text)$$,
  '역할 변경: revoke + role_change 2건(변경 전 admin → 후 super_admin)'
);

-- (6) 사유 변경: 사유 내용은 복사하지 않는다.
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
update public.admin_roles set note = 'secret-ish memo' where user_id = '00000000-0000-4000-8000-0000000000b1';
reset role;
select results_eq(
  $$select action, reason, old_status, new_status from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000b1' order by seq desc limit 1$$,
  $$values ('note_change'::text, null::text, 'active'::text, 'active'::text)$$,
  '사유 변경: note_change, 새 사유 내용은 감사 기록에 복사되지 않는다'
);

select is((select count(*) from public.admin_audit_logs), 7::bigint, '위 6개 작업으로 감사 기록은 정확히 7건이다(역할 변경 시 2건 포함)');
select is(
  (select count(*) from public.admin_audit_logs where occurred_at is null or id is null or seq is null),
  0::bigint,
  '모든 기록에 사건 ID·순번·시각이 있다'
);
select is(
  (select count(*) from (select seq, lag(seq) over (order by occurred_at, seq) as prev from public.admin_audit_logs) s where prev is not null and seq <= prev),
  0::bigint,
  '시각순 정렬과 순번(seq)이 일치한다'
);
select is(
  (select count(*) from public.admin_audit_logs where actor_user_id is not null and actor_user_id not in (select id from auth.users)),
  0::bigint,
  '기록된 수행 주체 uuid 는 모두 실제 가상 회원이다(임의 uuid 없음)'
);

-- 변경이 없는 UPDATE 는 기록하지 않는다.
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
update public.admin_roles set note = note where user_id = '00000000-0000-4000-8000-0000000000b1';
reset role;
select is((select count(*) from public.admin_audit_logs), 7::bigint, '값이 바뀌지 않은 UPDATE 는 감사 기록을 만들지 않는다');

-- ===== 2) 같은 트랜잭션: 감사 기록 실패 시 권한 변경도 취소된다 =====
alter table public.admin_audit_logs add constraint zz_force_fail check (target_user_id is null) not valid;

set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
select throws_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000b4', 'admin', '00000000-0000-4000-8000-0000000000b1')$$,
  '23514', null,
  '감사 기록 저장이 실패하면 권한 부여 INSERT 도 실패한다'
);
select throws_ok(
  $$update public.admin_roles set revoked_at = now(), revoked_by = '00000000-0000-4000-8000-0000000000b1' where user_id = '00000000-0000-4000-8000-0000000000b3' and revoked_at is null$$,
  '23514', null,
  '감사 기록 저장이 실패하면 권한 해제 UPDATE 도 실패한다'
);
reset role;
select is((select count(*) from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000b4'), 0::bigint, '실패한 부여는 admin_roles 에 남지 않는다(원자성)');
select is((select count(*) from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000b3' and revoked_at is null), 1::bigint, '실패한 해제는 반영되지 않는다: 유효 권한 행이 그대로 남는다(원자성)');
alter table public.admin_audit_logs drop constraint zz_force_fail;
select is((select count(*) from public.admin_audit_logs), 7::bigint, '실패 시도 후에도 감사 기록은 7건 그대로다');

-- 정상화 후 같은 요청이 성공하며 기록과 함께 반영된다.
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
select lives_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000b4', 'admin', '00000000-0000-4000-8000-0000000000b1')$$,
  '제약을 제거하면 같은 부여가 성공한다'
);
reset role;
select is((select count(*) from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000b4'), 1::bigint, '성공한 부여는 기록과 함께 반영된다');

-- ===== 3) 감사 기록 임의 추가·수정·삭제·비우기 차단 =====
-- anon
set local request.jwt.claims = '{"role":"anon"}';
set local role anon;
select throws_ok($$select * from public.admin_audit_logs$$, '42501', null, 'anon: 감사 기록 조회 차단');
select throws_ok($$insert into public.admin_audit_logs (target_user_id, actor_kind, action, old_status, new_status) values (gen_random_uuid(), 'system', 'revoke', 'active', 'revoked')$$, '42501', null, 'anon: 감사 기록 추가 차단');

-- 일반 회원
reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000b4","role":"authenticated"}';
set local role authenticated;
select throws_ok($$select * from public.admin_audit_logs$$, '42501', null, '일반 회원: 감사 기록 조회 차단');
select throws_ok($$select count(id) from public.admin_audit_logs$$, '42501', null, '일반 회원: 열 단위 조회도 차단');
select throws_ok($$insert into public.admin_audit_logs (target_user_id, actor_kind, action, old_status, new_status) values (gen_random_uuid(), 'system', 'revoke', 'active', 'revoked')$$, '42501', null, '일반 회원: 감사 기록 추가 차단');
select throws_ok($$update public.admin_audit_logs set reason = 'x'$$, '42501', null, '일반 회원: 감사 기록 수정 차단');
select throws_ok($$delete from public.admin_audit_logs$$, '42501', null, '일반 회원: 감사 기록 삭제 차단');
select throws_ok($$truncate public.admin_audit_logs$$, '42501', null, '일반 회원: 감사 기록 비우기 차단');

-- service_role: 조회만 가능
reset role;
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
select is((select count(*) from public.admin_audit_logs), 8::bigint, 'service_role: 감사 기록 조회는 가능하다');
select throws_ok($$insert into public.admin_audit_logs (target_user_id, actor_kind, action, old_status, new_status) values (gen_random_uuid(), 'system', 'revoke', 'active', 'revoked')$$, '42501', null, 'service_role: 감사 기록 임의 추가 차단');
select throws_ok($$update public.admin_audit_logs set reason = 'x'$$, '42501', null, 'service_role: 감사 기록 수정 차단');
select throws_ok($$delete from public.admin_audit_logs$$, '42501', null, 'service_role: 감사 기록 삭제 차단');
select throws_ok($$truncate public.admin_audit_logs$$, '42501', null, 'service_role: 감사 기록 비우기 차단');
select throws_ok($$alter table public.admin_audit_logs disable trigger user$$, '42501', null, 'service_role: 보호 트리거를 비활성화할 수 없다(소유자 아님)');
select throws_ok($$alter table public.admin_roles disable trigger user$$, '42501', null, 'service_role: admin_roles 트리거도 비활성화할 수 없다');
select throws_ok($$drop trigger admin_roles_audit on public.admin_roles$$, '42501', null, 'service_role: 감사 트리거를 삭제할 수 없다');

-- 소유자(마이그레이션 실행 역할)도 수정·삭제·비우기는 트리거가 거부한다.
reset role;
set local request.jwt.claims = '';
select throws_like($$update public.admin_audit_logs set reason = 'x'$$, 'admin_audit_logs %', '소유자: 감사 기록 수정도 트리거가 거부한다');
select throws_like($$delete from public.admin_audit_logs$$, 'admin_audit_logs %', '소유자: 감사 기록 삭제도 트리거가 거부한다');
select throws_like($$truncate public.admin_audit_logs$$, 'admin_audit_logs %', '소유자: 감사 기록 TRUNCATE 도 트리거가 거부한다');
select throws_ok($$truncate public.admin_audit_logs cascade$$, '42501', null, '소유자: TRUNCATE CASCADE 도 거부된다');

-- 제약: 수행 주체 구분과 uuid 의 일치.
select throws_ok(
  $$insert into public.admin_audit_logs (target_user_id, actor_user_id, actor_kind, action, old_status, new_status) values (gen_random_uuid(), gen_random_uuid(), 'unspecified', 'revoke', 'active', 'revoked')$$,
  '23514', null, 'actor_kind 가 unspecified 인데 수행 주체 uuid 가 있으면 거부된다'
);
select throws_ok(
  $$insert into public.admin_audit_logs (target_user_id, actor_user_id, actor_kind, action, old_status, new_status) values (gen_random_uuid(), null, 'admin_member', 'revoke', 'active', 'revoked')$$,
  '23514', null, 'actor_kind 가 admin_member 인데 수행 주체 uuid 가 없으면 거부된다'
);
select throws_ok(
  $$insert into public.admin_audit_logs (target_user_id, actor_kind, action, old_status, new_status) values (gen_random_uuid(), 'system', 'unknown_action', 'active', 'revoked')$$,
  '23514', null, '정의되지 않은 action 은 거부된다'
);
select throws_ok(
  $$insert into public.admin_audit_logs (target_user_id, actor_kind, action, old_status, new_status, reason) values (gen_random_uuid(), 'system', 'revoke', 'active', 'revoked', repeat('x', 201))$$,
  '23514', null, '사유는 200자를 넘길 수 없다'
);

-- ===== 4) 트리거 함수 직접 호출 차단(SECURITY DEFINER 포함) =====
set local request.jwt.claims = '{"role":"anon"}';
set local role anon;
select throws_ok($$select public.admin_roles_audit()$$, '42501', null, 'anon: admin_roles_audit() 직접 호출 차단');
select throws_ok($$select public.admin_roles_guard()$$, '42501', null, 'anon: admin_roles_guard() 직접 호출 차단');
reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000b4","role":"authenticated"}';
set local role authenticated;
select throws_ok($$select public.admin_roles_audit()$$, '42501', null, 'authenticated: admin_roles_audit() 직접 호출 차단');
select throws_ok($$select public.admin_roles_guard()$$, '42501', null, 'authenticated: admin_roles_guard() 직접 호출 차단');
select throws_ok($$select public.admin_reject_change()$$, '42501', null, 'authenticated: admin_reject_change() 직접 호출 차단');
reset role;
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
select throws_ok($$select public.admin_roles_audit()$$, '42501', null, 'service_role: admin_roles_audit() 직접 호출 차단');
select throws_ok($$select public.admin_roles_guard()$$, '42501', null, 'service_role: admin_roles_guard() 직접 호출 차단');

-- ===== 5) 수행 주체 위조 가능성 =====
-- 서버 키 보유자는 granted_by 에 '실제로 존재하는 유효한 최고 관리자 uuid' 를 임의로 적을 수 있다.
-- DB 는 값의 유효성(최고 관리자인지)만 검증하며, 그 사람이 실제로 요청했는지는 증명할 수 없다.
reset role;
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
insert into public.admin_roles (user_id, role) values ('00000000-0000-4000-8000-0000000000b2', 'super_admin');
reset role;
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
select lives_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000b5', 'super_admin', '00000000-0000-4000-8000-0000000000b2')$$,
  '(주의 KNOWN) 서버 키 보유자는 유효한 최고 관리자 uuid 를 수행 주체로 적을 수 있다 → 서버 코드의 신뢰 필요'
);
select throws_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000b4', 'admin', '00000000-0000-4000-8000-0000000000b5')$$,
  '23505', null, '(참고) 이미 유효한 권한이 있는 회원에게는 위조 여부와 상관없이 중복 부여가 거부된다'
);
select throws_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a4', 'admin', '00000000-0000-4000-8000-0000000000b4')$$,
  '23514', null, '유효하지 않은 회원(일반 관리자)을 수행 주체로 위조하는 것은 거부된다'
);

select * from finish();

rollback;
