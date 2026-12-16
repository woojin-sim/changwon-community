-- pgTAP: admin_roles 동작 검증(역할별 실제 세션: anon / authenticated / service_role / 소유자).
-- 로컬 DB 전용. 가상 회원만 사용하고 ROLLBACK 으로 종료하므로 데이터가 남지 않는다.
-- 세션 모사 방식은 PostgREST 와 같다: SET LOCAL ROLE + request.jwt.claims(auth.uid() 는 sub 클레임을 읽는다).
--   service_role 키 요청 = role 클레임만 있고 sub 없음 / 로그인 회원 = sub 포함.
begin;

create extension if not exists pgtap with schema extensions;

select plan(68);

-- 가상 회원(소유자 권한으로 생성). a1=최고관리자, a2=일반관리자 후보, a3=일반 회원, a4=대상 회원
insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
values
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-a1@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-a2@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000a3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-a3@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000a4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-a4@example.invalid', now(), now());

-- ===== A. service_role(서버 키) 세션 =====
reset role;
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;

select is((select auth.uid()), null::uuid, 'service_role 세션에서 auth.uid() 는 NULL 이다');
select is(current_user::text, 'service_role', '현재 DB 역할은 service_role 이다');

select lives_ok(
  $$insert into public.admin_roles (user_id, role, granted_by, note) values ('00000000-0000-4000-8000-0000000000a1', 'super_admin', null, 'pgtap bootstrap')$$,
  '운영자 절차(service_role)로 최초 최고 관리자를 등록할 수 있다(부여자 NULL)'
);
select lives_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a2', 'admin', '00000000-0000-4000-8000-0000000000a1')$$,
  '유효한 최고 관리자를 부여자로 일반 관리자를 등록할 수 있다'
);
select lives_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a4', 'admin', '00000000-0000-4000-8000-0000000000a1')$$,
  '두 번째 일반 관리자 등록(해제 시험 대상)'
);

select throws_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a2', 'super_admin', '00000000-0000-4000-8000-0000000000a1')$$,
  '23505', null,
  '같은 회원의 유효한 권한 중복 부여는 차단된다(partial unique)'
);
select throws_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a3', 'admin', '00000000-0000-4000-8000-0000000000a2')$$,
  '23514', null,
  '일반 관리자는 부여자가 될 수 없다(최고 관리자만)'
);
select throws_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a3', 'admin', '00000000-0000-4000-8000-0000000000ff')$$,
  '23514', null,
  '존재하지 않는 uuid 를 부여자로 위조할 수 없다'
);
select throws_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a3', 'admin', '00000000-0000-4000-8000-0000000000a3')$$,
  '23514', null,
  '일반 회원 자신을 부여자로 한 자기 부여는 차단된다'
);
select throws_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a1', 'admin', '00000000-0000-4000-8000-0000000000a1')$$,
  '23514', null,
  '최고 관리자도 자기 자신을 부여자로 지정할 수 없다(no_self_grant)'
);
select throws_ok(
  $$insert into public.admin_roles (user_id, role) values ('00000000-0000-4000-8000-0000000000a3', 'owner')$$,
  '23514', null,
  '정의되지 않은 역할 값은 거부된다'
);
select throws_ok(
  $$insert into public.admin_roles (user_id, role, revoked_at) values ('00000000-0000-4000-8000-0000000000a3', 'admin', now())$$,
  '42501', null,
  '이미 해제된 상태로 등록하는 INSERT 는 열 권한으로 차단된다'
);
select throws_ok(
  $$insert into public.admin_roles (user_id, role, note) values ('00000000-0000-4000-8000-0000000000a3', 'admin', repeat('x', 201))$$,
  '23514', null,
  '사유(note)는 200자를 넘길 수 없다'
);
select throws_ok(
  $$insert into public.admin_roles (user_id, role) values ('00000000-0000-4000-8000-0000000000fe', 'admin')$$,
  '23503', null,
  '존재하지 않는 회원에게는 권한을 부여할 수 없다(FK)'
);

select throws_ok($$delete from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000a2'$$, '42501', null, 'service_role 은 관리자 기록을 삭제할 수 없다');
select throws_ok($$truncate public.admin_roles$$, '42501', null, 'service_role 은 admin_roles 를 비울 수 없다');
select throws_ok($$update public.admin_roles set role = 'super_admin' where user_id = '00000000-0000-4000-8000-0000000000a2'$$, '42501', null, 'service_role 은 역할을 직접 바꿀 수 없다(열 권한)');
select throws_ok($$update public.admin_roles set granted_by = null where user_id = '00000000-0000-4000-8000-0000000000a2'$$, '42501', null, 'service_role 은 granted_by 를 바꿀 수 없다(열 권한)');
select throws_ok($$update public.admin_roles set user_id = '00000000-0000-4000-8000-0000000000a3' where user_id = '00000000-0000-4000-8000-0000000000a2'$$, '42501', null, 'service_role 은 대상 회원을 바꿀 수 없다(열 권한)');

-- 해제: 해제자는 유효한 최고 관리자여야 한다.
select throws_ok(
  $$update public.admin_roles set revoked_at = now(), revoked_by = '00000000-0000-4000-8000-0000000000a2' where user_id = '00000000-0000-4000-8000-0000000000a4' and revoked_at is null$$,
  '23514', null,
  '일반 관리자를 해제자로 기록할 수 없다'
);
select throws_ok(
  $$update public.admin_roles set revoked_at = now(), revoked_by = '00000000-0000-4000-8000-0000000000ff' where user_id = '00000000-0000-4000-8000-0000000000a4' and revoked_at is null$$,
  '23514', null,
  '존재하지 않는 uuid 를 해제자로 위조할 수 없다'
);
select lives_ok(
  $$update public.admin_roles set revoked_at = now(), revoked_by = '00000000-0000-4000-8000-0000000000a1' where user_id = '00000000-0000-4000-8000-0000000000a4' and revoked_at is null$$,
  '유효한 최고 관리자를 해제자로 권한을 해제할 수 있다'
);
select is(
  (select count(*) from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000a4' and revoked_at is not null),
  1::bigint,
  '해제는 행 삭제가 아니라 기록으로 남는다'
);

-- 해제된 기록은 고정이다(재활성화·해제자 지우기·메모 변경 차단).
select throws_ok(
  $$update public.admin_roles set revoked_at = null where user_id = '00000000-0000-4000-8000-0000000000a4'$$,
  '23514', null,
  '해제된 권한을 revoked_at=NULL 로 재활성화할 수 없다'
);
select throws_ok(
  $$update public.admin_roles set revoked_by = null where user_id = '00000000-0000-4000-8000-0000000000a4'$$,
  '23514', null,
  '살아 있는 해제자의 revoked_by 를 NULL 로 지울 수 없다(FK 정리 예외 악용 차단)'
);
select throws_ok(
  $$update public.admin_roles set note = 'tamper' where user_id = '00000000-0000-4000-8000-0000000000a4'$$,
  '23514', null,
  '해제된 기록의 메모도 바꿀 수 없다'
);
select throws_ok(
  $$update public.admin_roles set revoked_at = now() + interval '1 day' where user_id = '00000000-0000-4000-8000-0000000000a4'$$,
  '23514', null,
  '해제 시각을 다시 바꿀 수 없다'
);

-- 재부여: 새 행으로만 가능하다.
select lives_ok(
  $$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a4', 'admin', '00000000-0000-4000-8000-0000000000a1')$$,
  '해제 후 재부여는 새 행으로 등록된다'
);
select is(
  (select count(*) from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000a4'),
  2::bigint,
  '같은 회원의 이력은 해제 행 1 + 유효 행 1 이다'
);
select lives_ok(
  $$update public.admin_roles set note = 'pgtap note' where user_id = '00000000-0000-4000-8000-0000000000a4' and revoked_at is null$$,
  '유효한 행의 메모는 서버 키로 수정할 수 있다'
);

-- ===== B. 일반 회원(authenticated) 세션 =====
reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
set local role authenticated;

select is((select auth.uid()), '00000000-0000-4000-8000-0000000000a3'::uuid, 'authenticated 세션의 auth.uid() 는 sub 클레임이다');
select throws_ok($$insert into public.admin_roles (user_id, role) values ('00000000-0000-4000-8000-0000000000a3', 'super_admin')$$, '42501', null, '일반 회원은 자기 자신에게 관리자 권한을 부여할 수 없다');
select throws_ok($$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a3', 'admin', '00000000-0000-4000-8000-0000000000a1')$$, '42501', null, '일반 회원은 부여자를 위조해서도 등록할 수 없다');
select throws_ok($$update public.admin_roles set role = 'super_admin' where user_id = '00000000-0000-4000-8000-0000000000a2'$$, '42501', null, '일반 회원은 다른 관리자의 역할을 바꿀 수 없다');
select throws_ok($$update public.admin_roles set revoked_at = now() where user_id = '00000000-0000-4000-8000-0000000000a2'$$, '42501', null, '일반 회원은 관리자 권한을 해제할 수 없다');
select throws_ok($$delete from public.admin_roles$$, '42501', null, '일반 회원은 관리자 기록을 삭제할 수 없다');
select throws_ok($$select * from public.admin_roles$$, '42501', null, 'select * 는 숨김 열(granted_by 등) 때문에 거부된다');
select throws_ok($$select granted_by from public.admin_roles$$, '42501', null, '부여자(granted_by) 열은 읽을 수 없다');
select throws_ok($$select note from public.admin_roles$$, '42501', null, '메모(note) 열은 읽을 수 없다');
select is((select count(user_id) from public.admin_roles), 0::bigint, '일반 회원에게는 어떤 관리자 행도 보이지 않는다(다른 회원의 관리자 정보 조회 차단)');
select is((select count(user_id) from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000a1'), 0::bigint, '최고 관리자를 지정해 조회해도 보이지 않는다');
select is((select public.is_admin()), false, '일반 회원은 is_admin() = false');
select is((select public.is_super_admin()), false, '일반 회원은 is_super_admin() = false');

-- 일반 관리자 세션
reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
set local role authenticated;

select is((select public.is_admin()), true, '일반 관리자는 is_admin() = true');
select is((select public.is_super_admin()), false, '일반 관리자는 is_super_admin() = false');
select is((select count(user_id) from public.admin_roles), 1::bigint, '일반 관리자도 본인 유효 행 1개만 보인다');
select is((select count(user_id) from public.admin_roles where user_id <> '00000000-0000-4000-8000-0000000000a2'), 0::bigint, '일반 관리자도 다른 관리자 행은 보이지 않는다');
select throws_ok($$update public.admin_roles set role = 'super_admin' where user_id = '00000000-0000-4000-8000-0000000000a2'$$, '42501', null, '일반 관리자는 자기 역할을 최고 관리자로 올릴 수 없다');

-- 최고 관리자 세션
reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
set local role authenticated;

select is((select public.is_admin()), true, '최고 관리자는 is_admin() = true');
select is((select public.is_super_admin()), true, '최고 관리자는 is_super_admin() = true');
select is((select count(user_id) from public.admin_roles), 1::bigint, '최고 관리자도 앱 세션에서는 본인 행만 보인다');
select throws_ok($$insert into public.admin_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000000a3', 'admin', '00000000-0000-4000-8000-0000000000a1')$$, '42501', null, '최고 관리자 로그인 세션으로도 직접 부여할 수 없다(서버 절차만 가능)');

-- 해제된 관리자 세션(a4 의 해제 행은 보이지 않고, 재부여된 유효 행으로 판정)
reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000a4","role":"authenticated"}';
set local role authenticated;
select is((select count(user_id) from public.admin_roles), 1::bigint, '재부여된 관리자는 유효 행 1개만 보이고 해제 이력은 숨겨진다');

-- ===== C. anon(비회원) 세션 =====
reset role;
set local request.jwt.claims = '{"role":"anon"}';
set local role anon;

select throws_ok($$select user_id from public.admin_roles$$, '42501', null, '비회원은 admin_roles 를 조회할 수 없다');
select throws_ok($$insert into public.admin_roles (user_id, role) values ('00000000-0000-4000-8000-0000000000a3', 'admin')$$, '42501', null, '비회원은 admin_roles 에 쓸 수 없다');
select throws_ok($$select public.is_admin()$$, '42501', null, '비회원은 is_admin() 를 호출할 수 없다');
select throws_ok($$select public.is_super_admin()$$, '42501', null, '비회원은 is_super_admin() 를 호출할 수 없다');
select throws_ok($$select * from public.admin_audit_logs$$, '42501', null, '비회원은 감사 기록을 조회할 수 없다');

-- ===== D. service_role 의 판정 =====
reset role;
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
select is((select public.is_admin()), false, 'service_role 키 요청은 회원이 아니므로 is_admin() = false');

-- ===== E. 소유자(마이그레이션 실행 역할) 경로의 방어선 =====
reset role;
set local request.jwt.claims = '';

select throws_ok(
  $$update public.admin_roles set granted_by = null where user_id = '00000000-0000-4000-8000-0000000000a2'$$,
  '23514', null,
  'FK 정리 예외 악용 차단: 살아 있는 부여자의 granted_by 를 직접 NULL 로 바꿀 수 없다'
);
select throws_ok(
  $$update public.admin_roles set revoked_by = null where user_id = '00000000-0000-4000-8000-0000000000a4' and revoked_at is not null$$,
  '23514', null,
  'FK 정리 예외 악용 차단: 해제 행의 revoked_by 를 직접 NULL 로 바꿀 수 없다'
);
select throws_ok(
  $$update public.admin_roles set role = 'super_admin' where user_id = '00000000-0000-4000-8000-0000000000a2'$$,
  '23514', null,
  '소유자도 역할·대상·부여 시각을 바꿀 수 없다(역할 변경은 해제 후 새로 부여)'
);
select throws_ok($$truncate public.admin_roles$$, '42501', null, '소유자도 admin_roles 를 비울 수 없다(TRUNCATE 차단)');

-- 방어선 시험: 정책·권한 설정 실수로 쓰기 경로가 열려도 로그인 세션에서는 트리거가 막는다.
grant insert, update, delete, truncate on public.admin_roles to authenticated;
grant select on public.admin_roles to authenticated;
create policy zz_open_all on public.admin_roles for all to authenticated using (true) with check (true);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
set local role authenticated;

select throws_like($$insert into public.admin_roles (user_id, role) values ('00000000-0000-4000-8000-0000000000a3', 'super_admin')$$, 'admin_roles %', '(방어선) 권한·정책이 열려 있어도 로그인 세션의 INSERT 는 트리거가 거부한다');
select throws_like($$update public.admin_roles set note = 'x' where user_id = '00000000-0000-4000-8000-0000000000a2'$$, 'admin_roles %', '(방어선) 로그인 세션의 UPDATE 는 트리거가 거부한다');
select throws_like($$delete from public.admin_roles where user_id = '00000000-0000-4000-8000-0000000000a2'$$, 'admin_roles %', '(방어선) 로그인 세션의 DELETE 는 트리거가 거부한다');
select throws_like($$update public.admin_roles set revoked_by = null where user_id = '00000000-0000-4000-8000-0000000000a4' and revoked_at is not null$$, 'admin_roles %', '(방어선) 로그인 세션은 FK 정리 예외 형태의 UPDATE 도 할 수 없다(살아 있는 참조)');
select throws_like($$truncate public.admin_roles$$, 'admin_roles %', '(방어선) 로그인 세션의 TRUNCATE 도 트리거가 거부한다');

select * from finish();

rollback;
