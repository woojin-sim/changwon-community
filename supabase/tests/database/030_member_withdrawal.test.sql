-- pgTAP: 회원 탈퇴(auth.users 삭제)와 FK 연쇄 작업·트리거 충돌 검증.
-- 로컬 DB 전용. 가상 회원만 사용하고 ROLLBACK 으로 종료하므로 데이터가 남지 않는다.
begin;

create extension if not exists pgtap with schema extensions;

select plan(32);

-- c1=최고관리자(최초), c2=두 번째 최고관리자(c1 이 부여), c3=관리자(c1 이 부여),
-- c4=관리자(c2 가 부여, 로그인 세션 탈퇴 시험), c5=관리자(c2 가 부여, 부여자 탈퇴 시험),
-- c6=관리자(c2 가 해제, 해제자 탈퇴 시험), c7=관리자(소유자 직접 삭제 시험)
insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
select ('00000000-0000-4000-8000-0000000000c' || n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'pgtap-c' || n || '@example.invalid', now(), now()
from generate_series(1, 7) n;

reset role;
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
insert into public.admin_roles (user_id, role) values ('00000000-0000-4000-8000-0000000000c1', 'super_admin');
insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000c2', 'super_admin', '00000000-0000-4000-8000-0000000000c1');
insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000c3', 'admin', '00000000-0000-4000-8000-0000000000c1');
insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000c4', 'admin', '00000000-0000-4000-8000-0000000000c2');
insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000c5', 'admin', '00000000-0000-4000-8000-0000000000c2');
insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000c6', 'admin', '00000000-0000-4000-8000-0000000000c1');
update public.admin_roles set revoked_at = now(), revoked_by = '00000000-0000-4000-8000-0000000000c2'
  where user_id = '00000000-0000-4000-8000-0000000000c6' and revoked_at is null;
insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000c7', 'admin', '00000000-0000-4000-8000-0000000000c1');
reset role;

select is((select count(*) from public.admin_audit_logs), 8::bigint, '준비: 부여 7건 + 해제 1건 = 감사 기록 8건');

-- ===== 1) 서버 절차(auth.uid 없음)로 관리자 회원 탈퇴 =====
select lives_ok(
  $$delete from auth.users where id = '00000000-0000-4000-8000-0000000000c3'$$,
  '관리자 회원 탈퇴(auth.users 삭제)가 admin_roles 트리거와 충돌하지 않는다'
);
select is((select count(*) from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000c3'), 0::bigint, '탈퇴한 회원의 admin_roles 행은 CASCADE 로 함께 삭제된다');
select results_eq(
  $$select action, actor_kind, actor_user_id, old_role, old_status, new_status from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000c3' order by seq desc limit 1$$,
  $$values ('member_withdrawal'::text, 'system'::text, null::uuid, 'admin'::text, 'active'::text, 'none'::text)$$,
  '탈퇴 삭제는 member_withdrawal / system / 수행 주체 NULL 로 기록된다'
);
select is((select count(*) from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000c3'), 2::bigint, '탈퇴 후에도 이전 감사 기록(부여)이 보존된다: grant_first + member_withdrawal');
select is(
  (select count(*) from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000c3' and target_user_id not in (select id from auth.users)),
  2::bigint,
  '감사 기록의 대상 회원은 auth.users 에 더 이상 없어도 그대로 남는다(FK 없음)'
);

-- ===== 2) 로그인 세션(auth.uid 있음)에서 호출된 탈퇴 처리 =====
-- 향후 '회원 탈퇴' 기능이 로그인 세션에서 호출되어도 FK 연쇄 삭제가 트리거에 막히지 않아야 한다.
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000c4","role":"authenticated"}';
select lives_ok(
  $$delete from auth.users where id = '00000000-0000-4000-8000-0000000000c4'$$,
  '로그인 세션(auth.uid 존재)에서 호출된 본인 탈퇴도 관리자 행 CASCADE 삭제가 허용된다'
);
select is((select count(*) from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000c4'), 0::bigint, '로그인 세션 탈퇴: 관리자 행이 삭제된다');
select is((select action from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000c4' order by seq desc limit 1), 'member_withdrawal', '로그인 세션 탈퇴도 member_withdrawal 로 기록된다');

-- ===== 3) 부여자 탈퇴: granted_by 가 FK(SET NULL) 로 정리된다 =====
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000c2","role":"authenticated"}';
select lives_ok(
  $$delete from auth.users where id = '00000000-0000-4000-8000-0000000000c2'$$,
  '부여자(최고 관리자) 탈퇴가 성공한다(자신의 행 CASCADE + 피부여자 granted_by SET NULL)'
);
select results_eq(
  $$select granted_by, role, revoked_at is null, granted_at is not null from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000c5'$$,
  $$values (null::uuid, 'admin'::text, true, true)$$,
  '피부여자 행은 유지되고 granted_by 만 NULL 이 된다(역할·유효 상태 불변)'
);
select is(
  (select count(*) from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000c5'),
  1::bigint,
  'granted_by 정리(SET NULL) 는 별도의 감사 기록을 만들지 않는다'
);
select is(
  (select count(*) from public.admin_audit_logs where actor_user_id = '00000000-0000-4000-8000-0000000000c2'),
  (select count(*) from public.admin_audit_logs where actor_user_id = '00000000-0000-4000-8000-0000000000c2' and actor_user_id not in (select id from auth.users)),
  '탈퇴한 부여자가 수행 주체로 적힌 기존 감사 기록은 그대로 남는다'
);
select cmp_ok(
  (select count(*) from public.admin_audit_logs where actor_user_id = '00000000-0000-4000-8000-0000000000c2'), '>=', 3::bigint,
  '탈퇴한 부여자(c2)의 수행 기록이 3건 이상 보존된다(c4·c5 부여, c6 해제)'
);

-- ===== 4) 해제자 탈퇴: 해제된 행의 revoked_by 가 SET NULL 로 정리된다 =====
select results_eq(
  $$select revoked_by, revoked_at is not null, granted_by from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000c6'$$,
  $$values (null::uuid, true, '00000000-0000-4000-8000-0000000000c1'::uuid)$$,
  '해제자(c2) 탈퇴 후 해제 행은 유지되고 revoked_by 만 NULL, 해제 상태·부여자는 불변'
);
select is(
  (select count(*) from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000c6'),
  2::bigint,
  '해제자 정리 후에도 c6 의 감사 기록은 부여+해제 2건 그대로다(추가 기록 없음)'
);

-- 정리 후에도 해제된 행은 고정이다.
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
select throws_ok(
  $$update public.admin_roles set revoked_at = null where user_id = '00000000-0000-4000-8000-0000000000c6'$$,
  '23514', null, '정리된 해제 행도 재활성화할 수 없다'
);
select throws_ok(
  $$update public.admin_roles set revoked_by = '00000000-0000-4000-8000-0000000000c1' where user_id = '00000000-0000-4000-8000-0000000000c6'$$,
  '23514', null, '정리된 해제 행에 해제자를 새로 적을 수도 없다'
);
select throws_ok(
  $$update public.admin_roles set note = 'late' where user_id = '00000000-0000-4000-8000-0000000000c6'$$,
  '23514', null, '정리된 해제 행의 메모도 바꿀 수 없다'
);
reset role;

-- ===== 5) 남은 관리자의 부여자가 NULL 이 된 상태에서도 규칙이 유지된다 =====
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
select throws_ok(
  $$update public.admin_roles set granted_by = '00000000-0000-4000-8000-0000000000c1' where user_id = '00000000-0000-4000-8000-0000000000c5'$$,
  '42501', null, 'granted_by 는 NULL 이 된 뒤에도 서버 키로 다시 적을 수 없다(열 권한)'
);
reset role;
set local request.jwt.claims = '';
select throws_ok(
  $$update public.admin_roles set granted_by = '00000000-0000-4000-8000-0000000000c1' where user_id = '00000000-0000-4000-8000-0000000000c5'$$,
  '23514', null, '소유자도 granted_by 를 다시 적을 수 없다'
);

-- ===== 6) 소유자의 직접 삭제 / 로그인 세션의 직접 삭제 =====
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000c1","role":"authenticated"}';
select throws_like(
  $$delete from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000c7'$$,
  'admin_roles %', '로그인 세션에서 살아 있는 회원의 관리자 행을 직접 삭제할 수 없다'
);
set local request.jwt.claims = '';
select lives_ok(
  $$delete from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000c7'$$,
  '(소유자·운영 절차) 세션 없이 관리자 행을 삭제하는 경로는 존재한다'
);
select results_eq(
  $$select action, actor_kind, actor_user_id from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000c7' order by seq desc limit 1$$,
  $$values ('record_delete'::text, 'unspecified'::text, null::uuid)$$,
  '직접 삭제는 record_delete / 수행 주체 unspecified(임의 uuid 없음)로 기록된다'
);
select is((select count(*) from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000c7'), 2::bigint, '직접 삭제 후에도 부여 기록이 보존된다');

-- ===== 7) 남은 상태 =====
select is(
  (select array_agg(user_id::text order by user_id) from public.admin_roles),
  array['00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000c5', '00000000-0000-4000-8000-0000000000c6'],
  '남은 admin_roles 행: c1(유효), c5(유효, granted_by NULL), c6(해제됨, revoked_by NULL)'
);
select is(
  (select count(*) from public.admin_audit_logs where action = 'member_withdrawal'),
  3::bigint,
  '탈퇴에 의한 삭제 기록은 3건(c2, c3, c4)이다'
);
select is(
  (select count(distinct id) from public.admin_audit_logs), (select count(*) from public.admin_audit_logs),
  '사건 고유 ID 는 중복되지 않는다'
);
select is(
  (select count(*) from public.admin_audit_logs where action = 'member_withdrawal' and (actor_kind <> 'system' or actor_user_id is not null)),
  0::bigint,
  '탈퇴 삭제 기록의 수행 주체는 항상 system 이며 회원 uuid 를 적지 않는다'
);

-- 탈퇴한 관리자의 감사 기록 삭제 시도(소유자·서버)도 계속 차단된다.
select throws_like($$delete from public.admin_audit_logs where target_user_id = '00000000-0000-4000-8000-0000000000c3'$$, 'admin_audit_logs %', '탈퇴한 관리자의 감사 기록은 소유자도 삭제할 수 없다');
select throws_like($$update public.admin_audit_logs set target_user_id = gen_random_uuid() where target_user_id = '00000000-0000-4000-8000-0000000000c3'$$, 'admin_audit_logs %', '탈퇴한 관리자의 감사 기록 대상 uuid 를 바꿀 수 없다(익명화 포함)');
select throws_like($$truncate public.admin_audit_logs$$, 'admin_audit_logs %', '감사 기록 TRUNCATE 차단(탈퇴 이후에도)');

select * from finish();

rollback;
